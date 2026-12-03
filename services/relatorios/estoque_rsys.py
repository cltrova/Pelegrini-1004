"""Leitura limitada das movimentações usadas pelo estoque do RSYS."""
from dataclasses import dataclass
from hashlib import sha256


@dataclass(frozen=True)
class EscopoEstoque:
    banco: str
    filiais: tuple[int, ...]
    saidas: tuple[int, ...]
    devolucoes: tuple[int, ...]
    ultimas_vendas: tuple[int, ...]


ESCOPOS = {
    '1004': EscopoEstoque('RSYS2003_CT', (1,), (62, 14, 61, 400), (78, 77), (62, 14, 61, 400)),
    '10041': EscopoEstoque('RSYS2003_PELEGRINI', (2, 3), (61, 62, 6, 394, 125, 3), (92, 77, 78), (62, 14, 61, 400)),
}
MAX_ALTERACOES = 10_000
CUSTOS_VIEW_DIGEST = '0cc421d768c021cd9325c2ad274daadc92262e981a40d773429adbc0d74cf375'


def limites(cursor, empresa, filial):
    escopo = ESCOPOS.get(empresa)
    if not escopo or filial not in escopo.filiais:
        raise ValueError('Filial fora do escopo de estoque')
    encontrados = []
    for ordem in ('ASC', 'DESC'):
        cursor.execute(f'''SELECT TOP (1) NumLancamento FROM dbo.MovEstoque WITH (INDEX(PK_MovEstoque))
            WHERE Empresa=%s ORDER BY NumLancamento {ordem} OPTION (MAXDOP 1)''', (filial,))
        linha = cursor.fetchone()
        encontrados.append(int(linha[0]) if linha else None)
    return tuple(encontrados)


def validar_view_custos(cursor):
    cursor.execute("SELECT OBJECT_DEFINITION(OBJECT_ID('dbo.ViewCustosProduto'))")
    linha = cursor.fetchone()
    definicao = (linha[0] if linha else '') or ''
    digest = sha256(definicao.replace('\r\n', '\n').encode()).hexdigest()
    if digest != CUSTOS_VIEW_DIGEST:
        raise ValueError('A definição do custo de estoque mudou no RSYS')


def saldos(cursor, empresa, *, depois=None, limite=1000):
    """Lê cadastro e saldo por produto, com o mesmo custo usado na visão atual."""
    escopo = ESCOPOS.get(empresa)
    if (not escopo or type(limite) is not int or not 1 <= limite <= 1000
            or (depois is not None and type(depois) is not int)):
        raise ValueError('Escopo ou página de estoque inválidos')
    proxima = ' AND P.Codigo > %s' if depois is not None else ''
    params = (depois,) if depois is not None else ()
    return _consultar_saldos(cursor, escopo, f'TOP ({limite})', proxima, params)


def saldos_dos_produtos(cursor, empresa, produtos):
    escopo = ESCOPOS.get(empresa)
    if not escopo or len(produtos) > 100 or any(type(codigo) is not int for codigo in produtos):
        raise ValueError('Produtos fora do escopo de saldo')
    if not produtos:
        return []
    marcadores = ','.join(['%s'] * len(produtos))
    return _consultar_saldos(cursor, escopo, '', f' AND P.Codigo IN ({marcadores})', tuple(produtos))


def _consultar_saldos(cursor, escopo, top, filtro, params):
    filiais = ','.join(str(codigo) for codigo in escopo.filiais)
    cursor.execute(f'''WITH ProdutosPermitidos AS (
        SELECT {top} P.Codigo,P.Descricao,P.CodMarca,P.CodGrupo
        FROM dbo.Produtos P WHERE P.Codigo NOT IN (8888888,9999999){filtro}
          AND NOT EXISTS (SELECT 1 FROM dbo.Grupos G WHERE G.Codigo=P.CodGrupo
            AND (G.Nome COLLATE Latin1_General_CI_AI LIKE '%%FORCA P%%'
              OR G.Nome COLLATE Latin1_General_CI_AI LIKE '%% FP'))
        {"ORDER BY P.Codigo" if top else ""}
    )
    SELECT E.Codigo,P.Codigo,P.Descricao,P.CodMarca,P.CodGrupo,
           ISNULL(EP.QuantEstoque,0),ISNULL(EP.ValorCustoMed,0),
           CASE WHEN E.Codigo=E.EmpresaEstoque THEN LP.total ELSE 0 END,
           MA.Nome,G.Nome,E.Nome,
           CASE WHEN P.CodGrupo BETWEEN 10000 AND 99999999 AND P.CodMarca BETWEEN '' AND 'ZZZZZ'
             THEN 1 ELSE 0 END
    FROM ProdutosPermitidos P CROSS JOIN dbo.Empresas E
    LEFT JOIN dbo.EstoqueProduto EP ON EP.CodProduto=P.Codigo AND EP.Empresa=E.Codigo
    LEFT JOIN dbo.Marcas MA ON MA.Codigo=P.CodMarca
    LEFT JOIN dbo.Grupos G ON G.Codigo=P.CodGrupo
    OUTER APPLY (SELECT COUNT_BIG(*) total FROM dbo.ItemListaPreco I
      WHERE I.CodProduto=P.Codigo AND I.Empresa=E.EmpresaListaPreco AND I.FlagPrincipal=1) LP
    WHERE E.Codigo IN ({filiais}) ORDER BY P.Codigo,E.Codigo OPTION (MAXDOP 1, RECOMPILE)''', params)
    return cursor.fetchall()


def movimentos(cursor, empresa, filial, *, inicio, fim):
    """Lê um intervalo da chave, excluindo Força P na própria consulta de origem."""
    escopo = ESCOPOS.get(empresa)
    if (not escopo or filial not in escopo.filiais or type(inicio) is not int or type(fim) is not int
            or not -2_147_483_648 <= inicio < fim <= 2_147_483_648 or fim - inicio > 50_000):
        raise ValueError('Escopo ou pagina de movimentacoes invalidos')
    permitidas = ','.join(str(codigo) for codigo in escopo.filiais)
    saidas = ','.join(str(codigo) for codigo in sorted(set(escopo.saidas) | set(escopo.ultimas_vendas)))
    devolucoes = ','.join(str(codigo) for codigo in escopo.devolucoes)
    cursor.execute(f'''SELECT M.Empresa, M.NumLancamento, M.EmpresaEstoque,
        M.CodProduto, M.DataMovimento, M.CodOperacao, M.TipoMovimento,
        M.QuantMovimentada, M.ValorTotal, M.ValorCustoMed, P.CodGrupo
        FROM dbo.MovEstoque M WITH (INDEX(PK_MovEstoque))
        JOIN dbo.Produtos P ON P.Codigo=M.CodProduto
        WHERE M.Empresa=%s AND M.EmpresaEstoque IN ({permitidas})
          AND M.NumLancamento >= %s AND M.NumLancamento < %s
          AND M.FlagMovEstoque=1 AND ISNULL(M.CodControle,0)<>0
          AND M.CodProduto NOT IN (8888888,9999999) AND M.DataMovimento IS NOT NULL
          AND ((M.CodOperacao IN ({saidas}) AND M.TipoMovimento=2)
            OR (M.CodOperacao IN ({devolucoes}) AND M.TipoMovimento=1))
          AND NOT EXISTS (SELECT 1 FROM dbo.Grupos G WHERE G.Codigo=P.CodGrupo
            AND (G.Nome COLLATE Latin1_General_CI_AI LIKE '%%FORCA P%%'
              OR G.Nome COLLATE Latin1_General_CI_AI LIKE '%% FP'))
        OPTION (MAXDOP 1)''', (filial, inicio, fim))
    return cursor.fetchall()


def alteracoes(cursor, empresa, anterior, atual, *, central=False):
    """Obtém as chaves alteradas no mesmo snapshot usado para reler os registros."""
    escopo = ESCOPOS.get(empresa)
    if not escopo or type(anterior) is not int or type(atual) is not int or not 0 <= anterior <= atual:
        raise ValueError('Versões de Change Tracking inválidas')
    filiais = ','.join(str(codigo) for codigo in escopo.filiais)
    respostas = {}
    tabelas = (
        ('MovEstoque', 'Empresa, NumLancamento', f' AND T.Empresa IN ({filiais})'),
        ('Produtos', 'Codigo', ''),
        ('Grupos', 'Codigo', ''),
        ('EstoqueProduto', 'CodProduto, Empresa', f' AND T.Empresa IN ({filiais})'),
        ('ItemListaPreco', 'CodProduto, Empresa', f' AND T.Empresa IN ({filiais})'),
        ('Marcas', 'Codigo', ''),
        ('Empresas', 'Codigo', f' AND T.Codigo IN ({filiais})'),
    )
    if central:
        tabelas += (
            ('Linhas', 'Codigo', ''),
            ('Moedas', 'Codigo', ''),
            ('Operacoes', 'Codigo', ''),
            ('ParamControle', 'Empresa', f' AND T.Empresa IN ({filiais})'),
        )
    for tabela, colunas, filtro in tabelas:
        cursor.execute(f'''DECLARE @anterior bigint=%s, @atual bigint=%s;
            SELECT TOP ({MAX_ALTERACOES + 1}) {colunas}
            FROM CHANGETABLE(CHANGES dbo.[{tabela}], @anterior) T
            WHERE T.SYS_CHANGE_VERSION<=@atual{filtro} OPTION (MAXDOP 1)''', (anterior, atual))
        linhas = cursor.fetchall()
        if len(linhas) > MAX_ALTERACOES:
            raise ValueError(f'Volume de mudanças em {tabela} exige nova captura')
        respostas[tabela] = [tuple(str(valor).strip() if tabela in ('Marcas', 'Moedas') else int(valor)
                                   for valor in linha) for linha in linhas]
    return respostas


def filiais_confirmadas(cursor, empresa):
    escopo = ESCOPOS.get(empresa)
    if not escopo:
        raise ValueError('Empresa fora do escopo de estoque')
    marcadores = ','.join(['%s'] * len(escopo.filiais))
    cursor.execute(f'''SELECT Codigo,Nome,EmpresaEstoque,EmpresaListaPreco FROM dbo.Empresas
        WHERE Codigo IN ({marcadores})''', escopo.filiais)
    linhas = cursor.fetchall()
    if {int(linha[0]) for linha in linhas} != set(escopo.filiais) or any(
        int(codigo) != int(estoque) or int(codigo) != int(lista)
        for codigo, _nome, estoque, lista in linhas
    ):
        raise ValueError('O vínculo de estoque ou lista de preços das filiais mudou')
    return {int(codigo): nome for codigo, nome, _estoque, _lista in linhas}


def operacoes_venda(cursor, empresa):
    """Mantém a mesma junção com Operacoes usada na data da última venda."""
    escopo = ESCOPOS.get(empresa)
    if not escopo:
        raise ValueError('Empresa fora do escopo de estoque')
    marcadores = ','.join(['%s'] * len(escopo.ultimas_vendas))
    cursor.execute(f'SELECT Codigo FROM dbo.Operacoes WHERE Codigo IN ({marcadores})', escopo.ultimas_vendas)
    encontrados = {int(codigo) for codigo, in cursor.fetchall()}
    if not encontrados <= set(escopo.ultimas_vendas):
        raise ValueError('Operação fora do escopo de estoque')
    return encontrados


def nomes_marcas(cursor, empresa, marcas):
    if (empresa not in ESCOPOS or len(marcas) > 200 or
            any(not isinstance(codigo, str) or not codigo or len(codigo) > 100 for codigo in marcas)):
        raise ValueError('Marcas fora do escopo')
    if not marcas:
        return {}
    marcadores = ','.join(['%s'] * len(marcas))
    cursor.execute(f'SELECT Codigo,Nome FROM dbo.Marcas WHERE Codigo IN ({marcadores})', tuple(marcas))
    resultado = {codigo: None for codigo in marcas}
    for codigo, nome in cursor.fetchall():
        codigo = str(codigo).strip()
        if codigo not in resultado:
            raise ValueError('Marca inesperada na origem')
        resultado[codigo] = nome
    return resultado


def movimentos_alterados(cursor, empresa, chaves):
    """Relê somente as chaves autorizadas que continuam presentes na origem."""
    escopo = ESCOPOS.get(empresa)
    if not escopo or len(chaves) > 200 or any(
        len(chave) != 2 or chave[0] not in escopo.filiais or type(chave[1]) is not int for chave in chaves
    ):
        raise ValueError('Chaves de movimento fora do escopo')
    if not chaves:
        return []
    valores = ','.join(['(%s,%s)'] * len(chaves))
    params = tuple(valor for chave in chaves for valor in chave)
    return _movimentos_relidos(cursor, escopo,
        f'JOIN (VALUES {valores}) K(Empresa, Lancamento) ON K.Empresa=M.Empresa AND K.Lancamento=M.NumLancamento',
        '', params, 'PK_MovEstoque')


def movimentos_dos_produtos(cursor, empresa, produtos):
    escopo = ESCOPOS.get(empresa)
    if not escopo or len(produtos) > 100 or any(type(codigo) is not int for codigo in produtos):
        raise ValueError('Produtos fora do escopo')
    if not produtos:
        return []
    marcadores = ','.join(['%s'] * len(produtos))
    return _movimentos_relidos(cursor, escopo, '', f' AND M.CodProduto IN ({marcadores})',
                               tuple(produtos), 'MovEstoque1')


def movimentos_ultimas_adicionais(cursor, empresa):
    escopo = ESCOPOS.get(empresa)
    if not escopo:
        raise ValueError('Empresa fora do escopo de estoque')
    adicionais = sorted(set(escopo.ultimas_vendas) - set(escopo.saidas))
    if not adicionais:
        return []
    codigos = ','.join(str(codigo) for codigo in adicionais)
    return _movimentos_relidos(cursor, escopo, '', f' AND M.CodOperacao IN ({codigos}) AND M.TipoMovimento=2',
                               (), 'IDX_N_MovEstoque_004')


def _movimentos_relidos(cursor, escopo, join, condicao, params, indice):
    filiais = ','.join(str(codigo) for codigo in escopo.filiais)
    saidas = ','.join(str(codigo) for codigo in sorted(set(escopo.saidas) | set(escopo.ultimas_vendas)))
    devolucoes = ','.join(str(codigo) for codigo in escopo.devolucoes)
    cursor.execute(f'''SELECT TOP (50001) M.Empresa, M.NumLancamento, M.EmpresaEstoque,
        M.CodProduto, M.DataMovimento, M.CodOperacao, M.TipoMovimento,
        M.QuantMovimentada, M.ValorTotal, M.ValorCustoMed, P.CodGrupo
        FROM dbo.MovEstoque M WITH (INDEX({indice})) {join}
        JOIN dbo.Produtos P ON P.Codigo=M.CodProduto
        WHERE M.Empresa IN ({filiais}) AND M.EmpresaEstoque IN ({filiais}){condicao}
          AND M.FlagMovEstoque=1 AND ISNULL(M.CodControle,0)<>0
          AND M.CodProduto NOT IN (8888888,9999999) AND M.DataMovimento IS NOT NULL
          AND ((M.CodOperacao IN ({saidas}) AND M.TipoMovimento=2)
            OR (M.CodOperacao IN ({devolucoes}) AND M.TipoMovimento=1))
          AND NOT EXISTS (SELECT 1 FROM dbo.Grupos G WHERE G.Codigo=P.CodGrupo
            AND (G.Nome COLLATE Latin1_General_CI_AI LIKE '%%FORCA P%%'
              OR G.Nome COLLATE Latin1_General_CI_AI LIKE '%% FP'))
        OPTION (MAXDOP 1)''', params)
    linhas = cursor.fetchall()
    if len(linhas) > 50_000:
        raise ValueError('Volume de movimentos alterados exige nova captura')
    return linhas


def produtos_permitidos_dos_grupos(cursor, empresa, grupos):
    if empresa not in ESCOPOS or len(grupos) > 200 or any(type(codigo) is not int for codigo in grupos):
        raise ValueError('Grupos fora do escopo')
    if not grupos:
        return []
    marcadores = ','.join(['%s'] * len(grupos))
    cursor.execute(f'''SELECT TOP ({MAX_ALTERACOES + 1}) P.Codigo FROM dbo.Produtos P
        WHERE P.CodGrupo IN ({marcadores})
          AND NOT EXISTS (SELECT 1 FROM dbo.Grupos G WHERE G.Codigo=P.CodGrupo
            AND (G.Nome COLLATE Latin1_General_CI_AI LIKE '%%FORCA P%%'
              OR G.Nome COLLATE Latin1_General_CI_AI LIKE '%% FP'))
        OPTION (MAXDOP 1)''', tuple(grupos))
    linhas = cursor.fetchall()
    if len(linhas) > MAX_ALTERACOES:
        raise ValueError('Volume de produtos alterados exige nova captura')
    return [int(linha[0]) for linha in linhas]
