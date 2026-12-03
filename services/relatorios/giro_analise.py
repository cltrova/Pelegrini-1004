"""Indicadores da análise do Giro para o recorte inteiro na VPS."""

from contextlib import closing
from datetime import datetime
import sqlite3

from estoque_rsys import ESCOPOS
from giro_compras import consultar_compras
from historico import RelatorioVencido, VALIDADE


def _objetos(db, sql, args):
    cursor = db.execute(sql, args)
    nomes = [coluna[0] for coluna in cursor.description]
    return [dict(zip(nomes, linha, strict=True)) for linha in cursor.fetchall()]


def consultar(db, where, args, where_ranking, args_ranking, *, empresa, inicio, fim, instante, fontes=None):
    # A distribuição, os gráficos e o capital usam o recorte antes do filtro de status.
    dispersao = _objetos(db, """SELECT nome AS empresa,produto AS cod_produto,
        coalesce(descricao,'') AS produto,qtd AS estoque,vendas,valor FROM giro_linhas"""
        + where + ' ORDER BY valor DESC,cod_produto,filial LIMIT 100', args)
    faixas = _objetos(db, """WITH faixas AS (
        SELECT CASE WHEN ultima IS NULL THEN 4 WHEN dias<=30 THEN 0
            WHEN dias<=60 THEN 1 WHEN dias<=90 THEN 2 ELSE 3 END AS faixa
        FROM giro_linhas""" + where + """
    )
    SELECT faixa,count(*) AS count FROM faixas GROUP BY faixa ORDER BY faixa""", args)
    rotulos = ('0-30 dias', '31-60 dias', '61-90 dias', 'Mais de 90 dias', 'Sem historico')
    for linha in faixas:
        linha['faixa'] = rotulos[linha['faixa']]
    parado = 'qtd>0 AND (status=\'excesso\' OR (ultima IS NOT NULL AND dias>90))'
    capital = _objetos(db, """SELECT nome AS empresa,produto AS cod_produto,
        coalesce(descricao,'') AS produto,valor,dias AS dias_sem_venda FROM giro_linhas"""
        + (where + ' AND ' if where else ' WHERE ') + parado
        + ' ORDER BY valor DESC,cod_produto,filial LIMIT 10', args)
    giro = _objetos(db, """SELECT coalesce(descricao,'') AS "fullName",
        CASE WHEN qtd>0 THEN vendas/qtd ELSE 0 END AS giro FROM giro_linhas"""
        + where_ranking + ' ORDER BY giro DESC,valor DESC,produto,filial LIMIT 10', args_ranking)
    sem_venda = _objetos(db, """SELECT coalesce(descricao,'') AS "fullName",dias FROM giro_linhas"""
        + (where_ranking + ' AND ' if where_ranking else ' WHERE ') + 'ultima IS NOT NULL'
        + ' ORDER BY dias DESC,valor DESC,produto,filial LIMIT 10', args_ranking)
    escopo = ESCOPOS[empresa]
    db.execute("""CREATE TEMP TABLE giro_movimentos_mensais AS WITH recorte AS (
        SELECT filial,produto FROM giro_linhas""" + where + """
    )
    SELECT M.filial,M.produto,strftime(M.instante,'%Y-%m') AS mes,
        CAST(sum(CASE WHEN M.tipo=2 THEN abs(coalesce(M.quantidade,0)) ELSE -abs(coalesce(M.quantidade,0)) END
            * greatest(V.principais,1)) AS DOUBLE) AS vendas,
        CAST(sum(CASE WHEN M.tipo=2 THEN abs(coalesce(M.quantidade,0)*coalesce(M.custo,0)) ELSE 0 END
            * greatest(V.principais,1)) AS DOUBLE) AS custo_saida
    FROM movimentos M JOIN recorte R ON R.filial=M.filial AND R.produto=M.produto
    JOIN estoque_saldos V ON V.filial=M.empresa AND V.produto=M.produto
    WHERE M.instante>=? AND M.instante<? AND (
        (M.tipo=2 AND M.operacao IN (SELECT unnest(?::INTEGER[]))) OR
        (M.tipo=1 AND M.operacao IN (SELECT unnest(?::INTEGER[]))))
    GROUP BY 1,2,3""", [*args, inicio, fim, list(escopo.saidas), list(escopo.devolucoes)])
    vendas_mensais = _objetos(db, 'SELECT mes,sum(vendas) AS vendas FROM giro_movimentos_mensais GROUP BY mes ORDER BY mes', [])
    alertas = _objetos(db, """WITH meses_ativos AS (
        SELECT *, row_number() OVER (PARTITION BY filial,produto ORDER BY mes) AS ordem
        FROM giro_movimentos_mensais WHERE custo_saida>0
    ), tendencia AS (
        SELECT filial,produto,regr_slope(custo_saida,ordem) AS inclinacao,avg(custo_saida) AS media,
            max(custo_saida) AS pico,arg_max(custo_saida,mes) AS ultimo
        FROM meses_ativos GROUP BY filial,produto HAVING count(*)>=3
    ), em_queda AS (
        SELECT T.*, G.nome,G.descricao,G.marca,G.nome_grupo,G.qtd,G.valor,100*(T.pico-T.ultimo)/T.pico AS queda
        FROM tendencia T JOIN giro_linhas G USING(filial,produto)
        WHERE inclinacao/media< -0.05 AND 100*(pico-ultimo)/pico>20
        ORDER BY G.valor DESC,T.produto,T.filial LIMIT 12
    )
    SELECT ?::INTEGER AS cod_empresa_bi,E.filial AS cod_empresa,E.produto AS cod_produto,
        coalesce(E.descricao,'') AS produto,coalesce(E.marca,'') AS marca,coalesce(E.nome_grupo,'') AS grupo,
        E.nome AS empresa,E.qtd AS quantidade_estoque,E.valor AS valor_estoque,
        'declining' AS trend,E.inclinacao AS trendSlope,E.media AS avgSales,E.ultimo AS lastMonthSales,
        E.pico AS peakSales,E.queda AS dropPercent,
        list(struct_pack(month:=M.mes,qty:=M.custo_saida) ORDER BY M.mes) AS monthlySales
    FROM em_queda E JOIN meses_ativos M USING(filial,produto)
    GROUP BY ALL ORDER BY E.valor DESC,E.produto,E.filial""", [int(empresa)])
    resultado = dict(stockVersusSales=dispersao, noSaleBuckets=faixas, idleCapitalRanking=capital,
                     topGiro=giro, topParados=sem_venda, vendasMensais=vendas_mensais, alertas=alertas)
    if fontes is None:
        return resultado, None
    central, movimentos = fontes
    chaves = db.execute('SELECT filial,produto,valor FROM giro_linhas' + where, args).fetchall()
    abc, origem_abc = _classificacao(central, empresa, chaves, instante)
    compras, origem_compras = consultar_compras(movimentos, empresa,
        ((filial, produto) for filial, produto, _ in chaves), inicio, fim, instante)
    return dict(resultado, abcValueDistribution=abc, comprasMensais=compras), min(origem_abc, origem_compras)


def _classificacao(diretorio, empresa, chaves, instante):
    caminho = (diretorio / f'central-{empresa}.sqlite').resolve()
    try:
        with closing(sqlite3.connect(caminho.as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
            db.execute('BEGIN')
            estado = db.execute('SELECT origem FROM estado WHERE empresa=? AND carregado=1 AND reconciliado=1',
                                (empresa,)).fetchone()
            if not estado:
                raise RelatorioVencido('A classificação da Central ainda não foi conciliada')
            origem = datetime.fromisoformat(estado[0])
            if not 0 <= (instante - origem).total_seconds() < VALIDADE.total_seconds():
                raise RelatorioVencido('A classificação da Central está desatualizada')
            db.execute('CREATE TEMP TABLE giro_chaves (filial INTEGER,produto INTEGER,valor REAL,PRIMARY KEY(filial,produto)) WITHOUT ROWID')
            db.executemany('INSERT INTO giro_chaves VALUES (?,?,?)', chaves)
            linhas = _objetos(db, """WITH classificacao AS MATERIALIZED (
                SELECT G.valor,upper(trim((SELECT json_extract(I.registro,'$.classe_abc')
                    FROM itens I WHERE I.produto=G.produto AND I.filial=G.filial
                    AND json_extract(I.registro,'$.classe_abc')<>'' ORDER BY I.ordinal LIMIT 1))) AS classe
                FROM giro_chaves G
            )
            SELECT classe,sum(valor) AS valor,count(*) AS produtos FROM classificacao
            WHERE classe<>'' GROUP BY classe ORDER BY CASE classe WHEN 'A' THEN 0 WHEN 'B' THEN 1
                WHEN 'C' THEN 2 ELSE 3 END,classe""", [])
            return linhas, origem
    except sqlite3.Error as erro:
        raise RelatorioVencido('A classificação da Central está indisponível') from erro
