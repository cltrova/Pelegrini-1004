"""Transporte SQL dos movimentos usados no Estoque Retroativo."""
from estoque_rsys import ESCOPOS


MAX_CHAVES = 10_000
MAX_PRODUTOS = 400
COLUNAS = '''M.Empresa,M.NumLancamento,M.EmpresaEstoque,M.CodProdutoMov,M.CodProduto,
    M.DataMovimento,M.TipoMovimento,M.FlagMovEstoque,M.QuantMovimentada,M.CodPedido,M.CodControle,
    M.CodOperacao,M.ValorCustoFor,M.ValorCustoMed,M.ValorCustoUlt,M.ValorCustoUltReal,
    M.FatorRedCusto,M.QuantAtendida,M.ValorUnitario,M.ValorTotal'''
CAMPOS_PRODUTOS = 'Codigo,Descricao,NumFabricante,NumOriginal,CodMarca,UnidVenda,CodGrupo,TipoLote,FlagLoteUnitario'


def _relevancia(empresa):
    filiais = ','.join(str(filial) for filial in ESCOPOS[empresa].filiais)
    return f'''(M.Empresa IN ({filiais}) OR M.EmpresaEstoque IN ({filiais}))
      AND M.DataMovimento IS NOT NULL AND (
         (M.CodProdutoMov IS NOT NULL AND M.TipoMovimento IN (1,2) AND M.FlagMovEstoque IN (0,1))
         OR (M.CodProduto IS NOT NULL AND M.TipoMovimento=1)
      )'''


def limites_movimentos(cursor, empresa):
    """Lê os extremos da primeira coluna da chave, que é NumLancamento."""
    if empresa not in ESCOPOS:
        raise ValueError('Empresa fora do escopo de Estoque Retroativo')
    extremos = []
    for ordem in ('ASC', 'DESC'):
        cursor.execute(f'''SELECT TOP (1) NumLancamento FROM dbo.MovEstoque WITH (INDEX(PK_MovEstoque))
            ORDER BY NumLancamento {ordem} OPTION (MAXDOP 1)''')
        linha = cursor.fetchone()
        if linha is None:
            return None
        extremos.append(int(linha[0]))
    return extremos[0], extremos[1] + 1


def movimentos(cursor, empresa, inicio, fim):
    """Lê uma faixa de chaves por vez, sem calcular saldos ou custos na origem."""
    escopo = ESCOPOS.get(empresa)
    if (not escopo or type(inicio) is not int or type(fim) is not int
            or not -2_147_483_648 <= inicio < fim <= 2_147_483_648 or fim - inicio > MAX_CHAVES):
        raise ValueError('Faixa de movimentos fora do escopo de Estoque Retroativo')
    cursor.execute(f'''SELECT {COLUNAS} FROM dbo.MovEstoque M WITH (INDEX(PK_MovEstoque),FORCESEEK)
        WHERE M.NumLancamento>=%s AND M.NumLancamento<%s
          AND {_relevancia(empresa)}
        ORDER BY M.NumLancamento,M.Empresa OPTION (MAXDOP 1)''', (inicio, fim))
    return cursor.fetchall()


def alteracoes(cursor, empresa, anterior, atual):
    """Transmite as linhas alteradas e as chaves excluídas no mesmo snapshot."""
    if (empresa not in ESCOPOS or type(anterior) is not int or type(atual) is not int
            or not 0 <= anterior <= atual):
        raise ValueError('Janela de Change Tracking inválida para Estoque Retroativo')
    if anterior == atual:
        return
    cursor.execute(f'''SELECT T.NumLancamento,T.Empresa,{COLUNAS}
        FROM CHANGETABLE(CHANGES dbo.MovEstoque,%s) T
        LEFT LOOP JOIN dbo.MovEstoque M WITH (INDEX(PK_MovEstoque),FORCESEEK)
          ON M.NumLancamento=T.NumLancamento AND M.Empresa=T.Empresa AND {_relevancia(empresa)}
        WHERE T.SYS_CHANGE_VERSION<=%s OPTION (MAXDOP 1)''', (anterior, atual))
    while lote := cursor.fetchmany(500):
        yield lote


def cadastro(cursor, empresa, depois=None, limite=MAX_PRODUTOS):
    """Lê uma página do catálogo integral e seus saldos e listas de preço brutos."""
    if (empresa not in ESCOPOS or type(limite) is not int or not 1 <= limite <= MAX_PRODUTOS
            or (depois is not None and type(depois) is not int)):
        raise ValueError('Página de cadastro fora do escopo de Estoque Retroativo')
    filtro = 'AND Codigo>%s' if depois is not None else ''
    cursor.execute(f'''SELECT TOP ({limite}) {CAMPOS_PRODUTOS}
        FROM dbo.Produtos WHERE Codigo NOT IN (8888888,9999999) {filtro}
        ORDER BY Codigo OPTION(MAXDOP 1)''', (depois,) if depois is not None else ())
    return _saldos_e_listas(cursor, empresa, cursor.fetchall())


def cadastro_dos_produtos(cursor, empresa, codigos):
    """Relê os produtos afetados desde o início da réplica."""
    if (empresa not in ESCOPOS or len(codigos) > MAX_PRODUTOS
            or any(type(codigo) is not int for codigo in codigos)):
        raise ValueError('Chaves de produto fora do escopo de Estoque Retroativo')
    if not codigos:
        return [], [], []
    cursor.execute(f'''SELECT {CAMPOS_PRODUTOS}
        FROM dbo.Produtos WHERE Codigo IN %s AND Codigo NOT IN (8888888,9999999)
        ORDER BY Codigo OPTION(MAXDOP 1)''', (tuple(codigos),))
    return _saldos_e_listas(cursor, empresa, cursor.fetchall())


def produtos_alterados(cursor, empresa, anterior, atual):
    if (empresa not in ESCOPOS or type(anterior) is not int or type(atual) is not int
            or not 0 <= anterior <= atual):
        raise ValueError('Janela de alterações do catálogo retroativo inválida')
    if anterior == atual:
        return []
    cursor.execute('''DECLARE @anterior bigint=%(anterior)s, @atual bigint=%(atual)s;
        SELECT T.Codigo FROM CHANGETABLE(CHANGES dbo.Produtos,@anterior) T WHERE T.SYS_CHANGE_VERSION<=@atual
        UNION ALL
        SELECT T.CodProduto FROM CHANGETABLE(CHANGES dbo.EstoqueProduto,@anterior) T
            WHERE T.SYS_CHANGE_VERSION<=@atual AND T.Empresa IN %(filiais)s
        UNION ALL
        SELECT T.CodProduto FROM CHANGETABLE(CHANGES dbo.ItemListaPreco,@anterior) T
            WHERE T.SYS_CHANGE_VERSION<=@atual AND T.Empresa IN %(filiais)s
        OPTION(MAXDOP 1)''', dict(anterior=anterior, atual=atual, filiais=ESCOPOS[empresa].filiais))
    return sorted({int(codigo) for codigo, in cursor})


def _saldos_e_listas(cursor, empresa, produtos):
    if not produtos:
        return [], [], []
    params = dict(produtos=tuple(int(produto[0]) for produto in produtos), filiais=ESCOPOS[empresa].filiais)
    cursor.execute('''SELECT CodProduto,Empresa,QuantEstoque,QuantReservadaEnt,QuantReservada
        FROM dbo.EstoqueProduto WHERE CodProduto IN %(produtos)s AND Empresa IN %(filiais)s
        OPTION(MAXDOP 1)''', params)
    estoque = cursor.fetchall()
    cursor.execute('''SELECT CodProduto,Empresa,CodLista,CodMoeda,ValorCustoLiquido,MargemLucro1
        FROM dbo.ItemListaPreco WHERE CodProduto IN %(produtos)s AND Empresa IN %(filiais)s AND FlagPrincipal=1
        OPTION(MAXDOP 1)''', params)
    return produtos, estoque, cursor.fetchall()


def dimensoes(cursor, empresa):
    if empresa not in ESCOPOS:
        raise ValueError('Empresa fora do escopo de Estoque Retroativo')
    filiais = ESCOPOS[empresa].filiais
    cursor.execute('''SELECT Codigo,ID,Nome,EmpresaEstoque,EmpresaListaPreco FROM dbo.Empresas WHERE Codigo IN %(f)s;
        SELECT Codigo,Nome,PerAcrescimoCusto FROM dbo.Marcas;
        SELECT Codigo,TipoCalculoPreco,UltimaCotacao FROM dbo.Moedas;
        SELECT Codigo,FlagCustoMedio,TipoMovimento FROM dbo.Operacoes;
        SELECT Empresa,TipoPreco,QtdCasasVenda FROM dbo.ParamControle WHERE Empresa IN %(f)s;
        SELECT EmpresaCustoMedio,EmpresaPrincipal FROM dbo.EmpresasCustoMedio WHERE EmpresaCustoMedio IN %(f)s;''',
                   {'f': filiais})
    resultado = {}
    for tabela in ('empresas', 'marcas', 'moedas', 'operacoes', 'parametros', 'empresas_custo_medio'):
        if resultado and not cursor.nextset():
            raise ValueError('Leitura das referências de Estoque Retroativo incompleta')
        resultado[tabela] = cursor.fetchall()
    operacoes = resultado['operacoes']
    resultado['operacoes'] = [(codigo, custo_medio) for codigo, custo_medio, _tipo in operacoes]
    resultado['tipos_operacoes'] = [
        (int(codigo), int(tipo) if tipo is not None else None) for codigo, _custo_medio, tipo in operacoes
    ]
    if ({int(linha[0]) for linha in resultado['empresas']} != set(filiais)
            or any(codigo != estoque or codigo != lista for codigo, _, _, estoque, lista in resultado['empresas'])
            or any(principal not in filiais for _, principal in resultado['empresas_custo_medio'])):
        raise ValueError('O vínculo de estoque, preço ou custo das filiais mudou')
    return resultado
