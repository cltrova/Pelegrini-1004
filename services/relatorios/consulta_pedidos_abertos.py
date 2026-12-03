"""Atende páginas e totais de pedidos usando apenas a réplica local."""
from collections import defaultdict
from contextlib import closing, contextmanager
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import json
import sqlite3

from carregar_pedidos_abertos import estado_atual
from estoque_rsys import ESCOPOS
from historico import RelatorioVencido, VALIDADE
from pedidos_abertos import projetar
from pedidos_abertos_rsys import CAMPOS


def _periodo(inicio, fim):
    if type(inicio) is not date or type(fim) is not date or inicio >= fim:
        raise ValueError('Período de pedidos em aberto inválido')


@contextmanager
def _replica(arquivo, empresa, filial, agora):
    try:
        with closing(sqlite3.connect(arquivo.resolve().as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
            db.execute('BEGIN')
            estado = estado_atual(db)
            if (not estado or (estado['empresa'], estado['filial']) != (empresa, filial)
                    or not estado['reconciliada']):
                raise RelatorioVencido('A réplica de pedidos ainda não está pronta para esta filial')
            origem = datetime.fromisoformat(estado['origem'])
            if not 0 <= (agora - origem).total_seconds() < VALIDADE.total_seconds():
                raise RelatorioVencido('A réplica de pedidos aguarda atualização')
            yield db, origem, estado['watermark']
    except sqlite3.DatabaseError as exc:
        raise RelatorioVencido('A réplica de pedidos não respondeu') from exc


def pagina(arquivo, empresa, filial, inicio, fim, *, numero=1, tamanho=500, agora=None):
    if empresa not in ESCOPOS or type(filial) is not int or filial not in ESCOPOS[empresa].filiais:
        raise ValueError('Filial inválida para pedidos em aberto')
    _periodo(inicio, fim)
    if (type(tamanho) is not int or not 1 <= tamanho <= 2000
            or type(numero) is not int or not 1 <= numero <= (2**63 - 1) // tamanho):
        raise ValueError('Página de pedidos em aberto inválida')
    with _replica(arquivo, empresa, filial, agora or datetime.now(timezone.utc)) as (db, origem, _):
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


def totais_por_vendedor(diretorio, empresa, filial, inicio, fim, *, operacao_de=0, operacao_ate=99999, agora=None):
    if empresa not in ESCOPOS or (filial is not None and (type(filial) is not int or filial not in ESCOPOS[empresa].filiais)):
        raise ValueError('Filial inválida para pedidos em aberto')
    if type(inicio) is not date or type(fim) is not date or inicio > fim:
        raise ValueError('Período de pedidos em aberto inválido')
    fim_exclusivo = (fim + timedelta(days=1)).isoformat() if fim < date.max else '9999-12-31T24:00:00'
    if any(type(v) is not int or not -1 <= v <= 99999 for v in (operacao_de, operacao_ate)):
        raise ValueError('Código de operação inválido')
    filiais = (filial,) if filial is not None else ESCOPOS[empresa].filiais
    agora = agora or datetime.now(timezone.utc)
    totais = defaultdict(int)
    origens, versoes = [], []
    valor, operacao = (CAMPOS.index(campo) for campo in ('ValorTotalPedido', 'CodOperacao'))
    selecionados = 0
    for f in filiais:
        arquivo = diretorio / f'pedidos-{empresa}-{f}.sqlite'
        with _replica(arquivo, empresa, f, agora) as (db, origem, versao):
            origens.append(origem)
            versoes.append(f'{f}:{versao}')
            linhas = db.execute(f'''SELECT interno,json_extract(dados,'$[{valor}]') FROM pedidos
                WHERE data>=? AND data<? AND interno IS NOT NULL
                  AND json_type(dados,'$[{valor}]')<>'null'
                  AND CAST(json_extract(dados,'$[{operacao}]') AS INTEGER) BETWEEN ? AND ?''',
                (inicio.isoformat(), fim_exclusivo, operacao_de, operacao_ate))
            for vendedor, valor_pedido in linhas:
                totais[str(vendedor)] += int(Decimal(valor_pedido) * 100)
                selecionados += 1
    dados = {'total_pedidos': selecionados, 'por_vendedor': {v: str(Decimal(f'{c}e-2')) for v, c in totais.items()}}
    return {'dados': dados, 'origem': min(origens), 'versao': ','.join(versoes)}
