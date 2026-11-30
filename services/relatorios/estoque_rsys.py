"""Leitura limitada das movimentações usadas pelo estoque do RSYS."""
from dataclasses import dataclass


@dataclass(frozen=True)
class EscopoEstoque:
    banco: str
    filiais: tuple[int, ...]
    saidas: tuple[int, ...]
    devolucoes: tuple[int, ...]


ESCOPOS = {
    '1004': EscopoEstoque('RSYS2003_CT', (1,), (62, 14, 61, 400), (78, 77)),
    '10041': EscopoEstoque('RSYS2003_PELEGRINI', (2, 3), (61, 62, 6, 394, 125, 3), (92, 77, 78)),
}
MAX_ALTERACOES = 10_000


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


def movimentos(cursor, empresa, filial, *, inicio, fim):
    """Lê um intervalo da chave, excluindo Força P na própria consulta de origem."""
    escopo = ESCOPOS.get(empresa)
    if (not escopo or filial not in escopo.filiais or type(inicio) is not int or type(fim) is not int
            or not -2_147_483_648 <= inicio < fim <= 2_147_483_648 or fim - inicio > 50_000):
        raise ValueError('Escopo ou pagina de movimentacoes invalidos')
    permitidas = ','.join(str(codigo) for codigo in escopo.filiais)
    saidas = ','.join(str(codigo) for codigo in escopo.saidas)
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


def alteracoes(cursor, empresa, anterior, atual):
    """Obtém as chaves alteradas no mesmo snapshot usado para reler os registros."""
    escopo = ESCOPOS.get(empresa)
    if not escopo or type(anterior) is not int or type(atual) is not int or not 0 <= anterior <= atual:
        raise ValueError('Versões de Change Tracking inválidas')
    filiais = ','.join(str(codigo) for codigo in escopo.filiais)
    respostas = {}
    for tabela, colunas, filtro in (
        ('MovEstoque', 'Empresa, NumLancamento', f' AND T.Empresa IN ({filiais})'),
        ('Produtos', 'Codigo', ''),
        ('Grupos', 'Codigo', ''),
    ):
        cursor.execute(f'''DECLARE @anterior bigint=%s, @atual bigint=%s;
            SELECT TOP ({MAX_ALTERACOES + 1}) {colunas}
            FROM CHANGETABLE(CHANGES dbo.[{tabela}], @anterior) T
            WHERE T.SYS_CHANGE_VERSION<=@atual{filtro} OPTION (MAXDOP 1)''', (anterior, atual))
        linhas = cursor.fetchall()
        if len(linhas) > MAX_ALTERACOES:
            raise ValueError(f'Volume de mudanças em {tabela} exige nova captura')
        respostas[tabela] = [tuple(int(valor) for valor in linha) for linha in linhas]
    return respostas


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


def _movimentos_relidos(cursor, escopo, join, condicao, params, indice):
    filiais = ','.join(str(codigo) for codigo in escopo.filiais)
    saidas = ','.join(str(codigo) for codigo in escopo.saidas)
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
