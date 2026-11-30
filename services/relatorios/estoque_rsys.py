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
        M.QuantMovimentada, M.ValorTotal, M.ValorCustoMed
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
