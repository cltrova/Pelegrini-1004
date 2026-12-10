"""Entrega os registros conciliados de Vendas Perdidas da VPS."""
from collections import Counter
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
import sqlite3

from carregar_vendas_perdidas import VERSAO_COM_CHAVES
from historico import FILIAIS, linhas_json
from sincronizar_vendas_perdidas import NOMES


def normalizar(registro, empresa, ocorrencias):
    pedido = registro['Pedido.Codigo Pedido']
    produto = str(registro['Item.Codigo Produto']).strip()
    data = registro['Pedido.Data']
    motivo = registro['Pedido.Motivo']
    cliente = str(registro['Item.Codigo Entidade']).strip()
    interno, externo = registro['Pedido.Codigo Vend Interno'], registro['Pedido.Codigo Vend Externo']
    vendedor = int(interno or externo or 0)
    identidade = (pedido, produto, data, motivo, cliente, interno, externo)
    indice = ocorrencias[identidade]
    ocorrencias[identidade] += 1
    chave = f'{empresa}:perda:{pedido}:{produto}:{data[:10]}:{motivo}:{cliente}:{vendedor}:{indice}'
    manual = registro['Empresa'] == 0

    def numero(campo):
        valor = registro[campo]
        return float(valor) if valor is not None else None

    valor = numero('Item.ValorTotal')
    return {
        'cod_empresa_bi': int(empresa), 'cod_empresa': FILIAIS[empresa], 'CodCotacao': chave,
        'NumeroCotacao': str(pedido), 'CodPedido': pedido, 'DataCotacao': data,
        'DataMovimento': data, 'CodCliente': cliente, 'CodEnt': cliente,
        'NomeCliente': (registro.get('_cliente_nome') or '').strip(), 'CodVendedor': vendedor,
        'NomeVendedor': (registro.get('_vendedor_nome') or '').strip(),
        'ValorTotal': valor, 'Status': 'venda_perdida',
        'origem': 'lancamento_perda' if manual else 'item_nao_atendido', 'tipo_registro': 'venda_perdida',
        'margem': None, 'CodProduto': produto, 'Produto': registro['Item.Descricao Produto'],
        'Quantidade': numero('Item.Quantidade'),
        'QuantidadePedida': numero('Item.Quantidade Pedida'),
        'QuantidadeAtendida': numero('Item.Quantidade Atendida'),
        'ValorUnitario': numero('Item.ValorMedio'),
        'CodMotivo': motivo, 'MotivoErp': f'Motivo ERP {motivo}' if manual else 'Quantidade nao atendida',
        'DataMov': data, 'VlrTotalVendaPerdida': valor,
    }


def gravar_periodo(arquivo, empresa, inicio, fim, vendedor, cliente, destino, *, agora=None):
    criterios = ['data >= ?', 'data < ?']
    valores = [inicio.isoformat(), (fim + timedelta(days=1)).isoformat()]
    if vendedor is not None:
        criterios.append(NOMES['Vendedores'][2] + '=?')
        valores.append(vendedor)
    if cliente:
        criterios.append(NOMES['Entidades'][2] + '=?')
        valores.append(cliente)
    with closing(sqlite3.connect(arquivo.resolve().as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
        db.execute('BEGIN')
        if db.execute('PRAGMA user_version').fetchone() != (VERSAO_COM_CHAVES,):
            raise ValueError('Formato da réplica de Vendas Perdidas inválido')
        estado = db.execute('SELECT empresa,watermark,origem,carregado FROM estado').fetchone()
        if not estado or estado[0] != empresa or not estado[3]:
            raise ValueError('Vendas Perdidas ainda não tem uma carga completa')
        origem = datetime.fromisoformat(estado[2])
        if (db.execute('SELECT watermark FROM conciliacao').fetchone() != (estado[1],)
                or not 0 <= ((agora or datetime.now(timezone.utc)) - origem).total_seconds() < 60):
            raise ValueError('Vendas Perdidas aguarda atualização da origem')
        consulta = db.execute('''SELECT registro FROM perdas WHERE ''' + ' AND '.join(criterios) + '''
            ORDER BY json_extract(registro,'$.Quebra') COLLATE NOCASE,
              json_extract(registro,'$.SubQuebra'),json_extract(registro,'$._chave_origem'),lote,ordem''', valores)
        ocorrencias = Counter()
        destino.write(b'[')
        separador = b''
        while lote := consulta.fetchmany(128):
            dados = (linhas_json(normalizar(json.loads(row), empresa, ocorrencias)) for row, in lote)
            destino.write(separador + ','.join(dados).encode('utf-8'))
            separador = b','
        destino.write(b']')
        return origem
