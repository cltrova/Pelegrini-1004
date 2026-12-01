"""Consulta local indexada. Nenhuma requisição HTTP executa SQL no ERP."""
import sqlite3
from contextlib import closing
from datetime import date, datetime, timezone
from pathlib import Path

from historico import RelatorioVencido as FonteIndisponivel, VersaoTrocada as VersaoMudou

METRICAS = ('pedidos_separados','unidades_separadas','pedidos_conferidos','unidades_pedidos_marcados_conferidos',
            'pedidos_com_leitura','unidades_conferidas_registradas','notas_lancadas','unidades_guardadas')
PROJECAO = """
 WITH ev AS (SELECT * FROM evento WHERE dia BETWEEN :ini AND :fim),
 cf AS (SELECT *,ROW_NUMBER() OVER(PARTITION BY doc ORDER BY executado,id) n FROM ev WHERE tipo='conferencia_status'),
 nf AS (SELECT *,ROW_NUMBER() OVER(PARTITION BY doc ORDER BY dia,seq,aux) n FROM nota
         WHERE dia>=:ini AND dia<:limite),
 fatos(dia,doc,tipo,usuario,colaborador,nome,q) AS (
   SELECT dia,doc,tipo,usuario,colaborador,nome,unidades FROM ev WHERE tipo<>'conferencia_status'
   UNION ALL SELECT dia,doc,tipo,usuario,colaborador,nome,CASE WHEN n=1 THEN bruto ELSE 0 END FROM cf
   UNION ALL SELECT substr(dia,1,10),doc,'nota',usuario,colaborador,nome,0 FROM nf WHERE n=1
   UNION ALL SELECT dia,doc,'guarda',usuario,NULL,nome,unidades FROM guarda WHERE dia BETWEEN :ini AND :fim),
 identificados AS (SELECT *,CASE WHEN coalesce(colaborador,0)<>0 THEN 'colaborador:'||colaborador
     ELSE 'usuario-'||CASE WHEN tipo IN ('separacao','guarda') THEN 'app' ELSE 'rsys' END||':'||
       coalesce(CAST(nullif(usuario,0) AS TEXT),'desconhecido') END identidade FROM fatos)
 SELECT dia,identidade,coalesce(min(CASE WHEN tipo='separacao' THEN nome END),
   min(CASE WHEN tipo='conferencia_leituras' THEN nome END),min(CASE WHEN tipo='conferencia_status' THEN nome END),
   min(CASE WHEN tipo='nota' THEN nome END),min(nome)) nome,
 count(DISTINCT CASE WHEN tipo='separacao' THEN doc END) pedidos_separados,
 sum(CASE WHEN tipo='separacao' THEN q ELSE 0 END) unidades_separadas,
 count(DISTINCT CASE WHEN tipo='conferencia_status' THEN doc END) pedidos_conferidos,
 sum(CASE WHEN tipo='conferencia_status' THEN q ELSE 0 END) unidades_pedidos_marcados_conferidos,
 count(DISTINCT CASE WHEN tipo='conferencia_leituras' THEN doc END) pedidos_com_leitura,
 sum(CASE WHEN tipo='conferencia_leituras' THEN q ELSE 0 END) unidades_conferidas_registradas,
 count(DISTINCT CASE WHEN tipo='nota' THEN doc END) notas_lancadas,
 sum(CASE WHEN tipo='guarda' THEN q ELSE 0 END) unidades_guardadas
 FROM identificados GROUP BY dia,identidade
"""


def anos_disponiveis(db):
    return list(db.execute("""SELECT ano,min(primeiro),max(ultimo) FROM (
        SELECT substr(dia,1,4) ano,min(substr(dia,1,10)) primeiro,max(substr(dia,1,10)) ultimo FROM evento GROUP BY 1
        UNION ALL SELECT substr(dia,1,4),min(dia),max(dia) FROM guarda GROUP BY 1
        UNION ALL SELECT substr(dia,1,4),min(substr(dia,1,10)),max(substr(dia,1,10)) FROM nota GROUP BY 1)
        GROUP BY ano ORDER BY ano"""))


def vigente(origem):
    idade=(datetime.now(timezone.utc)-datetime.fromisoformat(origem)).total_seconds()
    if not 0 <= idade < 60:
        raise FonteIndisponivel('Leitura do RSYS vencida')


def periodo(inicio, fim):
    if bool(inicio)!=bool(fim):
        raise ValueError('Informe ambas as datas ou todo o histórico')
    if inicio and (date.fromisoformat(inicio).isoformat()!=inicio or date.fromisoformat(fim).isoformat()!=fim or fim<inicio):
        raise ValueError('Período inválido')


def montar_indice(db, tabela, inicio, fim):
    params={'ini':inicio,'fim':fim,'limite':fim+'z'}
    db.execute(f'CREATE TEMP TABLE {tabela} AS '+PROJECAO,params)


def resposta(db, filial, dados, ini, fim, visao, offset, limite):
    params={'ini':ini,'fim':fim,'limite':fim+'z'}
    somas=','.join('coalesce(sum('+k+'),0)' for k in METRICAS)
    if visao=='atividades':
        rows=db.execute(f"SELECT * FROM {dados} ORDER BY dia DESC,identidade LIMIT ? OFFSET ?",(limite,offset)).fetchall()
        return {'campos':['data_atividade','identificacao_responsavel','nome_responsavel',*METRICAS],
                'linhas':rows,'total':db.execute('SELECT count(*) FROM '+dados).fetchone()[0]}
    resumo=dict(zip(METRICAS,db.execute(f'SELECT {somas} FROM {dados}').fetchone()))
    for tipo,k in [('separacao','pedidos_separados'),('conferencia_status','pedidos_conferidos'),('conferencia_leituras','pedidos_com_leitura')]:
        resumo[k]=db.execute('SELECT count(DISTINCT doc) FROM evento WHERE dia BETWEEN :ini AND :fim AND tipo=:tipo',{**params,'tipo':tipo}).fetchone()[0]
    tot,ok=db.execute('SELECT count(*),coalesce(sum(concluida),0) FROM guarda WHERE dia BETWEEN :ini AND :fim',params).fetchone()
    resumo.update(notas_guarda_consideradas=tot,notas_guarda_concluidas=ok,nivel_servico_guarda_pct=round(100*ok/tot,4) if tot else None)
    por_pessoa=[dict(zip(('identificacao_responsavel','nome_responsavel',*METRICAS),row),cod_empresa=filial,cod_empresa_bi=10041,data_atividade=ini)
        for row in db.execute(f'SELECT identidade,nome,{somas} FROM {dados} GROUP BY identidade,nome ORDER BY identidade,nome')]
    dias=db.execute(f'SELECT dia,sum(unidades_guardadas) FROM {dados} GROUP BY dia ORDER BY dia').fetchall()
    return {'resumo':resumo,'por_responsavel':por_pessoa,'guarda_por_dia':dias}


def consultar(diretorio,filial,inicio=None,fim=None,visao='resumo',offset=0,limite=250,versao=None):
    if filial not in (2,3) or visao not in ('resumo','atividades') or offset<0 or not 1<=limite<=2000:
        raise ValueError('Consulta fora do contrato')
    periodo(inicio,fim)
    arquivo=Path(diretorio)/f'filial-{filial}.sqlite'
    if not arquivo.is_file():
        raise FonteIndisponivel('Carga em andamento')
    with closing(sqlite3.connect(arquivo.as_uri()+'?mode=ro',uri=True)) as db:
        db.execute('BEGIN')
        estado=db.execute('SELECT versao,identidade,origem,filial FROM estado').fetchone()
        if not estado or estado[3]!=filial:
            raise FonteIndisponivel('Filial indisponível')
        vigente(estado[2])
        token=estado[1]+'/'+str(filial)+'/'+db.execute('SELECT valor FROM edicao').fetchone()[0]
        if versao and versao!=token:
            raise VersaoMudou()
        anos=db.execute('SELECT ano,primeiro,ultimo FROM cobertura ORDER BY ano').fetchall()
        if inicio is None and anos:
            inicio,fim=anos[0][1],anos[-1][2]
        completo=not anos or (inicio<=anos[0][1] and fim>=anos[-1][2])
        tabela='diario'
        if not completo:
            tabela='recorte'
            montar_indice(db,tabela,inicio,fim)
        res=resposta(db,filial,tabela,inicio or '',fim or '',visao,offset,limite)
        vigente(estado[2])
        return dict(res,cod_empresa_bi=10041,cod_empresas=[filial],anos=[int(x[0]) for x in anos],
                    data_ini=inicio,data_fim=fim,origem_dados=estado[2],versao=token)
