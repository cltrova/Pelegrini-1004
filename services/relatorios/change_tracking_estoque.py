"""Confere e ativa o rastreamento das tabelas adicionais usadas em estoque e giro."""
from change_tracking_produtos import configurar


CHAVES = {
    'EstoqueProduto': ('CodProduto', 'Empresa'),
    'EstoqueDetalhado': ('CodProduto', 'EmpresaEstoque', 'CodTipo'),
    'ItemListaPreco': ('CodProduto', 'CodLista', 'Empresa'),
    'Linhas': ('Codigo',),
    'Moedas': ('Codigo',),
    'ParamControle': ('Empresa',),
}


def configurar_estoque(cursor, empresa, *, aplicar=False):
    return configurar(cursor, empresa, aplicar=aplicar, chaves=CHAVES)
