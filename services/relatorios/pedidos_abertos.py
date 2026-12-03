"""Regra e formato de Pedidos em Aberto, calculados na VPS."""
from pedidos_abertos_rsys import CAMPOS, referencias


def em_aberto(linha):
    pedido = dict(zip(CAMPOS, linha, strict=True))
    return (pedido['DataMovimento'] is not None and pedido['DataFaturamento'] is None
            and pedido['TipoPedido'] == 0 and 0 <= pedido['CodOperacao'] <= 62
            and pedido['StatusNota'] != 2
            and (pedido['StatusNota'] != -1 or pedido['ValorTotalPedido'] not in (None, 0)))


def cadastros(cursor, empresa, linhas):
    pedidos = [dict(zip(CAMPOS, linha, strict=True)) for linha in linhas]
    empresas = referencias(cursor, 'Empresas', (p['Empresa'] for p in pedidos)) if empresa == '1004' else {}
    entidades = referencias(cursor, 'Entidades', (p['CodEntidade'] for p in pedidos))
    cidades = referencias(cursor, 'Cidades', (dados[2] for dados in entidades.values()))
    vendedores = referencias(cursor, 'Vendedores',
                             (p[campo] for p in pedidos for campo in ('CodVendInterno', 'CodVendExterno')))
    return empresas, entidades, cidades, vendedores


def projetar(empresa, linha, dimensoes):
    p = dict(zip(CAMPOS, linha, strict=True))
    empresas, entidades, cidades, vendedores = dimensoes
    razao, fantasia, cod_cidade = entidades.get(p['CodEntidade'], (None, None, None))
    cidade, estado, regiao = cidades.get(cod_cidade, (None, None, None))
    interno, = vendedores.get(p['CodVendInterno'], (None,))
    externo, = vendedores.get(p['CodVendExterno'], (None,))
    filial = int(p['Empresa'])
    dados = {
        'CodEmpresa_bi': int(empresa), 'cod_empresa': p['Empresa'], 'cod_pedido': p['CodPedido'],
        'tipo_controle': p['TipoControle'], 'cod_controle': p['CodControle'],
        'data_pedido': p['DataMovimento'], 'data_faturamento': p['DataFaturamento'], 'status_pedido': 'Pendente',
        'status_nota': p['StatusNota'], 'cod_status_pedido': p['CodStatusPed'], 'cod_cliente': p['CodEntidade'],
        'cliente': razao, 'nome_fantasia': fantasia, 'cidade': cidade, 'estado': estado,
        'cod_regiao': regiao if regiao is not None else 0,
        'cod_vendedor_interno': p['CodVendInterno'], 'vendedor_interno': interno if interno is not None else '',
        'cod_vendedor_externo': p['CodVendExterno'], 'vendedor_externo': externo if externo is not None else '',
        'cod_vendedor_parceiro': p['CodVendParceiro'], 'cod_vendedor_parceiro_2': p['CodVendParceiro2'],
        'cod_operacao': p['CodOperacao'], 'tipo_pedido': p['TipoPedido'], 'cod_departamento': p['CodDepartamento'],
        'cod_usuario_inclusao': p['CodUsuarioInc'], 'valor_produtos': p['ValorProdutos'],
        'valor_desconto': p['ValorDesconto'], 'valor_frete': p['ValorFrete'],
        'valor_total_pedido': p['ValorTotalPedido'], 'valor_pedido_aberto': p['ValorTotalPedido'],
    }
    if empresa == '1004':
        nome, = empresas.get(p['Empresa'], (None,))
        dados.update(Filial='Casa da Transmissão', empresa_nome=nome, empresa=str(filial),
                     cod_vendedor=p['CodVendInterno'], vendedor=dados['vendedor_interno'])
    else:
        dados['base_origem'] = 'CH'
    return dados
