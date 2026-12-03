"""Página e totalizadores de pedidos faturados com a réplica reconciliada da VPS."""
from collections import Counter, defaultdict
from calendar import monthrange
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from functools import lru_cache
import json
import sqlite3

from carregar_pedidos_faturados import ESCALA_FATOS, VERSAO_FATOS_DASHBOARD, estado_atual, ler_metas_locais, revisao_conteudo
from estoque_rsys import ESCOPOS
from historico import RelatorioVencido, VALIDADE, VersaoTrocada
from pedidos_faturados import Somatorio, _metas_por_vendedor, _registros
from preparar_carteira_historica import ARQUIVOS, CARTEIRA_CHEVROLET, FUSO, INICIO, obter as obter_historico
from vendedores_pelegrini import NOMES_CHEVROLET, normalizar_nome, vendedor_chevrolet, vendedor_forca_p


FATOS_DO_RECORTE = '''WITH F AS (
    SELECT F.grupo,F.tipo,V.meta,F.totais,CASE WHEN F.tipo=1 THEN 1
        ELSE COALESCE(V.quantidade,M.quantidade,1) END repeticoes
    FROM fatos F LEFT JOIN metas_mes M ON F.tipo=2 AND M.mes=substr(F.data,1,7)
    LEFT JOIN metas_vendedor V ON V.mes=M.mes AND V.vendedor=CAST(json_extract(F.grupo,'$[8]') AS TEXT)
    WHERE F.data>=:inicio AND F.data<:fim
      AND (:vendedores='[]' OR CAST(json_extract(F.grupo,'$[8]') AS TEXT) IN
            (SELECT value FROM json_each(:vendedores)))
      AND (:movimento IS NULL OR F.tipo=:movimento)'''

def _multiplicadores(db, inicio, fim):
    metas = _metas_por_vendedor(ler_metas_locais(db, inicio[:7], fim[:7]))
    for (ano, mes), (codigos, vendedores) in metas.items():
        ch = f'{ano:04d}-{mes:02d}'
        if not codigos:
            continue
        db.execute('INSERT INTO metas_mes VALUES (?,?)', (ch,len(codigos)))
        for vendedor, registros in vendedores.items():
            valores = Counter(v for codigo in codigos for v in registros.get(codigo,[None]))
            db.executemany('INSERT INTO metas_vendedor VALUES (?,?,?,?)',
                           ((ch,str(vendedor),None if v is None else str(v.normalize()),n) for v,n in valores.items()))


def _decimal(v):
    return Decimal(v) / ESCALA_FATOS if v is not None else None


def _fatos_dashboard(db, chevrolet, params, projetados, *, completo=False):
    if projetados:
        codigo = 'F.codigo_cch' if chevrolet else 'F.codigo'
        tabela = 'fatos_dashboard F NOT INDEXED' if completo else 'fatos_dashboard F'
        return f'''WITH projetados AS (
            SELECT F.tipo,F.grupo,V.meta,F.mes,F.data,F.data fim,
                nullif(F.pedido,0) pedido,coalesce(F.cliente,'') cliente,
                F.codigo codigo_origem,{codigo} codigo,F.nome,F.valor,F.venda,
                CASE WHEN F.tipo=1 THEN 1 ELSE COALESCE(V.quantidade,M.quantidade,1) END repeticoes
            FROM {tabela} LEFT JOIN metas_mes M ON F.tipo=2 AND M.mes=substr(F.data,1,7)
            LEFT JOIN metas_vendedor V ON V.mes=M.mes AND V.vendedor=F.codigo
            WHERE F.data>=:inicio AND F.data<:fim AND {codigo} IS NOT NULL
                AND (:vendedores='[]' OR {codigo} IN (SELECT value FROM json_each(:vendedores)))
                AND (:movimento IS NULL OR F.tipo=:movimento))''', params
    codigo_origem = "COALESCE(CAST(json_extract(grupo,'$[8]') AS TEXT),'')"
    nome_origem = "json_extract(grupo,'$[9]')"
    chave = codigo_origem
    filtro_equipe = ''
    if chevrolet:
        selecionados = set(json.loads(params['vendedores']))

        @lru_cache(maxsize=1024)
        def vendedor_permitido(codigo, nome):
            vendedor = vendedor_chevrolet(codigo, nome)
            return vendedor if not selecionados or vendedor in selecionados else None

        db.create_function('vendedor_dashboard', 2, vendedor_permitido, deterministic=True)
        chave = f'vendedor_dashboard({codigo_origem},{nome_origem})'
        filtro_equipe = f' AND {chave} IS NOT NULL'
        params = {**params, 'vendedores': '[]'}
    sql = FATOS_DO_RECORTE + filtro_equipe + f'''), projetados AS (
        SELECT tipo,grupo,meta,substr(json_extract(totais,'$[1]'),1,7) mes,json_extract(totais,'$[0]') data,
            json_extract(totais,'$[1]') fim,
            nullif(json_extract(grupo,'$[2]'),0) pedido,
            COALESCE(json_extract(grupo,'$[3]'),'') cliente,
            {codigo_origem} codigo_origem, {chave} codigo, {nome_origem} nome,
            json_extract(totais,'$[7]') valor, json_extract(totais,'$[6]') venda, repeticoes
        FROM F)'''
    return sql, params


def _cobre_periodo(db, inicio, fim):
    primeira, ultima = db.execute('''SELECT (SELECT MIN(data) FROM fatos_dashboard),
        (SELECT MAX(data) FROM fatos_dashboard)''').fetchone()
    return primeira is not None and inicio <= primeira and fim > ultima


def _dashboard(db, empresa, filial, params, projetados):
    chevrolet = empresa == '10041'
    completo = projetados and _cobre_periodo(db, params['inicio'], params['fim'])
    sql, params = _fatos_dashboard(db, chevrolet, params, projetados, completo=completo)
    db.execute('PRAGMA temp.cache_size=-32768')
    db.execute('CREATE TEMP TABLE recorte_dashboard AS ' + sql + '''
        SELECT tipo,meta,MAX(mes) mes,pedido,cliente,codigo_origem,codigo,nome,
            SUM(repeticoes*valor) liquido
        FROM projetados GROUP BY grupo,tipo,meta
        HAVING COALESCE(nullif(trim(nome),''),codigo_origem)<>''
            AND ((tipo=1 AND ABS(liquido)>0) OR (tipo=2 AND nullif(trim(pedido),'') NOT IN ('0')
                AND (ABS(liquido)>0 OR ABS(SUM(repeticoes*venda))>0)))''', params)
    if not chevrolet:
        bloqueados = ((codigo, nome) for codigo, nome in db.execute('SELECT DISTINCT codigo,nome FROM recorte_dashboard')
                      if vendedor_forca_p(codigo, normalizar_nome(nome)))
        db.executemany('DELETE FROM recorte_dashboard WHERE codigo=? AND nome IS ?', list(bloqueados))
    total, pedidos, clientes, distintos = db.execute('''SELECT COUNT(*),COUNT(*) FILTER (WHERE tipo=2),
        COUNT(DISTINCT cliente),
        COUNT(DISTINCT pedido) FILTER (WHERE tipo=2)
        FROM recorte_dashboard''').fetchone()
    metas = defaultdict(Decimal)
    # O Dashboard anterior agrupava o ranking pelo código canônico da Chevrolet,
    # mas o vínculo de metas e receita da nota era pelo código original.
    for codigo, meta in db.execute('''SELECT codigo,MAX(CAST(meta AS NUMERIC)) FROM recorte_dashboard
            WHERE tipo=2 AND codigo_origem=codigo AND meta IS NOT NULL AND CAST(meta AS NUMERIC)>0
            GROUP BY codigo,mes'''):
        metas[codigo] += Decimal(str(meta))
    vendedores = [
        dict(codigo=codigo, nome=NOMES_CHEVROLET.get(codigo,nome) if chevrolet else nome, meta=metas[codigo], movimentos=quantidade,
             faturado=_decimal(vendas or 0), devolucoes=_decimal(devolucoes or 0))
        for codigo, nome, quantidade, vendas, devolucoes in db.execute('''SELECT codigo,MIN(nome),
            COUNT(*) FILTER (WHERE tipo=2),SUM(ABS(liquido)) FILTER (WHERE tipo=2 AND codigo_origem=codigo),
            SUM(ABS(liquido)) FILTER (WHERE tipo=1) FROM recorte_dashboard GROUP BY codigo ORDER BY codigo''')
    ]
    return dict(empresa=empresa, filial=filial, registros=total, clientes=clientes, movimentos_venda=pedidos,
                pedidos_distintos=distintos, vendedores=vendedores)


def _clientes(db, empresa, filial, params, projetados, vendedores=None):
    chevrolet = empresa == '10041'
    if not chevrolet:
        @lru_cache(maxsize=1024)
        def elegivel(codigo, nome):
            return not vendedor_forca_p(codigo, normalizar_nome(nome))

        db.create_function('vendedor_ct_carteira', 2, elegivel, deterministic=True)
    filtro_equipe = '' if chevrolet else 'WHERE vendedor_ct_carteira(codigo,nome)'
    completo = projetados and _cobre_periodo(db, params['inicio'], params['fim'])
    recorte = params if vendedores is not None else {**params, 'vendedores': '[]'}
    sql, argumentos = _fatos_dashboard(db, chevrolet, recorte, projetados, completo=completo)
    db.execute('PRAGMA temp.cache_size=-32768')
    db.execute('CREATE TEMP TABLE recorte_clientes AS ' + sql + f''', notas AS (
        SELECT grupo,tipo,cliente,codigo,nome,pedido,MIN(data) data,
            SUM(repeticoes*valor) liquido, SUM(repeticoes*venda) venda
        FROM projetados {filtro_equipe} GROUP BY grupo,tipo,meta
        HAVING COALESCE(nullif(trim(nome),''),codigo_origem)<>''
            AND ((tipo=1 AND ABS(liquido)>0) OR (tipo=2 AND nullif(trim(pedido),'') NOT IN ('0')
                AND (ABS(liquido)>0 OR ABS(venda)>0)))
    )
    SELECT tipo,cliente,codigo,nome,data,grupo,json_extract(grupo,'$[7]') uf,
        CASE WHEN tipo=2 THEN coalesce(nullif(abs(venda),0),abs(liquido),0) ELSE 0 END vendas,
        CASE WHEN tipo=1 THEN abs(liquido) ELSE 0 END devolucoes
    FROM notas''', argumentos)
    if vendedores is None:
        vendedores = [
            {'codigo': codigo, 'nome': (NOMES_CHEVROLET.get(codigo) if chevrolet else None) or nome or f'Vendedor {codigo}'}
            for codigo, nome in db.execute('SELECT codigo,MIN(nullif(trim(nome),\'\')) FROM recorte_clientes'
                                           ' WHERE codigo<>\'\' GROUP BY codigo ORDER BY 2,1')
        ]
        if params['vendedores'] != '[]':
            db.execute('DELETE FROM recorte_clientes WHERE codigo NOT IN (SELECT value FROM json_each(:vendedores))', params)
    db.execute('CREATE INDEX recorte_clientes_data ON recorte_clientes(cliente,data)')
    ufs = [uf for uf, in db.execute("SELECT DISTINCT uf FROM recorte_clientes WHERE uf<>'' ORDER BY uf")]
    clientes = [
        dict(codigo=codigo, razao=razao or f'Cliente {codigo}', fantasia=fantasia, cidade=cidade, uf=uf,
             faturamentoLiquido=_decimal(vendas-devolucoes), totalPedidos=pedidos, totalDevolucoes=_decimal(devolucoes),
             ticketMedio=float(_decimal(vendas)/pedidos) if pedidos else 0,
             ultimaCompra=ultima)
        for codigo, razao, fantasia, cidade, uf, vendas, devolucoes, pedidos, ultima in db.execute('''
            WITH totais AS (
                SELECT cliente,SUM(vendas) vendas,SUM(devolucoes) devolucoes,COUNT(*) FILTER (WHERE tipo=2) pedidos,
                  MAX(data) FILTER (WHERE tipo=2) ultima
                FROM recorte_clientes GROUP BY cliente
            )
            SELECT T.cliente,json_extract(C.grupo,'$[4]'),json_extract(C.grupo,'$[5]'),json_extract(C.grupo,'$[6]'),
                C.uf,T.vendas,T.devolucoes,T.pedidos,T.ultima
            FROM totais T JOIN recorte_clientes C ON C.rowid=(
                SELECT rowid FROM recorte_clientes WHERE cliente=T.cliente ORDER BY data DESC,rowid DESC LIMIT 1
            ) ORDER BY T.vendas-T.devolucoes DESC,T.cliente''')
    ]
    primeiras = {}
    if projetados:
        escopo = 'F.codigo_cch IS NOT NULL' if chevrolet else 'vendedor_ct_carteira(F.codigo,F.nome)'
        primeiras = dict(db.execute(f'''SELECT C.cliente,(
            SELECT substr(F.data,1,10) FROM fatos_dashboard F WHERE F.cliente=C.cliente AND F.tipo=2
              AND {escopo} AND coalesce(nullif(trim(F.nome),''),F.codigo)<>''
              AND nullif(trim(F.pedido),'') NOT IN ('0') AND (ABS(F.valor)>0 OR ABS(F.venda)>0)
            ORDER BY F.data LIMIT 1
        ) FROM (SELECT DISTINCT cliente FROM recorte_clientes WHERE cliente<>'') C'''))
    receita = sum((cliente['faturamentoLiquido'] for cliente in clientes), Decimal(0))
    for cliente in clientes:
        cliente['primeiraCompra'] = primeiras.get(cliente['codigo'])
        cliente['participacao'] = float(cliente['faturamentoLiquido'] * 100 / receita) if receita > 0 else 0
    meses = {}
    for mes, cliente, valor in db.execute('''
        SELECT substr(data,1,7),CAST(cliente AS TEXT),SUM(vendas-devolucoes) FROM recorte_clientes
        WHERE CAST(cliente AS TEXT) IN (SELECT value FROM json_each(?)) GROUP BY 1,2 ORDER BY 1,2''',
        (json.dumps([str(cliente['codigo']) for cliente in clientes[:5]]),)):
        meses.setdefault(mes, {})[str(cliente)] = _decimal(valor)
    return dict(empresa=empresa, filial=filial, clientes=clientes, ufsUnicas=ufs, vendedoresDisponiveis=vendedores,
                evolucaoTop5=[{'mes': mes, 'total': sum(valores.values()), **valores} for mes, valores in meses.items()])


def _metas_diarias(db, empresa, filial, params):
    db.execute('CREATE TEMP TABLE recorte_metas AS ' + FATOS_DO_RECORTE + ''')
        SELECT tipo,meta, MIN(json_extract(totais,'$[0]')) inicio, MAX(json_extract(totais,'$[1]')) fim,
            nullif(json_extract(grupo,'$[2]'),0) pedido,
            coalesce(CAST(json_extract(grupo,'$[8]') AS TEXT),'') codigo,
            json_extract(grupo,'$[9]') nome,
            SUM(repeticoes*json_extract(totais,'$[5]')) liquido,
            SUM(repeticoes*json_extract(totais,'$[6]')) venda,
            SUM(repeticoes*json_extract(totais,'$[7]')) valor
        FROM F GROUP BY grupo,tipo,meta''', {**params, 'vendedores': '[]'})
    inicio, fim = db.execute('''SELECT MIN(fim),MAX(fim) FROM recorte_metas
        WHERE fim>='1900-01-01' AND fim<'2100-01-01' ''').fetchone()
    meses = db.execute('''SELECT substr(fim,1,7),COUNT(*) FROM recorte_metas
        WHERE tipo=2 AND fim>='1900-01-01' AND fim<'2100-01-01'
        GROUP BY 1 ORDER BY 1 DESC LIMIT 4''').fetchall()
    mes = meses[0][0] if meses else fim[:7] if fim else params['fim'][:7]
    if len(meses) > 1 and meses[0][1] * 10 * (len(meses)-1) < 3 * sum(n for _, n in meses[1:]):
        mes = meses[1][0]
    periodo = dict(inicio=inicio[:10], fim=fim[:10], ultimoAno=mes[:4], ultimoMes=mes[5:]) if fim else None
    chevrolet = empresa == '10041'

    @lru_cache(maxsize=1024)
    def codigo_elegivel(codigo, nome):
        if chevrolet:
            return vendedor_chevrolet(codigo, nome)
        return None if vendedor_forca_p(codigo, normalizar_nome(nome)) else codigo

    db.create_function('codigo_metas', 2, codigo_elegivel, deterministic=True)
    selecionados = set(json.loads(params['vendedores']))
    vendedores = []
    disponiveis = []
    for codigo, nome, meta, valor in db.execute('''WITH elegiveis AS (
            SELECT *, codigo_metas(codigo,nome) vendedor FROM recorte_metas
            WHERE fim<:fim AND coalesce(nullif(trim(nome),''),codigo)<>'' AND (
                (tipo=1 AND abs(valor)>0) OR (tipo=2 AND nullif(trim(pedido),'') NOT IN ('0')
                    AND (abs(valor)>0 OR abs(liquido)>0 OR abs(venda)>0)))
        )
        SELECT vendedor, MIN(nullif(trim(nome),'')),
            MAX(CAST(meta AS NUMERIC)) FILTER (WHERE inicio LIKE :mes || '-%' AND tipo=2 AND codigo=vendedor),
            SUM(CASE WHEN tipo=1 THEN -abs(valor) ELSE abs(coalesce(liquido,0)) END)
                FILTER (WHERE inicio LIKE :mes || '-%' AND codigo=vendedor)
        FROM elegiveis WHERE vendedor IS NOT NULL GROUP BY vendedor ORDER BY vendedor''', {'mes': mes, 'fim': params['fim']}):
        nome = (NOMES_CHEVROLET.get(codigo) if chevrolet else None) or nome or f'Vendedor {codigo}'
        disponiveis.append(dict(codigo=codigo, nome=nome))
        if not selecionados or codigo in selecionados:
            vendedores.append(dict(codigo=codigo, nome=nome, meta=Decimal(str(meta or 0)),
                                    faturado=_decimal(valor or 0)))
    return dict(empresa=empresa, filial=filial, periodoDisponivel=periodo,
                vendedores=vendedores, vendedoresDisponiveis=disponiveis)


def _ano_anterior(dia):
    ano = dia.year - 1
    return date(ano, dia.month, min(dia.day, monthrange(ano, dia.month)[1]))


def _historico_geografico(db, empresa, filial, params, inicio, fim, projetados=False, vendedores=None):
    anterior_inicio, anterior_fim = _ano_anterior(inicio), _ano_anterior(fim)
    historico_inicio = min(anterior_inicio, fim - timedelta(days=181)).isoformat()
    chevrolet = empresa == '10041'
    # A data vem da mesma nota fiscal em todas as linhas de cada fato.
    completo = projetados and _cobre_periodo(db, historico_inicio, params['fim'])
    recorte = {**params, 'inicio': historico_inicio}
    if vendedores is None:
        recorte['vendedores'] = '[]'
    sql, argumentos = _fatos_dashboard(db, chevrolet, recorte, projetados, completo=completo)
    db.execute('PRAGMA temp.cache_size=-32768')
    db.execute('CREATE TEMP TABLE recorte_geografico AS ' + sql + ''', movimentos AS (
        SELECT grupo,tipo,cliente,codigo,nome,pedido,codigo_origem,substr(MAX(fim),1,10) dia,
            SUM(repeticoes*valor) liquido,SUM(repeticoes*venda) venda,
            substr(MIN(data) FILTER (WHERE data>=:inicio_atual),1,10) data_atual,
            SUM(repeticoes*valor) FILTER (WHERE data>=:inicio_atual) liquido_atual,
            SUM(repeticoes*venda) FILTER (WHERE data>=:inicio_atual) venda_atual
        FROM projetados GROUP BY grupo,tipo,meta
    ), validados AS (
        SELECT *, (dia<=:dia_fim AND ((tipo=1 AND abs(liquido)>0) OR
            (tipo=2 AND nullif(trim(pedido),'') NOT IN ('0') AND (abs(liquido)>0 OR abs(venda)>0)))) historico,
          ((tipo=1 AND abs(liquido_atual)>0) OR
            (tipo=2 AND nullif(trim(pedido),'') NOT IN ('0') AND
                (abs(liquido_atual)>0 OR abs(venda_atual)>0))) carteira
        FROM movimentos WHERE coalesce(nullif(trim(nome),''),codigo_origem)<>''
    )
    SELECT tipo,cliente,codigo,nome,CASE WHEN historico THEN dia END dia,
        CASE WHEN carteira THEN data_atual END data_pedido, json_extract(grupo,'$[4]') razao,
        json_extract(grupo,'$[5]') fantasia,json_extract(grupo,'$[6]') cidade,json_extract(grupo,'$[7]') uf,
        CASE WHEN historico AND tipo=1 THEN -((abs(liquido)+4999)/10000)
             WHEN historico THEN (abs(coalesce(nullif(venda,0),liquido,0))+5000)/10000 END centavos,
        CASE WHEN carteira AND tipo=1 THEN -abs(liquido_atual)
             WHEN carteira THEN abs(coalesce(nullif(venda_atual,0),liquido_atual,0)) END ao_milhao
    FROM validados WHERE historico OR carteira''',
        {**argumentos, 'dia_fim': fim.isoformat(), 'inicio_atual': inicio.isoformat()})
    if not chevrolet:
        bloqueados = [(codigo, nome) for codigo, nome in db.execute(
            'SELECT DISTINCT codigo,nome FROM recorte_geografico') if vendedor_forca_p(codigo, normalizar_nome(nome))]
        db.executemany('DELETE FROM recorte_geografico WHERE codigo=? AND nome IS ?', bloqueados)
    if vendedores is None:
        vendedores = [
            dict(codigo=codigo, nome=(NOMES_CHEVROLET.get(codigo) if chevrolet else None) or nome or f'Vendedor {codigo}')
            for codigo, nome in db.execute('''SELECT codigo, MIN(nullif(trim(nome),''))
                FROM recorte_geografico WHERE codigo<>'' AND data_pedido IS NOT NULL GROUP BY codigo ORDER BY 2,1''')
        ]
        if params['vendedores'] != '[]':
            db.execute('DELETE FROM recorte_geografico WHERE codigo NOT IN (SELECT value FROM json_each(:vendedores))', params)
    valores = dict(inicio=inicio.isoformat(), anterior_inicio=anterior_inicio.isoformat(), anterior_fim=anterior_fim.isoformat())
    meses = db.execute('''SELECT substr(dia,1,7),cidade,uf,
          coalesce(SUM(centavos) FILTER (WHERE dia>=:inicio),0),
          coalesce(SUM(centavos) FILTER (WHERE dia BETWEEN :anterior_inicio AND :anterior_fim),0)
        FROM recorte_geografico WHERE dia IS NOT NULL GROUP BY 1,2,3''', valores).fetchall()
    clientes = db.execute('''SELECT cliente,cidade,uf,razao,fantasia,MAX(dia) FILTER (WHERE tipo=2),
          coalesce(SUM(centavos) FILTER (WHERE dia>=:inicio),0),
          MAX(data_pedido), MAX(data_pedido) FILTER (WHERE tipo=2),
          COUNT(*) FILTER (WHERE data_pedido IS NOT NULL AND tipo=2), coalesce(SUM(ao_milhao),0)
        FROM recorte_geografico GROUP BY cliente,cidade,uf,razao,fantasia''', valores).fetchall()
    primeiro_dia, = db.execute('SELECT MIN(dia) FROM recorte_geografico').fetchone()
    return dict(empresa=empresa, filial=filial, primeiroDia=primeiro_dia, meses=meses, clientes=clientes,
                vendedoresDisponiveis=vendedores)


def consultar(diretorio, empresa, filial, *, inicio=None, fim=None, limite=50, offset=0, versao=None, agora=None,
              visao='lista', vendedores=(), movimento=None, usar_preparada=True):
    if (empresa not in ESCOPOS or type(filial) is not int or filial not in ESCOPOS[empresa].filiais
            or (inicio is not None and type(inicio) is not date) or (fim is not None and type(fim) is not date)
            or (inicio is not None and fim is not None and inicio > fim)
            or type(limite) is not int or not 1 <= limite <= 100 or type(offset) is not int or not 0 <= offset <= 2_147_483_647
            or visao not in ('lista', 'dashboard', 'clientes', 'metas', 'geografia')
            or (visao == 'geografia' and (inicio is None or fim is None or inicio.year < 1753)) or movimento not in (None, 1, 2)
            or not isinstance(vendedores, (tuple, list)) or len(vendedores)>64
            or any(not isinstance(v, str) or
                   (not 0 < len(v.strip()) <= 160 if visao == 'geografia'
                    else not v.isascii() or not v.isdecimal() or len(v) > 12)
                   for v in vendedores)
            or (visao == 'lista' and vendedores) or (visao != 'dashboard' and movimento is not None)):
        raise ValueError('Filtro de pedidos faturados inválido')
    params = dict(inicio=(inicio or date.min).isoformat(), fim=(fim or date.max).isoformat()+'Z',
                  limite=limite, offset=offset, vendedores=json.dumps(vendedores), movimento=movimento)
    agora = agora or datetime.now(timezone.utc)
    try:
        arquivo = diretorio / f'faturados-{empresa}-{filial}.sqlite'
        with closing(sqlite3.connect(arquivo.resolve().as_uri()+'?mode=ro',uri=True,timeout=2)) as db:
            db.executescript('''CREATE TEMP TABLE metas_vendedor (mes TEXT, vendedor TEXT, meta TEXT, quantidade INTEGER);
                CREATE INDEX metas_vendedor_mes ON metas_vendedor(mes,vendedor);
                CREATE TEMP TABLE metas_mes (mes TEXT PRIMARY KEY,quantidade INTEGER NOT NULL) WITHOUT ROWID;''')
            db.execute('BEGIN')
            estado = estado_atual(db)
            versao_schema = db.execute('PRAGMA user_version').fetchone()[0]
            if (not estado or (estado['empresa'],estado['filial']) != (empresa,filial) or estado['proximo'] is not None
                    or not estado['reconciliada'] or versao_schema not in (2,VERSAO_FATOS_DASHBOARD)):
                raise RelatorioVencido('Pedidos faturados aguardam a carga e a reconciliação da filial')
            origem = datetime.fromisoformat(estado['origem'])
            if not 0 <= (agora-origem).total_seconds() < VALIDADE.total_seconds():
                raise RelatorioVencido('Pedidos faturados aguardam atualização')
            revisao = f"{estado['identidade']}:{estado['watermark']}@{estado['origem']}"
            revisao_fatos = revisao_conteudo(db) if visao in ARQUIVOS else None
            if versao is not None and versao != revisao:
                raise VersaoTrocada('A versão dos faturados mudou')
            opcoes_vendedores = None
            if (usar_preparada and visao in ARQUIVOS
                    and movimento is None and versao is None and inicio == INICIO and fim == agora.astimezone(FUSO).date()):
                carteira_chevrolet = (empresa, filial, visao) == CARTEIRA_CHEVROLET and not vendedores
                salvo = obter_historico(diretorio, empresa, filial, fim, estado['identidade'], agora, visao,
                                       origem_atual=origem, versao_atual=revisao, revisao_atual=revisao_fatos,
                                       em_atualizacao=carteira_chevrolet)
                if salvo is not None:
                    if not vendedores:
                        return salvo
                    if visao == 'metas':
                        selecionados = set(vendedores)
                        dados = salvo['dados']
                        salvo['dados'] = {**dados, 'vendedores': [v for v in dados['vendedores']
                                                                 if v['codigo'] in selecionados]}
                        return salvo
                    if visao in ('clientes', 'geografia'):
                        revisao_salva = salvo.get('revisao_conteudo')
                        if salvo['versao'] == revisao or (revisao_salva and revisao_salva == revisao_fatos):
                            opcoes_vendedores = salvo['dados']['vendedoresDisponiveis']
                elif carteira_chevrolet:
                    raise RelatorioVencido('Carteira histórica em preparação')
            primeiro = min(_ano_anterior(inicio), fim - timedelta(days=181)).isoformat() if visao == 'geografia' else params['inicio']
            _multiplicadores(db, primeiro, params['fim'])
            metadados = dict(origem=origem, versao=revisao, revisao_conteudo=revisao_fatos)
            if visao == 'geografia':
                return dict(dados=_historico_geografico(db, empresa, filial, params, inicio, fim,
                                                        versao_schema == VERSAO_FATOS_DASHBOARD, opcoes_vendedores),
                            **metadados)
            if visao == 'dashboard':
                return dict(dados=_dashboard(db, empresa, filial, params, versao_schema == VERSAO_FATOS_DASHBOARD),
                            **metadados)
            if visao == 'clientes':
                return dict(dados=_clientes(db, empresa, filial, params, versao_schema == VERSAO_FATOS_DASHBOARD,
                                            opcoes_vendedores),
                            **metadados)
            if visao == 'metas':
                return dict(dados=_metas_diarias(db, empresa, filial, params), **metadados)
            db.execute('CREATE TEMP TABLE recorte AS ' + FATOS_DO_RECORTE + ''')
                SELECT grupo,tipo,meta,MIN(json_extract(totais,'$[0]')) inicio,MAX(json_extract(totais,'$[1]')) fim,
                    MAX(json_extract(totais,'$[2]')) documento,
                    SUM(repeticoes*json_extract(totais,'$[3]')) bruto,SUM(repeticoes*json_extract(totais,'$[4]')) desconto,
                    SUM(repeticoes*json_extract(totais,'$[5]')) liquido,SUM(repeticoes*json_extract(totais,'$[6]')) venda,
                    SUM(repeticoes*json_extract(totais,'$[7]')) liquido_final,SUM(repeticoes*json_extract(totais,'$[8]')) custo,
                    MAX(json_extract(totais,'$[9]')) comissao,MAX(json_extract(totais,'$[10]')) nota
                FROM F GROUP BY grupo,tipo,meta ORDER BY grupo,tipo,meta''', params)
            total, pedidos, devolucoes, vendas = db.execute('''SELECT COUNT(*),COUNT(*) FILTER (WHERE tipo=2),
                SUM(liquido_final) FILTER (WHERE tipo=1),SUM(liquido_final) FILTER (WHERE tipo=2) FROM recorte''').fetchone()
            grupos = {}
            for chave, meta, primeira, ultima, doc, *valores in db.execute('''WITH P AS (
                    SELECT rowid id FROM recorte ORDER BY fim DESC,rowid LIMIT :limite OFFSET :offset)
                SELECT R.grupo,R.meta,R.inicio,R.fim,R.documento,R.bruto,R.desconto,R.liquido,R.venda,R.liquido_final,
                    R.custo,R.comissao,R.nota FROM P JOIN recorte R ON R.rowid=P.id ORDER BY R.fim DESC,R.rowid''', params):
                chave = json.loads(chave)
                if chave[-1] is not None:
                    chave[-1] = datetime.fromisoformat(chave[-1])
                grupos[(*chave, Decimal(meta) if meta is not None else None)] = Somatorio(datetime.fromisoformat(primeira),
                    datetime.fromisoformat(ultima),doc,*(_decimal(v) for v in valores))
    except sqlite3.DatabaseError as erro:
        raise RelatorioVencido('Réplica de pedidos faturados indisponível') from erro
    dados = dict(empresa=empresa, filial=filial, itens=_registros(empresa, grupos), total=total, pedidos=pedidos,
                 vendas=_decimal(vendas or 0), devolucoes=_decimal(devolucoes or 0))
    return dict(dados=dados, origem=origem, versao=revisao)
