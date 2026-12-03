"""Leituras pequenas dos pedidos pendentes e dos cadastros usados no relatório."""
from estoque_rsys import ESCOPOS


CAMPOS = (
    'Empresa', 'CodPedido', 'TipoControle', 'CodControle', 'DataMovimento', 'DataFaturamento',
    'StatusNota', 'CodStatusPed', 'CodEntidade', 'CodVendInterno', 'CodVendExterno',
    'CodVendParceiro', 'CodVendParceiro2', 'CodOperacao', 'TipoPedido', 'CodDepartamento',
    'CodUsuarioInc', 'ValorProdutos', 'ValorDesconto', 'ValorFrete', 'ValorTotalPedido',
)
REFERENCIAS = {
    'Empresas': ('Codigo', 'Nome'),
    'Entidades': ('Codigo', 'RazaoSocial', 'NomeFantasia', 'CodCidade'),
    'Cidades': ('Codigo', 'Nome', 'CodEstado', 'Regiao'),
    'Vendedores': ('Codigo', 'Nome'),
}
LOTE_PENDENTES = 500
MAX_ALTERACOES = 10_000
MAX_PEDIDO = 999_999_999
INDICES_PENDENTES = {'1004': 'IDX_N_Pedidos_006', '10041': 'Pedidos2'}


def _validar_filial(empresa, filial):
    if empresa not in ESCOPOS or type(filial) is not int or filial not in ESCOPOS[empresa].filiais:
        raise ValueError('Filial fora do escopo dos pedidos em aberto')


def limites(cursor, empresa, filial):
    _validar_filial(empresa, filial)
    indice = INDICES_PENDENTES[empresa]
    limites = []
    for ordem in ('ASC', 'DESC'):
        cursor.execute(f'''SELECT TOP (1) CodPedido FROM dbo.Pedidos WITH (INDEX({indice}), FORCESEEK)
            WHERE Empresa=%s AND DataFaturamento IS NULL
            ORDER BY CodPedido {ordem} OPTION (MAXDOP 1)''', (filial,))
        linha = cursor.fetchone()
        limites.append(int(linha[0]) if linha else None)
    return tuple(limites)


def lote(cursor, empresa, filial, inicio, fim):
    _validar_filial(empresa, filial)
    if (type(inicio) is not int or type(fim) is not int
            or not -MAX_PEDIDO <= inicio < fim <= MAX_PEDIDO + 1):
        raise ValueError('Intervalo de chaves de pedidos inválido')
    indice = INDICES_PENDENTES[empresa]
    cursor.execute(f'''SELECT TOP ({LOTE_PENDENTES}) {','.join(CAMPOS)}
        FROM dbo.Pedidos WITH (INDEX({indice}), FORCESEEK)
        WHERE Empresa=%s AND CodPedido>=%s AND CodPedido<%s
          AND DataFaturamento IS NULL AND TipoPedido=0 AND DataMovimento IS NOT NULL
        ORDER BY CodPedido OPTION (MAXDOP 1, RECOMPILE)''', (filial, inicio, fim))
    linhas = cursor.fetchall()
    if (len(linhas) > LOTE_PENDENTES
            or any(origem != filial or not inicio <= pedido < fim for origem, pedido, *_ in linhas)
            or any(a[1] >= b[1] for a, b in zip(linhas, linhas[1:]))):
        raise ValueError('Pedido retornado fora do lote solicitado')
    return linhas


def alteracoes(cursor, empresa, filial, anterior, atual):
    _validar_filial(empresa, filial)
    if type(anterior) is not int or type(atual) is not int or not 0 <= anterior <= atual:
        raise ValueError('Versões de pedidos inválidas')
    campos = ','.join(f'P.{campo}' for campo in CAMPOS)
    cursor.execute(f'''DECLARE @anterior bigint=%s,@atual bigint=%s,@filial numeric(2,0)=%s;
        SELECT TOP ({MAX_ALTERACOES + 1}) T.CodPedido,{campos}
        FROM CHANGETABLE(CHANGES dbo.Pedidos,@anterior) T
        LEFT JOIN dbo.Pedidos P ON P.Empresa=T.Empresa AND P.CodPedido=T.CodPedido
          AND P.DataFaturamento IS NULL AND P.TipoPedido=0 AND P.DataMovimento IS NOT NULL
        WHERE T.Empresa=@filial AND T.SYS_CHANGE_VERSION<=@atual OPTION (MAXDOP 1)''',
                   (anterior, atual, filial))
    linhas = cursor.fetchall()
    if len(linhas) > MAX_ALTERACOES:
        raise ValueError('Volume de mudanças em pedidos exige nova captura')
    excluir, atualizar = [], []
    for pedido, *dados in linhas:
        if dados[0] is None:
            excluir.append(int(pedido))
        elif dados[0] == filial and dados[1] == pedido:
            atualizar.append(tuple(dados))
        else:
            raise ValueError('Alteração em pedido fora do escopo')
    return excluir, atualizar


def referencias(cursor, tabela, chaves):
    campos = REFERENCIAS[tabela]
    chaves = sorted(set(chaves) - {None})
    resultado = {}
    for indice in range(0, len(chaves), 128):
        lote = chaves[indice:indice + 128]
        parametros = ','.join('CONVERT(char(7),%s)' if tabela == 'Entidades' else '%s' for _ in lote)
        cursor.execute(f'''SELECT {','.join(campos)} FROM dbo.{tabela}
            WHERE Codigo IN ({parametros}) OPTION (MAXDOP 1)''', tuple(lote))
        for codigo, *valores in cursor.fetchall():
            resultado[codigo] = tuple(valores)
    return resultado


def referencias_alteradas(cursor, tabela, anterior, atual):
    if tabela not in REFERENCIAS or type(anterior) is not int or type(atual) is not int or not 0 <= anterior <= atual:
        raise ValueError('Cadastro ou versões de pedidos inválidos')
    cursor.execute(f'''DECLARE @anterior bigint=%s,@atual bigint=%s;
        SELECT TOP ({MAX_ALTERACOES + 1}) T.Codigo
        FROM CHANGETABLE(CHANGES dbo.{tabela},@anterior) T
        WHERE T.SYS_CHANGE_VERSION<=@atual OPTION (MAXDOP 1)''', (anterior, atual))
    linhas = cursor.fetchall()
    if len(linhas) > MAX_ALTERACOES:
        raise ValueError('Volume de mudanças nos cadastros exige nova captura')
    return {codigo for codigo, in linhas}
