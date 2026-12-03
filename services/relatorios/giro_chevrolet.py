"""Páginas do Giro calculadas nas réplicas incrementais de estoque."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from estoque_painel import _inicio_mes, origem_reconciliada
from estoque_rsys import ESCOPOS
from giro_analise import consultar as analise_giro
from historico import RelatorioVencido, VALIDADE


ORDENS = {'produto': 'LOWER(descricao)', 'valor_estoque': 'valor', 'total_vendas': 'vendas',
          'quantidade_estoque': 'qtd', 'cobertura_meses': 'COALESCE(cobertura,0)'}


def validar_filtros(filtros):
    if (not isinstance(filtros, dict) or set(filtros) - {'marcas','grupos','empresas','status','busca','ordem','dir','limite','offset','analise','filial'}
            or type(filtros.get('analise',False)) is not bool
            or ('filial' in filtros and type(filtros['filial']) is not int)
            or not isinstance(filtros.get('ordem','valor_estoque'),str) or filtros.get('ordem','valor_estoque') not in ORDENS
            or filtros.get('dir','desc') not in ('desc','asc')
            or type(filtros.get('limite',50)) is not int or not 1 <= filtros.get('limite',50) <= 500
            or type(filtros.get('offset',0)) is not int or not 0 <= filtros.get('offset',0) <= 2_147_483_647
            or not isinstance(filtros.get('busca',''),str) or len(filtros.get('busca',''))>160):
        raise ValueError('Filtro de giro inválido')
    for key in ('marcas','grupos','empresas','status'):
        lista = filtros.get(key, [])
        if not isinstance(lista,list) or len(lista)>64 or any(not isinstance(v,str) or len(v)>160 for v in lista):
            raise ValueError('Seleção de giro inválida')
    if set(filtros.get('status',[])) - {'atendendo','alerta','faltando','excesso'}:
        raise ValueError('Status de giro inválido')
    return filtros


def _linhas_transmissao(db, hoje, meses):
    escopo = ESCOPOS['1004']
    fim = hoje.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)
    if meses == 0:
        limite = db.execute('''SELECT min(instante),max(instante) FROM movimentos
            WHERE empresa=1 AND filial=1 AND instante<? AND (
                (tipo=2 AND operacao IN (SELECT unnest(?::INTEGER[]))) OR
                (tipo=1 AND operacao IN (SELECT unnest(?::INTEGER[]))))''',
            [fim, list(escopo.saidas), list(escopo.devolucoes)]).fetchone()
        primeiro, ultimo = limite
        inicio = primeiro or _inicio_mes(hoje, 0)
        meses = (ultimo.year - primeiro.year) * 12 + ultimo.month - primeiro.month + 1 if primeiro else 1
    else:
        inicio = _inicio_mes(hoje, meses - 1)
    db.execute('''CREATE TEMP TABLE giro_linhas AS
        WITH ultimas AS (
            SELECT M.produto, MAX(M.instante) AS ultima FROM movimentos M
            JOIN estoque_operacoes O ON O.codigo=M.operacao
            WHERE M.filial=1 AND M.tipo=2 GROUP BY M.produto
        ), operacoes AS (
            SELECT produto, MAX(instante) AS ultima,
                SUM(CASE WHEN tipo=2 THEN abs(coalesce(quantidade,0)) ELSE 0 END) AS vendas,
                SUM(CASE WHEN tipo=1 THEN abs(coalesce(quantidade,0)) ELSE 0 END) AS devolucoes,
                SUM(CASE WHEN tipo=2 THEN abs(coalesce(quantidade,0)*coalesce(custo,0)) ELSE 0 END) AS saida
            FROM movimentos WHERE empresa=1 AND filial=1 AND instante>=? AND instante<? AND (
                (tipo=2 AND operacao IN (SELECT unnest(?::INTEGER[]))) OR
                (tipo=1 AND operacao IN (SELECT unnest(?::INTEGER[]))))
            GROUP BY produto
        ), giro AS (
            SELECT S.filial,P.produto,P.descricao,P.marca,P.nome_grupo,F.nome,
                CAST(S.quantidade * CASE WHEN P.elegivel THEN greatest(S.principais,1) ELSE 1 END AS DOUBLE) AS qtd,
                CAST(S.quantidade * CASE WHEN P.elegivel THEN S.principais*S.custo
                    WHEN S.principais>0 THEN S.custo ELSE 0 END AS DOUBLE) AS valor,
                CAST(coalesce(A.vendas-A.devolucoes,0)*greatest(S.principais,1) AS DOUBLE) AS vendas,
                CAST(coalesce(A.saida,0)*greatest(S.principais,1) AS DOUBLE) AS saida,
                greatest(CASE WHEN P.elegivel AND S.quantidade>0 THEN U.ultima END,
                    CASE WHEN A.vendas>A.devolucoes THEN A.ultima END) AS ultima
            FROM estoque_saldos S JOIN estoque_produtos P USING(produto)
            JOIN estoque_filiais F ON F.filial=S.filial
            LEFT JOIN operacoes A ON A.produto=S.produto
            LEFT JOIN ultimas U ON U.produto=S.produto
            WHERE S.filial=1 AND (P.elegivel OR A.vendas<>0 OR A.devolucoes<>0)
        ), medidas AS (
            SELECT *, qtd/nullif(vendas/?,0) AS meses_estoque FROM giro
        )
        SELECT * EXCLUDE (meses_estoque), CASE WHEN qtd=0 THEN 'faltando'
            WHEN vendas=0 THEN CASE WHEN qtd>0 THEN 'excesso' ELSE 'faltando' END
            WHEN meses_estoque<1 THEN 'faltando' WHEN meses_estoque<2 THEN 'alerta'
            WHEN meses_estoque>6 THEN 'excesso' ELSE 'atendendo' END AS status,
            CASE WHEN vendas>0 THEN meses_estoque END AS cobertura,
            greatest(0,floor(epoch(?::TIMESTAMP-ultima)/86400))::INTEGER AS dias
        FROM medidas''', [inicio, fim, list(escopo.saidas), list(escopo.devolucoes), meses, hoje])
    return inicio, fim


def primeira_pagina(base, *, filtros=None, meses=3, instante=None, fontes_analise=None):
    if base.empresa not in ESCOPOS or meses not in ((0, 3) if base.empresa == '10041' else (0, 3, 6, 12)):
        raise ValueError('Empresa ou período inválido para o Giro')
    filtros = validar_filtros({} if filtros is None else filtros)
    filial = filtros.get('filial')
    if filial is not None and filial not in ESCOPOS[base.empresa].filiais:
        raise ValueError('Filial fora do escopo do Giro')
    instante = instante or datetime.now(timezone.utc)
    hoje = instante.astimezone(ZoneInfo('America/Sao_Paulo')).replace(tzinfo=None)
    with closing(base._db.cursor()) as db:
        db.begin()
        try:
            origem, versao = origem_reconciliada(db, instante)
            if base.empresa == '1004':
                inicio, fim = _linhas_transmissao(db, hoje, meses)
            else:
                inicio = _inicio_mes(hoje, 3)
                fim = hoje.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)
                horizonte = meses
                if meses == 0:
                    escopo = ESCOPOS[base.empresa]
                    primeiro, ultimo = db.execute('''SELECT min(instante),max(instante) FROM movimentos
                        WHERE instante<? AND (
                            (tipo=2 AND operacao IN (SELECT unnest(?::INTEGER[]))) OR
                            (tipo=1 AND operacao IN (SELECT unnest(?::INTEGER[]))))''',
                        [fim, list(escopo.saidas), list(escopo.devolucoes)]).fetchone()
                    if primeiro:
                        inicio = primeiro.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
                        horizonte = (ultimo.year - primeiro.year) * 12 + ultimo.month - primeiro.month + 1
                    else:
                        horizonte = 1
                # A consulta da R18 agrupa por empresa de origem, filial do saldo e produto.
                db.execute('''CREATE TEMP TABLE giro_linhas AS
                WITH ultimas AS (
                    SELECT filial,produto,MAX(instante) ultima FROM movimentos
                    JOIN estoque_operacoes ON codigo=operacao WHERE tipo=2 GROUP BY filial,produto
                ), operacoes AS (
                    SELECT empresa,filial,produto,MAX(instante) instante,
                        SUM(CASE WHEN tipo=2 THEN ABS(COALESCE(quantidade,0)) ELSE 0 END) v,
                        SUM(CASE WHEN tipo=1 THEN ABS(COALESCE(quantidade,0)) ELSE 0 END) d,
                        SUM(CASE WHEN tipo=2 THEN ABS(COALESCE(quantidade,0)*COALESCE(custo,0)) ELSE 0 END) saida
                    FROM movimentos WHERE instante>=? AND instante<?
                      AND ((tipo=2 AND operacao IN (61,62,6,394,125,3)) OR (tipo=1 AND operacao IN (92,77,78)))
                    GROUP BY empresa,filial,produto
                ), movimentos_giro AS (
                    SELECT A.filial,A.produto,SUM((v-d)*GREATEST(V.principais,1)) vendas,
                        SUM(saida*GREATEST(V.principais,1)) saida,
                        MAX(instante) FILTER (WHERE v>d) ultima,
                        FIRST(CASE WHEN V.principais>0 THEN V.custo ELSE 0 END
                            ORDER BY instante DESC,A.empresa) custo
                    FROM operacoes A JOIN estoque_saldos V ON V.filial=A.empresa AND V.produto=A.produto
                    WHERE v<>0 OR d<>0 GROUP BY A.filial,A.produto
                ), saldos AS (
                    SELECT S.filial,P.produto,P.descricao,P.marca,P.nome_grupo,F.nome,
                        CAST(S.quantidade * CASE WHEN P.elegivel THEN GREATEST(S.principais,1) ELSE 1 END AS DOUBLE) qtd,
                        CAST(S.quantidade * CASE WHEN P.elegivel THEN S.principais*S.custo ELSE M.custo END AS DOUBLE) valor,
                        CAST(COALESCE(M.vendas,0) AS DOUBLE) vendas,
                        CAST(COALESCE(M.saida,0) AS DOUBLE) saida,
                        GREATEST(CASE WHEN P.elegivel THEN U.ultima END,M.ultima) ultima
                    FROM estoque_saldos S JOIN estoque_produtos P USING(produto)
                    JOIN estoque_filiais F ON F.filial=S.filial
                    LEFT JOIN movimentos_giro M ON M.filial=S.filial AND M.produto=S.produto
                    LEFT JOIN ultimas U ON U.filial=S.filial AND U.produto=S.produto
                    WHERE S.filial IN (2,3) AND (P.elegivel OR M.produto IS NOT NULL)
                      AND COALESCE(P.marca,'') NOT ILIKE '%AGRALE%'
                )
                SELECT * EXCLUDE (meses_estoque), CASE WHEN qtd=0 THEN 'faltando'
                    WHEN vendas=0 THEN CASE WHEN qtd>0 THEN 'excesso' ELSE 'faltando' END
                    WHEN meses_estoque<1 THEN 'faltando' WHEN meses_estoque<2 THEN 'alerta'
                    WHEN meses_estoque>6 THEN 'excesso' ELSE 'atendendo' END status,
                    CASE WHEN vendas>0 THEN meses_estoque END cobertura,
                    GREATEST(0,FLOOR(epoch(?::TIMESTAMP-ultima)/86400))::INTEGER dias
                FROM (SELECT *, qtd/nullif(vendas/?,0) AS meses_estoque FROM saldos)''', [inicio, fim, hoje, horizonte])
            criterios, args = (['filial=?'], [filial]) if filial is not None else ([], [])
            for key, col in [('marcas','marca'),('grupos','nome_grupo'),('empresas','nome')]:
                if filtros.get(key):
                    criterios.append(f"COALESCE({col},'') IN (SELECT unnest(?::VARCHAR[]))")
                    args.append(filtros[key])
            if filtros.get('busca'):
                criterios.append("(contains(lower(descricao),lower(?)) OR contains(lower(marca),lower(?)))")
                args.extend([filtros['busca']]*2)
            where = ' WHERE ' + ' AND '.join(criterios) if criterios else ''
            stats = db.execute("""SELECT status,COUNT(*),SUM(CASE WHEN qtd>0 AND
                (status='excesso' OR (ultima IS NOT NULL AND dias>90)) THEN valor ELSE 0 END),
                SUM(cobertura),COUNT(cobertura) FROM giro_linhas""" + where + " GROUP BY status", args).fetchall()
            counts = dict.fromkeys(('atendendo','alerta','faltando','excesso'),0)
            capital = cobertura = 0.0
            conhecidos = 0
            for status, total, valor, soma, numero in stats:
                counts[status] = total
                capital += valor or 0
                cobertura += soma or 0
                conhecidos += numero
            selecionados = filtros.get('status',[])
            total = sum(counts[s] for s in set(selecionados)) if selecionados else sum(counts.values())
            where_antes_status, args_antes_status = where, tuple(args)
            if selecionados:
                where += (' AND ' if where else ' WHERE ') + 'status IN (SELECT unnest(?::VARCHAR[]))'
                args.append(selecionados)
            ordem = ORDENS[filtros.get('ordem','valor_estoque')]
            direcao = 'DESC' if filtros.get('dir','desc') == 'desc' else 'ASC'
            limite = filtros.get('limite',50)
            offset = min(filtros.get('offset',0), ((max(total,1)-1)//limite)*limite)
            cursor = db.execute('''SELECT ?::INTEGER cod_empresa_bi,filial cod_empresa,produto cod_produto,
                COALESCE(descricao,'') produto,COALESCE(marca,'') marca,COALESCE(nome_grupo,'') grupo,nome empresa,
                qtd quantidade_estoque,valor valor_estoque,vendas total_vendas,0 total_compras,
                CASE WHEN qtd>0 THEN vendas/qtd ELSE 0 END giro,status,
                CASE WHEN ultima IS NOT NULL THEN dias END dias_sem_venda,CAST(ultima AS VARCHAR) ultima_venda,
                saida total_saida_venda,0 total_entrada_compra,0 total_saida_transferencia,
                0 total_entrada_transferencia,cobertura cobertura_meses
                FROM giro_linhas''' + where + f' ORDER BY {ordem} {direcao},valor DESC,cod_produto,filial LIMIT ? OFFSET ?',
                [int(base.empresa),*args,limite,offset])
            cols = [col[0] for col in cursor.description]
            linhas = [dict(zip(cols,row)) for row in cursor.fetchall()]
            opcoes = {key: [r[0] for r in db.execute(f'SELECT DISTINCT {col} FROM giro_linhas WHERE {col} IS NOT NULL ORDER BY 1').fetchall()]
                      for key,col in [('marcas','marca'),('grupos','nome_grupo')]}
            extras = {}
            if filtros.get('analise'):
                extras['analise'], origem_analise = analise_giro(db, where_antes_status, args_antes_status, where, args,
                    empresa=base.empresa, inicio=inicio, fim=fim, instante=instante, fontes=fontes_analise)
                if origem_analise is not None:
                    origem = min(origem, origem_analise)
            db.commit()
        except Exception:
            db.rollback()
            raise
    if datetime.now(timezone.utc)-origem >= VALIDADE:
        raise RelatorioVencido('Consulta de giro vencida')
    return {'origem':origem,'versao':versao,'dados':{'cod_empresa_bi':int(base.empresa),'cod_empresas':list(ESCOPOS[base.empresa].filiais),
            'itens':linhas,'total':total,'offset':offset,'opcoes':opcoes,**extras,
            'resumo':{'counts':counts,'idleCapital':capital,'knownCoverageCount':conhecidos,
                      'averageKnownCoverageMonths':cobertura/conhecidos if conhecidos else 0}}}
