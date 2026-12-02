"""Dados da Central de Estoque em lotes por código do produto."""
from estoque_rsys import ESCOPOS, MAX_ALTERACOES


def produtos_de_movimentos(cursor, empresa, chaves):
    filiais = ESCOPOS[empresa].filiais
    if len(chaves) > 200 or any(filial not in filiais or type(lancamento) is not int
                               for filial, lancamento in chaves):
        raise ValueError('Movimentos fora do escopo da Central')
    if not chaves:
        return set()
    valores = ','.join(['(%s,%s)'] * len(chaves))
    parametros = tuple(valor for chave in chaves for valor in chave)
    cursor.execute(f'''SELECT DISTINCT M.CodProduto
        FROM (VALUES {valores}) K(Empresa,Lancamento)
        INNER LOOP JOIN dbo.MovEstoque M WITH (INDEX(PK_MovEstoque))
          ON M.Empresa=K.Empresa AND M.NumLancamento=K.Lancamento
        WHERE M.CodProduto IS NOT NULL OPTION (MAXDOP 1, RECOMPILE)''', parametros)
    return {int(produto) for produto, in cursor.fetchall()}


def produtos_de_cadastro(cursor, empresa, tabela, chaves):
    escopo = ESCOPOS[empresa]
    if not chaves:
        return set()
    if len(chaves) > 200:
        raise ValueError('Lote de alterações da Central excede o limite')
    filiais = ','.join(map(str, escopo.filiais))
    lista = ','.join(['%s'] * len(chaves))
    origem, campo, filtro = {
        'Grupos': ('dbo.Produtos P', 'P.Codigo', f'P.CodGrupo IN ({lista})'),
        'Marcas': ('dbo.Produtos P', 'P.Codigo', f'P.CodMarca IN ({lista})'),
        'Linhas': ('dbo.Produtos P', 'P.Codigo', f'P.CodLinha IN ({lista})'),
        'Moedas': ('dbo.ItemListaPreco I', 'I.CodProduto',
                   f'I.FlagPrincipal=1 AND I.Empresa IN ({filiais}) AND I.CodMoeda IN ({lista})'),
        'ParamControle': ('dbo.ItemListaPreco I', 'I.CodProduto',
                          f'I.FlagPrincipal=1 AND I.Empresa IN ({lista})'),
        'Operacoes': ('dbo.MovEstoque M', 'M.CodProduto',
                      f'M.Empresa IN ({filiais}) AND M.EmpresaEstoque IN ({filiais}) '
                      f'AND M.FlagMovEstoque=1 AND M.CodControle<>0 AND M.CodOperacao IN ({lista})'),
    }[tabela]
    cursor.execute(f'''SELECT DISTINCT TOP ({MAX_ALTERACOES+1}) {campo} FROM {origem}
        WHERE {campo} IS NOT NULL AND {filtro} OPTION (MAXDOP 1, RECOMPILE)''', tuple(chaves))
    encontrados = cursor.fetchall()
    if len(encontrados) > MAX_ALTERACOES:
        raise ValueError(f'Alteração ampla em {tabela} exige captura da Central')
    return {int(produto) for produto, in encontrados}


def catalogo_central(cursor, empresa, *, depois=None, limite=100):
    if type(limite) is not int or not 1 <= limite <= 500:
        raise ValueError('Tamanho do lote da Central inválido')
    if depois is not None and type(depois) is not int:
        raise ValueError('Código de retomada inválido')
    filtro = ' AND P.Codigo > %s' if depois is not None else ''
    params = (depois,) if depois is not None else ()
    return _consultar_catalogo(cursor, empresa, f'TOP ({limite})', filtro, params)


def catalogo_dos_produtos(cursor, empresa, produtos):
    if len(produtos) > 200 or any(type(codigo) is not int for codigo in produtos):
        raise ValueError('Produtos fora do escopo da Central')
    if not produtos:
        return []
    marcadores = ','.join(['%s'] * len(produtos))
    return _consultar_catalogo(cursor, empresa, '', f' AND P.Codigo IN ({marcadores})', tuple(produtos))


def _consultar_catalogo(cursor, empresa, top, filtro, params):
    escopo = ESCOPOS.get(empresa)
    if not escopo:
        raise ValueError('Empresa fora do escopo da Central')
    empresas = ','.join(map(str, escopo.filiais))
    cursor.execute(f"""
        WITH ProdutosCentral AS (
            SELECT {top} P.Codigo,P.Descricao,P.NumFabricante,P.NumOriginal,P.Aplicacao,
                P.CodFornecedor,P.CodGrupo,G.Nome grupo,P.CodMarca,MA.Nome marca,P.CodLinha,L.Nome linha
            FROM dbo.Produtos P
            LEFT JOIN dbo.Grupos G ON G.Codigo=P.CodGrupo
            LEFT JOIN dbo.Marcas MA ON MA.Codigo=P.CodMarca
            LEFT JOIN dbo.Linhas L ON L.Codigo=P.CodLinha
            WHERE P.CodGrupo BETWEEN 10000 AND 99999999
                AND P.CodMarca BETWEEN '' AND 'ZZZZZ' AND P.Codigo NOT IN (8888888,9999999)
                AND (G.Nome IS NULL OR (G.Nome COLLATE Latin1_General_CI_AI NOT LIKE '%%FORCA P%%'
                     AND G.Nome COLLATE Latin1_General_CI_AI NOT LIKE '%% FP')){filtro}
            {'ORDER BY P.Codigo' if top else ''}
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
