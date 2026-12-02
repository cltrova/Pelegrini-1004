"""Lê os campos brutos para apuração de comissões na VPS."""
from datetime import date

from estoque_rsys import ESCOPOS


MAX_LINHAS = 5_000
CAMPOS_VENDAS = (
    'Empresa', 'CodPedido', 'DataFaturamento', 'CodVendInterno', 'CodOperacao',
    'ValorProdutos', 'ValorServicos', 'ValorDesconto', 'ValorDescontoServicos', 'ValorSubTrib',
    'ValorCustoMedTotal', 'ValorCustoSerTotal', 'ValorComissInterno', 'PrazoMedio',
)
CAMPOS_DEVOLUCOES = (
    'Empresa', 'TipoControle', 'CodControle', 'DataMovimento', 'CodVendInterno', 'CodOperacao',
    'ValorProdutos', 'ValorDesconto', 'ValorSubTrib',
)
INDICE_VENDAS = {'1004': 'IDX_N_Pedidos_006', '10041': 'IDX_N_Pedidos_003'}


class LoteComissoesGrande(ValueError):
    pass


def filiais(empresa, filial=None):
    if empresa not in ESCOPOS or (filial is not None and (
            type(filial) is not int or filial not in ESCOPOS[empresa].filiais)):
        raise ValueError('Filial fora do escopo de comissões')
    return (filial,) if filial is not None else ESCOPOS[empresa].filiais


def _ler(cursor, consulta, params=()):
    cursor.execute(consulta, params)
    linhas = cursor.fetchall()
    if len(linhas) > MAX_LINHAS:
        raise LoteComissoesGrande('Divida o intervalo de comissões em lotes menores')
    return linhas


def _movimentos(cursor, empresa, filial, inicio, fim, tabela, campos, campo_data, indice, filtro):
    if filial is None:
        raise ValueError('Informe a filial física do lote de comissões')
    filiais(empresa, filial)
    if type(inicio) is not date or type(fim) is not date or inicio >= fim or (fim - inicio).days > 31:
        raise ValueError('Informe um lote de até 31 dias para as comissões')
    linhas = _ler(cursor, f'''SELECT TOP ({MAX_LINHAS + 1}) {','.join(campos)}
        FROM dbo.{tabela} WITH (INDEX({indice}), FORCESEEK)
        WHERE Empresa=%s AND {campo_data}>=%s AND {campo_data}<%s AND {filtro}
        OPTION (MAXDOP 1, RECOMPILE)''', (filial, inicio, fim))
    if any(linha[0] != filial for linha in linhas):
        raise ValueError('Origem retornou movimentos de outra filial')
    return linhas


def vendas(cursor, empresa, filial, inicio, fim):
    return _movimentos(cursor, empresa, filial, inicio, fim, 'Pedidos', CAMPOS_VENDAS, 'DataFaturamento',
                       INDICE_VENDAS.get(empresa), 'TipoPedido IN (0,1) AND CodVendInterno>0')


def devolucoes(cursor, empresa, filial, inicio, fim):
    return _movimentos(cursor, empresa, filial, inicio, fim, 'NotasFiscais', CAMPOS_DEVOLUCOES, 'DataMovimento',
                       'NotasFiscais5', 'TipoControle=1 AND FlagCancelada=0')


def metas(cursor, empresa):
    escopo = ','.join(map(str, filiais(empresa)))
    cabecalhos = _ler(cursor, f'''SELECT TOP ({MAX_LINHAS + 1}) Empresa,Codigo,Descricao,DataInicial,DataFinal,DiasUteis
        FROM dbo.MetaVendedor WHERE Empresa IN ({escopo}) OPTION (MAXDOP 1)''')
    itens = _ler(cursor, f'''SELECT TOP ({MAX_LINHAS + 1}) Empresa,CodMeta,CodVendedor,Sequencia,ValorMeta,Margem
        FROM dbo.MetaVendedorItem WHERE Empresa IN ({escopo}) OPTION (MAXDOP 1)''')
    return cabecalhos, itens


def operacoes(cursor):
    return dict(_ler(cursor, f'SELECT TOP ({MAX_LINHAS + 1}) Codigo,TipoMovimento FROM dbo.Operacoes OPTION (MAXDOP 1)'))


def vendedores(cursor):
    return dict(_ler(cursor, f'SELECT TOP ({MAX_LINHAS + 1}) Codigo,Nome FROM dbo.Vendedores OPTION (MAXDOP 1)'))
