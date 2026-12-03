"""Read models for the Produtos screen, built from the scoped RSYS snapshot."""
from calendar import monthrange
from datetime import date, datetime, timezone
from decimal import Decimal
import json
import unicodedata

from historico import linhas_json
from vendedores_pelegrini import CCH, VENDEDORES_RECEITA_CCH

ABAS = frozenset(('marcas', 'top', 'categoria', 'sem-giro', 'resumo', 'produto', 'filtros', 'receita',
                  'dashboard', 'dashboard-vendedor', 'dashboard-detalhes'))
ORDENS_RECEITA = {
    'cod_pedido': 'try_cast(pedido AS BIGINT), pedido',
    'num_nf': 'try_cast(nf AS BIGINT), nf',
    'data_faturamento': 'data',
    'tipo': 'tipo',
    'vendedor_nome': 'lower(vendedor_nome)',
    'cliente_razao': 'lower(cliente)',
    'filial_nome': 'filial_codigo',
    'descricao': 'lower(descricao)',
    'valor_total': 'receita',
}
ESCOPO_VENDEDORES_RECEITA_CCH = """(codigo_vendedor IN (SELECT unnest(?::VARCHAR[]))
    OR (contains(upper(vendedor_nome), 'ERLAN') AND contains(upper(vendedor_nome), 'C.CH'))
    OR (contains(upper(vendedor_nome), 'WANDERSON') AND contains(upper(vendedor_nome), 'LIGEI')))"""
FILIAIS_RECEITA = {'1004': (1, 'Casa da Transmissão'), '10041': (2, 'Casa da Chevrolet')}
DOCUMENTO_CORRIGIDO_CT = 246509
LANCAMENTO_CORRIGIDO_CT = 2176384
VENDEDOR_CORRIGIDO_CT = '63'
VENDEDOR_COMPLEMENTAR_CCH = '59'
# Version the on-disk derived table independently from the RSYS watermark.
FATOS = 'produtos_painel_fatos_v1'
SERIE_DIA = 'produtos_dashboard_serie_dia'
RESUMO = 'produtos_painel_resumo_v2'
RANKING = 'produtos_painel_ranking_v1'
CFOP_RECEITA_CT = 'produtos_receita_cfop_6933_v1'
COMPLEMENTO_RECEITA_CCH = 'produtos_receita_complemento_cch_v1'
SERVICOS_RECEITA_CCH = 'produtos_receita_servicos_cch_v1'

def normalizar(coluna):
    return f"upper(strip_accents(trim(coalesce({coluna},''))))"


def combina_vendedor(codigo, nome, alvo):
    regras = []
    for canonico, _, aliases in CCH:
        if aliases == (canonico,):
            continue
        corresponde = ' OR '.join(f"{codigo}='{item}' OR contains({normalizar(nome)},'{item}')" for item in aliases)
        regras.append(f"WHEN {alvo}='{canonico}' THEN ({corresponde})")
    return f"""CASE WHEN {alvo}='999' AND {normalizar(nome)}='BRUNO B' THEN TRUE
        {' '.join(regras)}
        ELSE {codigo}={alvo} OR contains({normalizar(nome)}, {normalizar(alvo)}) END"""


def fonte(empresa, join=''):
    regras_codigo, regras_nome = [], []
    for codigo, nome, _ in CCH:
        condicao = combina_vendedor('cod_vendedor', 'nome_vendedor', f"'{codigo}'")
        regras_codigo.append(f"WHEN {condicao} THEN '{codigo}'")
        regras_nome.append(f"WHEN {condicao} THEN '{nome}'")
    if empresa == '10041':
        vendedor = f"""CASE {' '.join(regras_codigo)}
            ELSE coalesce(nullif(nullif(cod_vendedor,''),'0'), nullif(nullif(nome_vendedor,''),'0')) END"""
        vendedor_nome = f"""CASE {' '.join(regras_nome)}
            ELSE coalesce(nullif(nullif(nome_vendedor,''),'0'),
                          'Vendedor ' || nullif(nullif(cod_vendedor,''),'0')) END"""
    else:
        vendedor, vendedor_nome = 'cod_vendedor', 'nullif(coalesce(nullif(nome_vendedor,\'\'), cod_vendedor),\'\')'

    # Fixed paths use the exact aliases of the pinned RSYS procedure.
    return f"""
      WITH dados AS (
        SELECT p.* EXCLUDE (registro), json_extract_string(p.registro, [
          '$.cod_pedido', '$.num_nf', '$.data_movimento', '$.vendedor',
          '$.cod_cliente', '$.cliente', '$.cidade', '$.valordescontoitem', '$.num_cfop'
        ]) AS j
        FROM produtos p {join}
      ), valores AS (
        SELECT tipo, documento, movimento, dia, coalesce(j[3], dia::VARCHAR) AS data,
          coalesce(codigo,'') AS codigo,
          coalesce(nullif(trim(produto),''), 'Produto #' || nullif(codigo,''), 'Sem descrição') AS descricao,
          CASE WHEN regexp_full_match(trim(marca), '[0-9]+') THEN NULL ELSE nullif(trim(marca),'') END AS marca,
          grupo, coalesce(j[1],'') AS pedido, j[2] AS nf,
          trim(coalesce(j[4],'')) AS nome_vendedor, coalesce(vendedor::VARCHAR,'') AS cod_vendedor,
          j[5] AS cod_cliente, j[6] AS cliente, j[7] AS cidade,
          (CASE WHEN tipo=1 THEN -1 ELSE 1 END)*abs(coalesce(quantidade,0)) AS qtd,
          (CASE WHEN tipo=1 THEN -1 ELSE 1 END)*abs(coalesce(custo,0)) AS custo,
          coalesce(venda,0) AS venda, coalesce(devolucao,0) AS devolucao, coalesce(liquido,0) AS liquido,
          coalesce(try_cast(j[8] AS DECIMAL(26,4)),0) AS desconto,
          regexp_replace(coalesce(j[9],''),'[^0-9]','','g') AS cfop
        FROM dados
      ), corrigidos AS (
        SELECT * EXCLUDE (cod_vendedor, nome_vendedor),
            CASE WHEN corrigir THEN '63' ELSE cod_vendedor END AS cod_vendedor,
            CASE WHEN corrigir THEN 'FABIO R' ELSE nome_vendedor END AS nome_vendedor
        FROM (
          SELECT *, '{empresa}'='1004' AND trim(pedido)='529460' AND movimento={LANCAMENTO_CORRIGIDO_CT}
            AND documento={DOCUMENTO_CORRIGIDO_CT} AND trim(nf)='177852' AND cod_vendedor IN ('','0')
            AND nome_vendedor='' AS corrigir
          FROM valores
        )
      )
      SELECT tipo, documento, movimento, dia, data, codigo, descricao, marca, grupo, pedido, nf,
        upper(trim(coalesce(marca,'SEM MARCA'))) AS chave_marca,
        coalesce(nullif(grupo,''), marca, 'Sem categoria') AS categoria,
        {vendedor} AS codigo_vendedor, {vendedor_nome} AS vendedor_nome,
        cod_cliente, cliente, cidade, qtd, custo,
        CASE WHEN tipo=1 THEN -CASE WHEN cfop='1411' AND liquido<>0 THEN abs(liquido)
          ELSE greatest(0,abs(coalesce(nullif(devolucao,0),liquido))-CASE WHEN cfop='2202' THEN greatest(0,desconto) ELSE 0 END) END
        ELSE coalesce(nullif(abs(venda),0), nullif(abs(liquido),0), greatest(0,abs(venda)-abs(desconto))) END AS receita,
        (tipo=1 OR trim(pedido) NOT IN ('','0'))
          AND len(list_filter([pedido,nf,codigo,descricao,cliente,nome_vendedor,grupo,marca],
            v -> regexp_matches({normalizar('v')},'^(TOTAL|TOTAIS)( |$)') AND
              ({normalizar('v')} IN ('TOTAL','TOTAIS') OR starts_with({normalizar('v')},'TOTAIS '))))=0 AS elegivel
      FROM corrigidos
      QUALIFY row_number() OVER (PARTITION BY documento,movimento ORDER BY data,codigo,tipo)=1
    """


def preparar(db, empresa):
    painel_pronto = db.execute(
        'SELECT count(*) FROM duckdb_tables() WHERE table_name IN (?,?,?)', [FATOS, RESUMO, RANKING],
    ).fetchone()[0] == 3
    db.execute(f'CREATE TABLE IF NOT EXISTS {FATOS} AS {fonte(empresa)}')
    if empresa == '1004':
        db.execute(f'CREATE TABLE IF NOT EXISTS {CFOP_RECEITA_CT} AS {fonte_cfop_receita()}')
    else:
        db.execute(f'CREATE TABLE IF NOT EXISTS {COMPLEMENTO_RECEITA_CCH} AS {fonte_complemento_receita()}')
        db.execute(f'CREATE TABLE IF NOT EXISTS {SERVICOS_RECEITA_CCH} AS {fonte_servicos_receita()}')
    if not painel_pronto:
        gravar_resumo(db)
    preparar_serie(db, empresa)


def fonte_cfop_receita(join=''):
    return f'''SELECT P.tipo, P.documento, P.movimento, P.dia, P.vendedor AS codigo, coalesce(abs(P.venda),0) AS valor
        FROM produtos P {join}
        WHERE regexp_replace(coalesce(json_extract_string(P.registro,'$.num_cfop'),''),'[^0-9]','','g')='6933' '''


def criterio_servicos_receita(registro, produto):
    return f"""(regexp_replace(coalesce(json_extract_string({registro},'$.num_cfop'),''),'[^0-9]','','g') IN ('5933','6933')
        OR {normalizar(produto)} IN ('SERVICO','SERVICOS'))"""


def fonte_servicos_receita(join=''):
    return f'''SELECT P.documento, P.movimento, P.dia FROM produtos P {join}
        WHERE P.tipo=2 AND {criterio_servicos_receita('P.registro', 'P.produto')}'''


def fonte_complemento_receita(join=''):
    return f'''WITH itens_vendedor AS MATERIALIZED (
        SELECT F.tipo, F.documento, F.dia, F.codigo_vendedor, F.vendedor_nome, F.receita, F.qtd,
            P.devolucao, P.produto, P.registro
        FROM {FATOS} F {join}
        JOIN produtos P ON F.tipo=P.tipo AND F.documento=P.documento AND F.movimento=P.movimento AND F.dia=P.dia
        WHERE F.codigo_vendedor='{VENDEDOR_COMPLEMENTAR_CCH}' AND F.elegivel
        LIMIT ALL
    )
    SELECT * EXCLUDE(produto, registro) FROM itens_vendedor
    WHERE NOT {criterio_servicos_receita('registro', 'produto')}'''


def atualizar(db, empresa, *, alterados):
    dias = None
    tem_serie = serie_diaria_pronta(db)
    if alterados:
        documentos = '(SELECT DISTINCT documento FROM alterados) a'
        if tem_serie:
            dias = [dia for dia, in db.execute(f'''SELECT F.dia FROM {FATOS} F JOIN {documentos} ON a.documento=F.documento
                UNION SELECT P.dia FROM produtos P JOIN {documentos} ON a.documento=P.documento''').fetchall()]
        db.execute(f'DELETE FROM {FATOS} f USING {documentos} WHERE f.documento=a.documento')
        db.execute(f'INSERT INTO {FATOS} ' + fonte(empresa, f'JOIN {documentos} ON a.documento=p.documento'))
        if empresa == '1004':
            db.execute(f'DELETE FROM {CFOP_RECEITA_CT} f USING alterados a WHERE f.documento=a.documento AND f.tipo=a.tipo')
            db.execute(f'INSERT INTO {CFOP_RECEITA_CT} ' +
                       fonte_cfop_receita('JOIN alterados a ON a.documento=P.documento AND a.tipo=P.tipo'))
        else:
            db.execute(f'DELETE FROM {COMPLEMENTO_RECEITA_CCH} f USING {documentos} WHERE f.documento=a.documento')
            db.execute(f'INSERT INTO {COMPLEMENTO_RECEITA_CCH} ' +
                       fonte_complemento_receita(f'JOIN {documentos} ON a.documento=F.documento'))
            db.execute(f'DELETE FROM {SERVICOS_RECEITA_CCH} f USING alterados a WHERE f.documento=a.documento AND a.tipo=2')
            db.execute(f'INSERT INTO {SERVICOS_RECEITA_CCH} ' +
                       fonte_servicos_receita('JOIN alterados a ON a.documento=P.documento AND a.tipo=P.tipo'))
    else:
        db.execute(f'CREATE OR REPLACE TABLE {FATOS} AS {fonte(empresa)}')
        if empresa == '1004':
            db.execute(f'CREATE OR REPLACE TABLE {CFOP_RECEITA_CT} AS {fonte_cfop_receita()}')
        else:
            db.execute(f'CREATE OR REPLACE TABLE {COMPLEMENTO_RECEITA_CCH} AS {fonte_complemento_receita()}')
            db.execute(f'CREATE OR REPLACE TABLE {SERVICOS_RECEITA_CCH} AS {fonte_servicos_receita()}')
    gravar_resumo(db)
    if tem_serie:
        gravar_serie_diaria(db, empresa, dias)


def objetos(cursor):
    cols = [column[0] for column in cursor.description]
    return [{key: float(value) if isinstance(value, Decimal) else value
             for key, value in zip(cols, row, strict=True)} for row in cursor.fetchall()]


def marcas(db, base, args):
    rows = objetos(db.execute(base + """
        SELECT chave_marca AS marca,
            count(*) FILTER (WHERE tipo=2 AND receita>0)>0 AS vendeu,
            sum(receita) FILTER (WHERE tipo=2 AND receita>0) AS receita_venda,
            sum(custo) FILTER (WHERE tipo=2 AND receita>0) AS custo_venda,
            sum(qtd) FILTER (WHERE tipo=2 AND receita>0) AS qtd_venda,
            count(DISTINCT codigo) FILTER (WHERE tipo=2 AND receita>0) AS skus_venda,
            sum(receita) FILTER (WHERE tipo=1 AND receita<0) AS receita_devolucao,
            sum(custo) FILTER (WHERE tipo=1 AND receita<0) AS custo_devolucao,
            sum(qtd) FILTER (WHERE tipo=1 AND receita<0) AS qtd_devolucao,
            count(DISTINCT codigo) FILTER (WHERE tipo=1 AND receita<0) AS skus_devolucao
        FROM vendas
        WHERE (tipo=2 AND receita>0) OR (tipo=1 AND receita<0)
        GROUP BY 1
    """, args))
    total = sum(r['receita_venda'] or 0 for r in rows)
    result = []
    for row in rows:
        somente_devolucao = not row['vendeu']
        parte = 'devolucao' if somente_devolucao else 'venda'
        receita, custo = (row[f'{campo}_{parte}'] for campo in ('receita', 'custo'))
        lucro = receita - custo
        result.append(dict(marca=row['marca'], faturamento=receita, custo=custo, lucro=lucro,
                           margem=None if somente_devolucao else 100 * lucro / receita,
                           quantidade=row[f'qtd_{parte}'], produtos=row[f'skus_{parte}'],
                           participacao=0 if somente_devolucao or not total else 100 * receita / total,
                           somenteDevolucao=somente_devolucao))
    result.sort(key=lambda x: (x['somenteDevolucao'], -x['faturamento'], x['marca']))
    return result


def busca_sql(campos):
    return ' OR '.join(f"contains(lower(strip_accents(coalesce({col},''))), ?)" for col in campos)


def sku_base(base):
    return base + """, skus AS (
        SELECT codigo, first(descricao ORDER BY data,documento,movimento) AS descricao,
          first(marca ORDER BY data,documento,movimento) AS marca,
          first(grupo ORDER BY data,documento,movimento) AS grupo,
          sum(abs(qtd)) AS quantidade, sum(abs(receita)) AS faturamento, count(*) AS pedidos
        FROM vendas WHERE tipo=2 GROUP BY codigo
    )"""


def resumo_painel(db, base, params, termo, marca, *, sem_giro=None):
    linhas = marcas(db, base, params)
    filtros, args = busca_skus(termo, marca)
    if filtros:
        total_skus, visiveis = db.execute(sku_base(base) + f"""
            SELECT count(*), count(*) FILTER (WHERE {' AND '.join(filtros)}) FROM skus
        """, [*params, *args]).fetchone()
    else:
        total_skus, = db.execute(base + 'SELECT count(DISTINCT codigo) FROM vendas WHERE tipo=2', params).fetchone()
        visiveis = total_skus
    if termo:
        encontrados = set(r[0] for r in db.execute(base + f"""
            SELECT DISTINCT chave_marca FROM vendas WHERE marca IS NOT NULL AND
            ({busca_sql(('marca','descricao','cliente','nf','codigo'))})
        """, [*params, *([termo]*5)]).fetchall())
        linhas_visiveis = [x for x in linhas if x['marca'] in encontrados or termo in tirar_acentos(x['marca'])]
    else:
        linhas_visiveis = linhas
    if marca:
        linhas_visiveis = [x for x in linhas_visiveis if x['marca'] == marca]
    if sem_giro is None:
        sem_giro, _ = consultar_sem_giro(db, base, params, termo, marca, listar=False)
    return dict(porMarca=linhas_visiveis, totalMarcas=len(linhas), totalSkus=total_skus,
                totalSkusVisiveis=visiveis, semGiro=sem_giro,
                encontrouDados=bool(linhas or total_skus or sem_giro or db.execute(base + 'SELECT 1 FROM vendas LIMIT 1', params).fetchone()))


def tirar_acentos(value):
    return ''.join(c for c in unicodedata.normalize('NFD', value.lower()) if not '\u0300' <= c <= '\u036f')


def busca_skus(termo, marca):
    filtros, args = [], []
    if marca:
        filtros.append("upper(trim(coalesce(marca,'')))=?")
        args.append(marca)
    if termo:
        filtros.append(f"""({busca_sql(('descricao','marca','codigo'))} OR lower(marca) IN (
            SELECT DISTINCT lower(marca) FROM vendas WHERE marca IS NOT NULL AND
              ({busca_sql(('marca','descricao','cliente','nf','codigo'))})))""")
        args += [termo] * 8
    return filtros,args


def consultar_top(db, base, args, termo, marca, busca_top, limit, offset):
    filtros, params = busca_skus(termo, marca)
    if busca_top:
        filtros.append('(' + ' OR '.join(f"contains(lower(coalesce({col},'')),?)"
                                         for col in ('descricao','marca','codigo')) + ')')
        params += [busca_top] * 3
    filtro = ' WHERE ' + ' AND '.join(filtros) if filtros else ''
    origem = (f'WITH skus AS (SELECT * FROM {RANKING})' if not args and not termo else sku_base(base))
    consulta = origem + f""", total AS (SELECT coalesce(sum(faturamento),0) AS geral FROM skus),
        filtrados AS (SELECT * FROM skus{filtro}),
        totais AS (SELECT count(*) AS total,coalesce(sum(faturamento),0) AS receita,
                   coalesce(sum(quantidade),0) AS qtd FROM filtrados)
        SELECT f.codigo AS cod_produto, f.descricao, f.marca, f.grupo, f.quantidade, f.faturamento, f.pedidos,
          coalesce(100*f.faturamento/nullif(geral,0),0) AS participacao,
          totais.total, totais.receita AS somaReceita, totais.qtd AS somaQuantidade
        FROM totais CROSS JOIN total LEFT JOIN LATERAL (
          SELECT * FROM filtrados ORDER BY faturamento DESC, codigo LIMIT ? OFFSET ?
        ) f ON TRUE ORDER BY f.faturamento DESC, f.codigo"""
    rows = objetos(db.execute(consulta,[*args,*params,limit,offset]))
    totais = {k: rows[0][k] for k in ('total','somaReceita','somaQuantidade')}
    produtos = []
    for row in rows:
        if row['cod_produto'] is not None:
            for key in totais:
                row.pop(key)
            produtos.append(row)
    return {**totais,'produtos':produtos}


def consultar_categorias(db, base, args, termo):
    where = f" WHERE {busca_sql(('chave',))}" if termo else ''
    return objetos(db.execute(base + f"""
        , grupos AS (
          SELECT categoria AS chave,sum(receita) AS faturamento,sum(qtd) AS quantidade,count(DISTINCT codigo) AS produtos
          FROM vendas GROUP BY 1
        ), total AS (SELECT sum(greatest(0,faturamento)) AS geral FROM grupos)
        SELECT chave,faturamento,quantidade,produtos,coalesce(100*faturamento/nullif(geral,0),0) AS participacao
        FROM grupos CROSS JOIN total{where} ORDER BY faturamento DESC, chave
    """, [*args, *([termo] if termo else [])]))


def consultar_sem_giro(db, base, params, termo, marca, *, listar):
    filtros, args = [], []
    if marca:
        filtros.append("upper(trim(coalesce(marca,'')))=?")
        args.append(marca)
    if termo:
        filtros.append(f"({busca_sql(('descricao','marca','codigo'))})")
        args += [termo]*3
    filtro = ' AND ' + ' AND '.join(filtros) if filtros else ''
    sql = base + f"""
       , catalogo AS (
           SELECT DISTINCT ON (codigo) codigo, descricao, marca, data
           FROM escopo ORDER BY codigo, data DESC, documento, movimento
       ), sem_giro AS (
           SELECT * FROM catalogo c WHERE NOT EXISTS (SELECT 1 FROM vendas v WHERE v.tipo=2 AND v.codigo=c.codigo){filtro}
       )
    """
    args = [*params, *args]
    if not listar:
        count, = db.execute(sql + 'SELECT count(*) FROM sem_giro', args).fetchone()
        return count, []
    result = objetos(db.execute(sql + """SELECT codigo AS cod_produto,descricao,marca,data AS ultimaVenda,
            date_diff('day',try_cast(data AS DATE), current_date) AS diasSemVenda,
            count(*) OVER () AS total FROM sem_giro ORDER BY data NULLS FIRST, codigo LIMIT 300""", args))
    total = result[0]['total'] if result else 0
    for row in result:
        row.pop('total')
    return total,result


COLUNAS_NF = """data,nf AS num_nf,codigo AS cod_produto,descricao,marca,cod_cliente AS cliente_codigo,
    cliente AS cliente_razao,cidade AS cliente_cidade,receita,custo,receita-custo AS lucro,
    coalesce(100*(receita-custo)/nullif(abs(receita),0),0) AS margem,vendedor_nome,
    CASE WHEN tipo=1 THEN 'DEVOLUCAO' ELSE 'PEDIDO' END AS tipo"""


def consultar_nf(db, base, args, termo, marca, tipo, limit, offset):
    filtros = ['tipo=?']
    params = [*args, tipo]
    if marca:
        filtros.append("upper(trim(coalesce(marca,'')))=?")
        params.append(marca)
    if termo:
        filtros.append(f"({busca_sql(('descricao','cliente','marca','vendedor_nome','nf','codigo'))})")
        params += [termo]*6
    where = ' AND '.join(filtros)
    total, = db.execute(base + f'SELECT count(*) FROM vendas WHERE {where}', params).fetchone()
    rows = objetos(db.execute(base + f"""
        SELECT {COLUNAS_NF} FROM vendas WHERE {where}
        ORDER BY data DESC,codigo,documento,movimento LIMIT ? OFFSET ?
    """, [*params, limit, offset]))
    return {'linhas': rows, 'total': total}


def base_receita(empresa, inicio, fim, vendedores, cliente, tipo_base, busca):
    base, args = base_painel(inicio, fim, vendedores, tipo_base)
    filtros = []
    if empresa == '10041':
        filtros.append(ESCOPO_VENDEDORES_RECEITA_CCH)
        args.append(list(VENDEDORES_RECEITA_CCH))
    if cliente:
        filtros.append('cod_cliente=?')
        args.append(cliente)
    if busca:
        campos = ('pedido', 'nf', 'cliente', 'vendedor_nome', 'descricao', 'marca')
        filtros.append('(' + ' OR '.join(f"contains(lower(coalesce({campo},'')), ?)" for campo in campos) + ')')
        args.extend([busca] * len(campos))
    where = ' WHERE ' + ' AND '.join(filtros) if filtros else ''
    return base + f', encontrados AS (SELECT * FROM vendas{where})', args


def sql_itens_receita(ordem, direcao):
    if ordem not in ORDENS_RECEITA or direcao not in ('asc', 'desc'):
        raise ValueError('Ordenação da receita inválida')
    ordenacao = ', '.join(f'{campo} {direcao} NULLS LAST' for campo in ORDENS_RECEITA[ordem].split(', '))
    return f'''SELECT
        CAST(documento AS VARCHAR) || '-' || CAST(movimento AS VARCHAR) || '-' || CAST(tipo AS VARCHAR) AS id,
        pedido AS cod_pedido, nf AS num_nf, data AS data_faturamento,
        CASE WHEN tipo=1 THEN 'DEVOLUCAO' ELSE 'PEDIDO' END AS tipo,
        vendedor_nome, cliente AS cliente_razao, descricao, receita AS valor_total,
        ? AS filial_codigo, ? AS filial_nome
        FROM encontrados WHERE ? IS NULL OR tipo=?
        ORDER BY {ordenacao}, documento, movimento, encontrados.tipo'''


def consultar_receita(db, empresa, inicio, fim, vendedores, cliente, tipo_base, busca, movimento,
                     ordem, direcao, limit, offset):
    sql = sql_itens_receita(ordem, direcao)
    base, args = base_receita(empresa, inicio, fim, vendedores, cliente, tipo_base, busca)
    contagem, = objetos(db.execute(base + '''SELECT count(*) AS todos,
        count(*) FILTER (WHERE tipo=2) AS pedidos, count(*) FILTER (WHERE tipo=1) AS devolucoes,
        coalesce(sum(receita) FILTER (WHERE ? IS NULL OR tipo=?),0) AS receita FROM encontrados''',
        [*args, movimento, movimento]))
    total = {None: contagem['todos'], 1: contagem['devolucoes'], 2: contagem['pedidos']}[movimento]
    linhas = objetos(db.execute(base + sql + ' LIMIT ? OFFSET ?',
        [*args, *FILIAIS_RECEITA[empresa], movimento, movimento, limit, offset]))
    return {**contagem, 'total': total, 'linhas': linhas}


def detalhes_produto(db, base, params, codigo, tipo):
    base += ', item AS (SELECT * FROM vendas WHERE codigo=? AND tipo=?)'
    params = [*params, codigo, tipo]
    totais, = objetos(db.execute(base + '''SELECT coalesce(sum(receita),0) AS receita,
        coalesce(sum(custo),0) AS custo, count(*) AS pedidos FROM item''', params))
    venda = tipo == 2
    clientes = objetos(db.execute(base + """
        SELECT coalesce(nullif(cliente,''),'Cliente '||coalesce(cod_cliente,'undefined')) AS nome,
            sum(abs(receita)) AS receita,count(*) AS pedidos FROM item
        GROUP BY 1 ORDER BY receita DESC,nome LIMIT 5
    """, params))
    evolucao = objetos(db.execute(base + """
        SELECT strftime(dia,'%Y-%m') AS mes, sum(abs(receita)) AS valor FROM item GROUP BY 1 ORDER BY 1
    """, params))
    notas = objetos(db.execute(base + f"SELECT {COLUNAS_NF} FROM item ORDER BY data DESC,documento,movimento LIMIT 8", params))
    receita, custo = (totais[k] if venda else abs(totais[k]) for k in ('receita','custo'))
    lucro = receita - custo if venda else 0
    return dict(receita=receita,custo=custo,lucro=lucro,margem=100*lucro/receita if venda and receita else 0,
                pedidos=totais['pedidos'],topClientes=clientes,evolucaoMensal=evolucao,ultimasNFs=notas)


def base_painel(inicio, fim, vendedores, movimento=None):
    recorte, args = [], []
    for value, clause in ((inicio,'dia>=?'),(fim,'dia<=?')):
        if value is not None:
            recorte.append(clause)
            args.append(value)
    periodo = (' WHERE ' + ' AND '.join(recorte)) if recorte else ''
    base = f'WITH escopo AS (SELECT * FROM {FATOS}{periodo}), vendas AS (SELECT * FROM escopo WHERE elegivel'
    if movimento is not None:
        base += ' AND tipo=?'
        args.append(movimento)
    if vendedores:
        matches = combina_vendedor("coalesce(codigo_vendedor,'')", 'vendedor_nome', 'v.alvo')
        base += f' AND EXISTS(SELECT 1 FROM unnest(?::VARCHAR[]) v(alvo) WHERE {matches})'
        args.append(vendedores)
    return base + ') ', args


def base_dashboard(inicio, fim, vendedores, movimento, cliente):
    base, args = base_painel(inicio, fim, vendedores, movimento)
    where = ' WHERE cod_cliente=?' if cliente else ''
    return base + f', itens_dashboard AS (SELECT * FROM vendas{where}) ', [*args, cliente] if cliente else args


def ajustes_receita_dashboard(db, empresa, inicio, fim):
    """Mantém os insumos do cartão oficial mesmo sem baixar as linhas de Produtos."""
    inicio, fim = inicio or date.min, fim or date.max
    if empresa == '10041':
        detalhes = objetos(db.execute(f'''SELECT codigo_vendedor AS codigo,
            coalesce(min(nullif(vendedor_nome,codigo_vendedor)),codigo_vendedor) AS nome,
            sum(receita) AS total, sum(abs(coalesce(devolucao,0))) AS devolucoes, sum(qtd) AS qtdFat, 0 AS corrigido
            FROM {COMPLEMENTO_RECEITA_CCH} WHERE dia BETWEEN ? AND ?
            GROUP BY codigo_vendedor''', [inicio, fim]))
        return {'cfop_6933': [], 'detalhes': detalhes}

    cfop = objetos(db.execute(f'''SELECT codigo::VARCHAR AS codigo, sum(valor) AS valor
        FROM {CFOP_RECEITA_CT} WHERE dia BETWEEN ? AND ? AND tipo=2 AND codigo IS NOT NULL
        GROUP BY codigo ORDER BY codigo''', [inicio, fim]))

    corrigido = db.execute(f'''SELECT F.receita FROM {FATOS} F
        JOIN produtos P ON F.tipo=P.tipo AND F.documento=P.documento AND F.movimento=P.movimento AND F.dia=P.dia
        WHERE F.documento=? AND F.movimento=? AND F.codigo_vendedor=? AND F.elegivel AND F.dia BETWEEN ? AND ?
            AND coalesce(P.vendedor,0)=0
            AND trim(coalesce(json_extract_string(P.registro,'$.vendedor'),''))=''
            AND trim(coalesce(json_extract_string(P.registro,'$.cod_pedido'),''))='529460'
            AND trim(coalesce(json_extract_string(P.registro,'$.num_nf'),''))='177852'
            AND regexp_replace(coalesce(json_extract_string(P.registro,'$.num_cfop'),''),'[^0-9]','','g')<>'6933'
        LIMIT 1''', [DOCUMENTO_CORRIGIDO_CT, LANCAMENTO_CORRIGIDO_CT, VENDEDOR_CORRIGIDO_CT, inicio, fim]).fetchone()
    detalhes = []
    if corrigido and corrigido[0] > 0:
        detalhes = objetos(db.execute(f'''SELECT F.codigo_vendedor AS codigo,
            coalesce(min(nullif(F.vendedor_nome,F.codigo_vendedor)),F.codigo_vendedor) AS nome,
            sum(F.receita) AS total, sum(abs(coalesce(P.devolucao,0))) AS devolucoes,
            sum(F.qtd) AS qtdFat, cast(? AS DECIMAL(26,4)) AS corrigido
            FROM {FATOS} F JOIN produtos P
                ON F.tipo=P.tipo AND F.documento=P.documento AND F.movimento=P.movimento AND F.dia=P.dia
            WHERE F.codigo_vendedor=? AND F.elegivel AND F.dia BETWEEN ? AND ? AND P.dia BETWEEN ? AND ?
                AND NOT EXISTS (SELECT 1 FROM {CFOP_RECEITA_CT} C
                    WHERE C.tipo=F.tipo AND C.documento=F.documento AND C.movimento=F.movimento AND C.dia=F.dia)
            GROUP BY F.codigo_vendedor''', [corrigido[0], VENDEDOR_CORRIGIDO_CT, inicio, fim, inicio, fim]))
    return {'cfop_6933': cfop, 'detalhes': detalhes}


def intervalos_serie_dashboard(db, empresa, inicio, fim, inicio_mes, fim_mes, detalhes):
    if not detalhes:
        desde, ate = max(inicio or inicio_mes, inicio_mes), min(fim or fim_mes, fim_mes)
        if desde <= ate:
            yield desde, ate
        return
    primeiro, ultimo = db.execute(f'SELECT min(dia),max(dia) FROM {FATOS}').fetchone()
    if primeiro is None:
        return
    desde, ate = max(inicio or primeiro, primeiro), min(fim or ultimo, ultimo)
    anos = 2 if empresa == '1004' else 1
    while desde <= ate:
        limite = min(ate, date(min(desde.year + anos - 1, 9999), 12, 31))
        yield desde, limite
        if limite == ate:
            break
        desde = date(limite.year + 1, 1, 1)


REALIZADO_GRAFICO = '''CASE WHEN tipo=1 THEN -abs(coalesce(nullif(devolucao,0),liquido))
    ELSE coalesce(nullif(abs(liquido),0),greatest(0,abs(venda)-abs(desconto)))-abs(devolucao) END'''


def serie_diaria_pronta(db):
    return db.execute('SELECT 1 FROM duckdb_tables() WHERE table_name=?', [SERIE_DIA]).fetchone() is not None


def preparar_serie(db, empresa):
    if serie_diaria_pronta(db):
        return
    db.execute(f'''CREATE TABLE {SERIE_DIA} (
        dia DATE, codigo_vendedor VARCHAR, vendedor_nome VARCHAR, tipo TINYINT,
        realizado DECIMAL(38,4), itens BIGINT
    )''')
    gravar_serie_diaria(db, empresa)


def valores_serie_dashboard(desde, ate, vendedores, movimento, cliente, dias=None):
    base, args = base_dashboard(desde, ate, vendedores, movimento, cliente)
    filtro_dias = ' AND I.dia IN (SELECT unnest(?::DATE[]))' if dias else ''
    sql = base + f''', valores_grafico AS (
        SELECT I.dia,I.codigo_vendedor,I.vendedor_nome,I.tipo,
            coalesce(P.liquido,0) AS liquido, coalesce(P.devolucao,0) AS devolucao,
            coalesce(P.venda,0) AS venda,
            coalesce(try_cast(json_extract_string(P.registro,'$.valordescontoitem') AS DECIMAL(26,4)),0) AS desconto
        FROM itens_dashboard I JOIN produtos P
            ON P.tipo=I.tipo AND P.documento=I.documento AND P.movimento=I.movimento AND P.dia=I.dia
        WHERE P.dia>=? AND P.dia<=?{filtro_dias}
        QUALIFY row_number() OVER (PARTITION BY I.tipo,I.documento,I.movimento ORDER BY P.registro)=1
    ) '''
    return sql, [*args, desde, ate, *([dias] if dias else [])]


def gravar_serie_diaria(db, empresa, dias=None):
    if dias == []:
        return
    if dias is None:
        db.execute(f'DELETE FROM {SERIE_DIA}')
    else:
        db.execute(f'DELETE FROM {SERIE_DIA} WHERE dia IN (SELECT unnest(?::DATE[]))', [dias])
    inicio, fim = (min(dias), max(dias)) if dias else (None, None)
    for desde, ate in intervalos_serie_dashboard(db, empresa, inicio, fim, None, None, True):
        recorte = [dia for dia in dias if desde <= dia <= ate] if dias else None
        if recorte == []:
            continue
        base, args = valores_serie_dashboard(desde, ate, [], None, None, recorte)
        db.execute(f'INSERT INTO {SERIE_DIA} ' + base + f'''
            SELECT dia,codigo_vendedor,vendedor_nome,tipo,sum({REALIZADO_GRAFICO}),count(*)
            FROM valores_grafico GROUP BY 1,2,3,4''', args)


def consultar_serie_preparada(db, inicio, fim, vendedores, movimento, inicio_mes, fim_mes):
    filtros = ['dia BETWEEN ? AND ?']
    args = [inicio or date.min, fim or date.max]
    if vendedores:
        matches = combina_vendedor("coalesce(codigo_vendedor,'')", 'vendedor_nome', 'v.alvo')
        filtros.append(f'EXISTS(SELECT 1 FROM unnest(?::VARCHAR[]) v(alvo) WHERE {matches})')
        args.append(vendedores)
    if movimento is not None:
        filtros.append('tipo=?')
        args.append(movimento)
    return objetos(db.execute(f'''SELECT min(dia) AS dia,codigo_vendedor AS codigo,min(vendedor_nome) AS nome,
        sum(realizado) AS realizado,sum(itens) AS itens FROM {SERIE_DIA} WHERE {' AND '.join(filtros)}
        GROUP BY CASE WHEN dia BETWEEN ? AND ? THEN dia ELSE date_trunc('month',dia) END,codigo_vendedor
        ORDER BY dia,codigo_vendedor''', [*args, inicio_mes, fim_mes]))


def consultar_dashboard(db, inicio, fim, vendedores, movimento, cliente, mes_grafico, *, empresa, detalhes=False):
    base, args = base_dashboard(inicio, fim, vendedores, movimento, cliente)
    indicadores = objetos(db.execute(base + '''SELECT
        GROUPING(codigo_vendedor)=1 AS totalizador, codigo_vendedor AS codigo, min(vendedor_nome) AS nome,
        count(*) AS itens, count(DISTINCT cod_cliente) + coalesce(bool_or(cod_cliente IS NULL), false)::INTEGER AS clientes,
        count(DISTINCT nullif(nullif(trim(pedido),''),'0')) FILTER (WHERE tipo=2) AS pedidos,
        coalesce(sum(receita),0) AS receita_itens,
        coalesce(-sum(receita) FILTER (WHERE tipo=1),0) AS devolucoes_itens
        FROM itens_dashboard GROUP BY GROUPING SETS ((), (codigo_vendedor)) ORDER BY totalizador DESC,codigo''', args))
    for indicador in indicadores:
        del indicador['totalizador']
    tot, *por_vendedor = indicadores
    del tot['codigo'], tot['nome']

    if empresa == '1004':
        desde, ate = inicio or date.min, fim or date.max
        vendedores_receita = objetos(db.execute(base + f'''
            SELECT I.codigo_vendedor AS codigo, min(I.vendedor_nome) AS nome,
                count(DISTINCT nullif(nullif(trim(I.pedido),''),'0')) FILTER (WHERE I.tipo=2) AS pedidos,
                coalesce(sum(abs(P.devolucao)),0) AS devolucoes
            FROM itens_dashboard I JOIN produtos P
                ON I.tipo=P.tipo AND I.documento=P.documento
                    AND I.movimento IS NOT DISTINCT FROM P.movimento AND I.dia=P.dia
            WHERE I.codigo_vendedor NOT IN ('','0') AND P.dia BETWEEN ? AND ?
                AND NOT EXISTS (SELECT 1 FROM {CFOP_RECEITA_CT} C
                    WHERE C.tipo=I.tipo AND C.documento=I.documento
                        AND C.movimento IS NOT DISTINCT FROM I.movimento AND C.dia=I.dia)
            GROUP BY I.codigo_vendedor ORDER BY I.codigo_vendedor''', [*args, desde, ate]))
    else:
        vendedores_receita = objetos(db.execute(base + f'''
            SELECT I.codigo_vendedor AS codigo, count(DISTINCT trim(I.pedido)) AS pedidos, 0 AS devolucoes
            FROM itens_dashboard I
            WHERE I.tipo=2 AND {ESCOPO_VENDEDORES_RECEITA_CCH}
                AND NOT EXISTS (SELECT 1 FROM {SERVICOS_RECEITA_CCH} C WHERE C.documento=I.documento AND C.dia=I.dia
                    AND C.movimento IS NOT DISTINCT FROM I.movimento)
            GROUP BY I.codigo_vendedor ORDER BY I.codigo_vendedor''', [*args, list(VENDEDORES_RECEITA_CCH)]))

    serie = []
    if mes_grafico:
        inicio_mes = date.fromisoformat(mes_grafico + '-01')
        fim_mes = inicio_mes.replace(day=monthrange(inicio_mes.year, inicio_mes.month)[1])
        if detalhes and not cliente and serie_diaria_pronta(db):
            serie = consultar_serie_preparada(db, inicio, fim, vendedores, movimento, inicio_mes, fim_mes)
        else:
            agrupamento = "CASE WHEN dia BETWEEN ? AND ? THEN dia ELSE date_trunc('month',dia) END" if detalhes else 'dia'
            args_agrupamento = [inicio_mes, fim_mes] if detalhes else []
            contar_itens = ',count(*) AS itens' if detalhes else ''
            for desde, ate in intervalos_serie_dashboard(db, empresa, inicio, fim, inicio_mes, fim_mes, detalhes):
                base_mes, args_mes = valores_serie_dashboard(desde, ate, vendedores, movimento, cliente)
                serie.extend(objetos(db.execute(base_mes + f'''
                    SELECT min(dia) AS dia,codigo_vendedor AS codigo,min(vendedor_nome) AS nome{contar_itens},
                        sum({REALIZADO_GRAFICO}) AS realizado
                    FROM valores_grafico GROUP BY {agrupamento},codigo_vendedor ORDER BY dia,codigo_vendedor''',
                    [*args_mes, *args_agrupamento])))
    return {'indicadores': tot, 'vendedores': por_vendedor, 'vendedores_receita': vendedores_receita, 'serie_diaria': serie,
            'ajustes_receita': ajustes_receita_dashboard(db, empresa, inicio, fim)}


def consultar_dashboard_vendedor(db, empresa, inicio, fim, vendedores, movimento, cliente, codigo):
    base, args = base_dashboard(inicio, fim, vendedores, movimento, cliente)
    corrigir = empresa == '1004' and codigo == VENDEDOR_CORRIGIDO_CT
    ajuste = f' OR (coalesce(vendedor,0)=0 AND documento={DOCUMENTO_CORRIGIDO_CT} AND movimento={LANCAMENTO_CORRIGIDO_CT})' if corrigir else ''
    base += f""", selecionados AS MATERIALIZED (
        SELECT tipo, documento, movimento, dia, venda, liquido, devolucao,
            json_extract_string(registro, ['$.uf','$.estado','$.valordescontoitem']) AS campos
        FROM produtos WHERE dia BETWEEN ? AND ? AND (vendedor=try_cast(? AS INTEGER){ajuste})
    ), itens AS MATERIALIZED (
        SELECT I.tipo, I.dia, I.cod_cliente, I.cliente,
            coalesce(nullif(P.campos[1],''),nullif(P.campos[2],''),'—') AS uf,
            coalesce(nullif(abs(P.liquido),0), nullif(greatest(0,abs(coalesce(P.venda,0)) -
                abs(coalesce(try_cast(P.campos[3] AS DECIMAL(26,4)),0))),0), abs(coalesce(P.venda,0))) AS valor,
            abs(coalesce(P.devolucao,0)) AS devolucao
        FROM itens_dashboard I JOIN selecionados P
            ON P.tipo=I.tipo AND P.documento=I.documento
              AND P.movimento IS NOT DISTINCT FROM I.movimento AND P.dia=I.dia
        QUALIFY row_number() OVER (PARTITION BY I.tipo,I.documento,I.movimento
            ORDER BY P.liquido,P.venda,P.devolucao,P.campos)=1
    ), pedidos AS (SELECT * FROM itens WHERE tipo=2)
    """
    args = [*args, inicio or date.min, fim or date.max, codigo]
    resultado = objetos(db.execute(base + ''' , totais AS (SELECT
        count(*) FILTER (WHERE tipo=2) AS qtdPedidos, count(*) FILTER (WHERE tipo=1) AS qtdDevolucoes,
        count(DISTINCT cod_cliente) FILTER (WHERE tipo=2) +
            coalesce(bool_or(tipo=2 AND cod_cliente IS NULL),false)::INTEGER AS qtdClientes,
        count(DISTINCT dia) FILTER (WHERE tipo=2) AS diasAtivos,
        coalesce(sum(devolucao) FILTER (WHERE tipo=1),0) AS totalDevolucoes FROM itens
    ), clientes AS (
        SELECT coalesce(nullif(first(cliente ORDER BY dia,cliente),''), 'Cliente ' ||
            coalesce(cod_cliente,'undefined')) AS nome, first(uf ORDER BY dia,cliente,uf) AS uf,
            sum(valor) AS valor, count(*) AS pedidos, cod_cliente
        FROM pedidos GROUP BY cod_cliente ORDER BY valor DESC,cod_cliente LIMIT 5
    ), estados AS (
        SELECT uf,sum(valor) AS valor FROM pedidos GROUP BY uf ORDER BY valor DESC,uf LIMIT 5
    ), melhor AS (
        SELECT dia,sum(valor) AS valor FROM pedidos GROUP BY dia ORDER BY valor DESC,dia LIMIT 1
    )
    SELECT totais.*,
        ARRAY(SELECT struct_pack(nome:=nome,uf:=uf,valor:=valor::DOUBLE,pedidos:=pedidos)
            FROM clientes ORDER BY valor DESC,cod_cliente) AS topClientes,
        ARRAY(SELECT struct_pack(uf:=uf,valor:=valor::DOUBLE) FROM estados ORDER BY valor DESC,uf) AS topUFs,
        melhor.dia AS dia, melhor.valor AS valor
    FROM totais LEFT JOIN melhor ON TRUE''', args))[0]
    dia, valor = resultado.pop('dia'), resultado.pop('valor')
    return dict(**resultado, melhorDia=(dia, valor) if dia else None)


def gravar_resumo(db):
    base, args = base_painel(None, None, [])
    total, produtos = consultar_sem_giro(db, base, args, '', '', listar=True)
    payload = {
        'marcas': resumo_painel(db, base, args, '', '', sem_giro=total),
        'categoria': {'categorias': consultar_categorias(db, base, args, '')},
        'sem-giro': {'total': total, 'produtos': produtos},
    }
    db.execute(f'CREATE OR REPLACE TABLE {RESUMO} AS SELECT ?::JSON AS dados', [linhas_json(payload)])
    db.execute(f'CREATE OR REPLACE TABLE {RANKING} AS ' + sku_base(base) + ' SELECT * FROM skus')


def consultar(db, *, aba, empresa, inicio, fim, vendedores, busca, marca, tipo, codigo, limit, offset,
              busca_top='', movimento=None, ordem='data_faturamento', direcao='desc', cliente='', tipo_base=None,
              mes_grafico=None):
    if aba == 'receita':
        return consultar_receita(db, empresa, inicio, fim, vendedores, cliente, tipo_base, busca.strip().lower(),
                                 movimento, ordem, direcao, limit, offset)
    if aba in ('dashboard', 'dashboard-detalhes'):
        return consultar_dashboard(db, inicio, fim, vendedores, movimento, cliente, mes_grafico,
                                  empresa=empresa, detalhes=aba == 'dashboard-detalhes')
    if aba == 'dashboard-vendedor':
        return consultar_dashboard_vendedor(db, empresa, inicio, fim, vendedores, movimento, cliente, codigo)
    base, args = base_painel(inicio, fim, vendedores, movimento)
    termo = tirar_acentos(busca.strip())
    marca = marca.strip().upper()
    if aba in ('marcas', 'categoria', 'sem-giro') and not args and not termo and not marca:
        dados = json.loads(db.execute(f'SELECT dados FROM {RESUMO}').fetchone()[0])[aba]
        if aba == 'sem-giro':
            hoje = datetime.now(timezone.utc).date()
            for produto in dados['produtos']:
                produto['diasSemVenda'] = (hoje - date.fromisoformat(produto['ultimaVenda'][:10])).days
        return dados
    if aba == 'marcas':
        return resumo_painel(db,base,args,termo,marca)
    if aba == 'top':
        return consultar_top(db,base,args,termo,marca,busca_top.strip().lower(),limit,offset)
    if aba == 'categoria':
        return {'categorias': consultar_categorias(db,base,args,termo)}
    if aba == 'sem-giro':
        count, rows = consultar_sem_giro(db,base,args,termo,marca,listar=True)
        return {'total': count, 'produtos': rows}
    if aba == 'resumo':
        return consultar_nf(db,base,args,termo,marca,tipo,limit,offset)
    if aba == 'produto':
        return detalhes_produto(db,base,args,codigo,tipo)
    if aba == 'filtros':
        anos = [str(r[0]) for r in db.execute(f'SELECT DISTINCT year(dia) FROM {FATOS} ORDER BY 1 DESC').fetchall()]
        vendedores = objetos(db.execute(f'''SELECT codigo_vendedor AS codigo, min(vendedor_nome) AS nome
            FROM {FATOS} WHERE codigo_vendedor IS NOT NULL AND codigo_vendedor NOT IN ('','0')
            GROUP BY 1 ORDER BY 2,1'''))
        return {'anos': anos, 'vendedores': vendedores}
    raise ValueError('Aba inválida')
