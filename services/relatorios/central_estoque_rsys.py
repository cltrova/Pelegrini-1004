"""Dados da Central de Estoque em lotes por código do produto."""
from estoque_rsys import ESCOPOS


def catalogo_central(cursor, empresa, *, depois=None, limite=100):
    escopo = ESCOPOS.get(empresa)
    if not escopo or type(limite) is not int or not 1 <= limite <= 500:
        raise ValueError('Empresa ou tamanho de lote inválido')
    if depois is not None and type(depois) is not int:
        raise ValueError('Código de retomada inválido')
    empresas = ','.join(map(str, escopo.filiais))
    proxima = ' AND P.Codigo > %s' if depois is not None else ''
    params = (depois,) if depois is not None else ()
    cursor.execute(f"""
        WITH ProdutosCentral AS (
            SELECT TOP ({limite}) P.Codigo,P.Descricao,P.NumFabricante,P.NumOriginal,P.Aplicacao,
                P.CodFornecedor,P.CodGrupo,G.Nome grupo,P.CodMarca,MA.Nome marca,P.CodLinha,L.Nome linha
            FROM dbo.Produtos P
            LEFT JOIN dbo.Grupos G ON G.Codigo=P.CodGrupo
            LEFT JOIN dbo.Marcas MA ON MA.Codigo=P.CodMarca
            LEFT JOIN dbo.Linhas L ON L.Codigo=P.CodLinha
            WHERE P.CodGrupo BETWEEN 10000 AND 99999999
                AND P.CodMarca BETWEEN '' AND 'ZZZZZ' AND P.Codigo NOT IN (8888888,9999999)
                AND (G.Nome IS NULL OR (G.Nome COLLATE Latin1_General_CI_AI NOT LIKE '%%FORCA P%%'
                     AND G.Nome COLLATE Latin1_General_CI_AI NOT LIKE '%% FP')){proxima}
            ORDER BY P.Codigo
        ),
        Datas AS (
            SELECT M.EmpresaEstoque,M.CodProduto,MAX(M.DataMovimento) data_ultima_movimentacao,
                MAX(CASE WHEN M.CodOperacao IN (62,14,61,400) AND M.TipoMovimento=2
                         THEN M.DataMovimento END) data_ultima_venda,
                MAX(CASE WHEN O.TipoMovimento=0 AND M.TipoMovimento=1
                         THEN M.DataMovimento END) data_ultima_compra,
                MAX(CASE WHEN O.TipoMovimento=3 THEN M.DataMovimento END) data_ultima_transferencia,
                MAX(R.referencia) ref_movimentacao,
                MAX(CASE WHEN M.CodOperacao IN (62,14,61,400) AND M.TipoMovimento=2
                         THEN R.referencia END) ref_venda,
                MAX(CASE WHEN O.TipoMovimento=0 AND M.TipoMovimento=1
                         THEN R.referencia END) ref_compra,
                MAX(CASE WHEN O.TipoMovimento=3 THEN R.referencia END) ref_transferencia
            FROM ProdutosCentral P
            INNER LOOP JOIN dbo.MovEstoque M WITH (INDEX(MovEstoque1)) ON M.CodProduto=P.Codigo
            JOIN dbo.Operacoes O ON O.Codigo=M.CodOperacao
            CROSS APPLY (VALUES (CONVERT(varchar(23),M.DataMovimento,121) + '|'
                + CONVERT(varchar(8),M.Empresa) + '|' + CONVERT(varchar(12),M.NumLancamento))) R(referencia)
            WHERE M.Empresa IN ({empresas}) AND M.EmpresaEstoque IN ({empresas})
                AND M.FlagMovEstoque=1 AND M.CodControle<>0
            GROUP BY M.EmpresaEstoque,M.CodProduto
        )
        SELECT {int(empresa)} cod_empresa_bi, E.Codigo cod_empresa,E.Nome empresa,
            P.Codigo cod_produto,P.Descricao produto,P.NumFabricante cod_fabricante,
            P.NumFabricante nr_fabricante,P.NumOriginal nr_original,P.Aplicacao aplicacao_produto,
            P.CodFornecedor cod_fornecedor,P.CodGrupo cod_grupo_produto,P.grupo,
            P.CodMarca cod_marca_produto,P.marca,P.CodLinha cod_linha,P.linha,
            EP.Localizacao localizacao_produto,EP.ClasseABC classe_abc,
            ISNULL(EP.QuantEstoque,0) quantidade_estoque,
            ISNULL(VC.ValorCustoMedio,0)*ISNULL(EP.QuantEstoque,0) valor_estoque,
            ISNULL(VC.ValorCustoMedio,0) custo_medio,
            ISNULL(VC.ValorCustoFor,0) custo_fornecedor,ISNULL(VC.ValorUltimaCompra,0) custo_ultima_compra,
            D.data_ultima_movimentacao,D.data_ultima_venda,D.data_ultima_compra,D.data_ultima_transferencia,
            D.ref_movimentacao,D.ref_venda,D.ref_compra,D.ref_transferencia
        FROM ProdutosCentral P CROSS JOIN dbo.Empresas E
        LEFT JOIN dbo.EstoqueProduto EP ON EP.CodProduto=P.Codigo AND EP.Empresa=E.Codigo
        LEFT JOIN dbo.ViewCustosProduto VC ON VC.Codigo=P.Codigo AND VC.Empresa=E.Codigo AND VC.FlagPrincipal=1
        LEFT JOIN Datas D ON D.CodProduto=P.Codigo AND D.EmpresaEstoque=E.Codigo
        WHERE E.Codigo IN ({empresas})
        ORDER BY P.Codigo,E.Codigo,VC.ValorCustoMedio,VC.ValorCustoFor,VC.ValorUltimaCompra
        OPTION (MAXDOP 1, RECOMPILE)
    """, params)
    colunas = [c[0] for c in cursor.description]
    return [dict(zip(colunas, linha, strict=True)) for linha in cursor.fetchall()]
