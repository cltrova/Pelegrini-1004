"""Transporte SQL dos movimentos usados no Estoque Retroativo."""
from estoque_rsys import ESCOPOS


MAX_CHAVES = 10_000
COLUNAS = '''M.Empresa,M.NumLancamento,M.EmpresaEstoque,M.CodProdutoMov,M.CodProduto,
    M.DataMovimento,M.TipoMovimento,M.FlagMovEstoque,M.QuantMovimentada,M.CodPedido,M.CodControle,
    M.CodOperacao,M.ValorCustoFor,M.ValorCustoMed,M.ValorCustoUlt,M.ValorCustoUltReal,
    M.FatorRedCusto,M.QuantAtendida,M.ValorUnitario,M.ValorTotal'''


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
    filiais = ','.join(str(filial) for filial in escopo.filiais)
    cursor.execute(f'''SELECT {COLUNAS} FROM dbo.MovEstoque M WITH (INDEX(PK_MovEstoque),FORCESEEK)
        WHERE M.NumLancamento>=%s AND M.NumLancamento<%s
          AND (M.Empresa IN ({filiais}) OR M.EmpresaEstoque IN ({filiais}))
          AND M.DataMovimento IS NOT NULL AND (
             (M.CodProdutoMov IS NOT NULL AND M.TipoMovimento IN (1,2) AND M.FlagMovEstoque IN (0,1))
             OR (M.CodProduto IS NOT NULL AND M.TipoMovimento=1)
          )
        ORDER BY M.NumLancamento,M.Empresa OPTION (MAXDOP 1)''', (inicio, fim))
    return cursor.fetchall()
