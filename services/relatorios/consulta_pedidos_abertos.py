"""Atende páginas de pedidos usando apenas a réplica local."""
from contextlib import closing
from datetime import date, datetime, timezone
from decimal import Decimal
import json
import sqlite3

from carregar_pedidos_abertos import estado_atual
from estoque_rsys import ESCOPOS
from pedidos_abertos import projetar
from pedidos_abertos_rsys import CAMPOS


def pagina(arquivo, empresa, filial, inicio, fim, *, numero=1, tamanho=500, agora=None):
    if empresa not in ESCOPOS or type(filial) is not int or filial not in ESCOPOS[empresa].filiais:
        raise ValueError('Filial inválida para pedidos em aberto')
    if type(inicio) is not date or type(fim) is not date or inicio >= fim:
        raise ValueError('Período de pedidos em aberto inválido')
    if (type(tamanho) is not int or not 1 <= tamanho <= 2000
            or type(numero) is not int or not 1 <= numero <= (2**63 - 1) // tamanho):
        raise ValueError('Página de pedidos em aberto inválida')
    with closing(sqlite3.connect(arquivo.resolve().as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
        db.execute('BEGIN')
        estado = estado_atual(db)
        if (not estado or (estado['empresa'], estado['filial']) != (empresa, filial)
                or not estado['reconciliada']):
            raise ValueError('A réplica de pedidos ainda não está pronta para esta filial')
        origem = datetime.fromisoformat(estado['origem'])
        if not 0 <= ((agora or datetime.now(timezone.utc)) - origem).total_seconds() < 60:
            raise ValueError('A réplica de pedidos aguarda atualização')
        pedido_sql = db.execute('''SELECT P.dados,E.dados,C.dados,I.dados,V.dados,F.dados
            FROM pedidos P
            LEFT JOIN cadastros E ON E.tabela='Entidades' AND E.codigo=P.cliente
            LEFT JOIN cadastros C ON C.tabela='Cidades' AND C.codigo=CAST(json_extract(E.dados,'$[2]') AS TEXT)
            LEFT JOIN cadastros I ON I.tabela='Vendedores' AND I.codigo=CAST(P.interno AS TEXT)
            LEFT JOIN cadastros V ON V.tabela='Vendedores' AND V.codigo=CAST(P.externo AS TEXT)
            LEFT JOIN cadastros F ON F.tabela='Empresas' AND F.codigo=?
            WHERE P.data>=? AND P.data<? ORDER BY P.data,P.pedido LIMIT ? OFFSET ?''',
            (str(filial), inicio.isoformat(), fim.isoformat(), tamanho, (numero - 1) * tamanho))
        registros = []
        for bruto, entidade, cidade, interno, externo, empresa_nome in pedido_sql:
            linha = tuple(Decimal(v) if v is not None and campo.startswith('Valor') else v
                          for campo, v in zip(CAMPOS, json.loads(bruto), strict=True))
            p = dict(zip(CAMPOS, linha))
            clientes = {p['CodEntidade']: json.loads(entidade)} if entidade else {}
            lugares = {clientes[p['CodEntidade']][2]: json.loads(cidade)} if cidade else {}
            vendedores = {}
            if interno:
                vendedores[p['CodVendInterno']] = json.loads(interno)
            if externo:
                vendedores[p['CodVendExterno']] = json.loads(externo)
            empresas = {filial: json.loads(empresa_nome)} if empresa_nome else {}
            registros.append(projetar(empresa, linha, (empresas, clientes, lugares, vendedores)))
    return registros, origem
