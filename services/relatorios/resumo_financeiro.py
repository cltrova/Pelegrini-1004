"""Cruza a carteira a receber e os pedidos pendentes usando as réplicas da VPS."""
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import sqlite3
from zoneinfo import ZoneInfo

from estoque_rsys import ESCOPOS
from historico import RelatorioVencido, VALIDADE, VersaoTrocada
from pedidos_abertos_rsys import CAMPOS


VALOR_PEDIDO = CAMPOS.index('ValorTotalPedido')
RECEBER = 2
BRASIL = ZoneInfo('America/Sao_Paulo')


def _centavos(valor):
    if valor is None:
        return None
    centavos = Decimal(str(valor)) * 100
    if centavos != centavos.to_integral_value():
        raise ValueError('Pedido com fração de centavo')
    return int(centavos)


def _fechamento(linha, empresa, filial, agora):
    if not linha or linha[:2] != (empresa, filial) or linha[4] != 1:
        raise RelatorioVencido('A carteira financeira ainda aguarda conciliação')
    origem = datetime.fromisoformat(linha[3])
    if not timedelta(0) <= agora - origem < VALIDADE:
        raise RelatorioVencido('A carteira financeira aguarda atualização')
    return origem, f'{linha[2]}@{linha[3]}'


def _intervalo(coluna, inicio, fim):
    return (f' AND {coluna}>=:inicio' if inicio is not None else '') + (
            f' AND {coluna}<:fim' if fim is not None else '')


def _titulos(filiais, inicio, fim):
    periodo = _intervalo('D.DataDocumento', inicio, fim)
    lista = ','.join(map(str, filiais))
    return f'''SELECT D.Empresa filial,D.CodDuplicata codigo,D.CodEntidade cliente,D.CodVendInterno vendedor,
        D.DataDocumento documento,IIF(D.DataVencimento>='1901-01-01',D.DataVencimento,NULL) vencimento,
        IIF(D.DataPagamento>='1901-01-01',D.DataPagamento,NULL) pagamento,
        D.ValorDuplicata original,D.ValorRecebido recebido,
        D.ValorDuplicata+D.ValorJuros-D.ValorDesconto-D.ValorRecebido saldo,
        COALESCE(IIF(D.CodPedido>0,D.CodPedido,NULL),N.pedido) pedido,N.operacao operacao
        FROM Duplicatas D LEFT JOIN notas_duplicatas N
          ON N.empresa=D.Empresa AND N.tipo=D.TipoControle AND N.controle=D.CodControle
        WHERE D.Empresa IN ({lista}) AND D.TipoDuplicata={RECEBER}{periodo}'''


def _pedidos(filiais, inicio, fim):
    periodo = _intervalo('P.data', inicio, fim)
    # O + remove a afinidade do lado direito, preservando a busca pelas chaves brutas do título.
    return ' UNION ALL '.join(f'''SELECT {f} filial,P.pedido codigo,P.data documento,P.cliente,P.interno vendedor,
        json_extract(E.dados,'$[0]') nome_cliente,
        centavos(json_extract(P.dados,'$[{VALOR_PEDIDO}]')) valor
        FROM p{f}.pedidos P LEFT JOIN p{f}.cadastros E ON E.tabela='Entidades' AND E.codigo=P.cliente
        WHERE P.pedido>0{periodo} AND NOT EXISTS (
            SELECT 1 FROM Duplicatas D WHERE D.Empresa={f} AND D.TipoDuplicata={RECEBER}
              AND D.CodPedido=+P.pedido AND D.CodPedido>0
        ) AND NOT EXISTS (
            SELECT 1 FROM notas_duplicatas N CROSS JOIN Duplicatas D ON D.Empresa=N.empresa
                AND D.TipoControle=+N.tipo AND D.CodControle=+N.controle
            WHERE N.empresa={f} AND N.pedido=P.pedido AND N.pedido>0 AND D.TipoDuplicata={RECEBER}
              AND COALESCE(D.CodPedido,0)<=0
        )''' for f in filiais)


def consultar(duplicatas, pedidos, empresa, filial=None, *, inicio=None, fim=None, visao='resumo',
              limite=100, inicio_pagina=0, versao=None, agora=None):
    if (empresa not in ESCOPOS or (filial is not None and (type(filial) is not int or filial not in ESCOPOS[empresa].filiais))
            or (inicio is not None and type(inicio) is not date) or (fim is not None and type(fim) is not date)
            or (inicio is not None and fim is not None and inicio > fim) or visao not in ('resumo','duplicatas','pedidos')
            or type(limite) is not int or not 1 <= limite <= 500
            or type(inicio_pagina) is not int or not 0 <= inicio_pagina <= 2_147_483_647):
        raise ValueError('Escopo, intervalo ou página financeira inválidos')
    filiais = (filial,) if filial is not None else ESCOPOS[empresa].filiais
    agora = agora or datetime.now(timezone.utc)
    ate = ((fim + timedelta(days=1)).isoformat() if fim < date.max else '9999-12-31T24:00:00') if fim else None
    params = dict(inicio=inicio.isoformat() if inicio else None, fim=ate, hoje=agora.astimezone(BRASIL).date().isoformat(),
                  limite=limite, inicio_pagina=inicio_pagina)
    titulos = _titulos(filiais, inicio, fim)
    pendentes = _pedidos(filiais, inicio, fim)
    arquivo = duplicatas / f'duplicatas-{empresa}.sqlite'
    try:
        with closing(sqlite3.connect(arquivo.resolve().as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
            db.row_factory = sqlite3.Row
            db.create_function('centavos', 1, _centavos, deterministic=True)
            for f in filiais:
                origem = pedidos / f'pedidos-{empresa}-{f}.sqlite'
                db.execute(f'ATTACH DATABASE ? AS p{f}', (origem.resolve().as_uri() + '?mode=ro',))
            db.execute('BEGIN')
            financeiro = db.execute('SELECT empresa,NULL,watermark,origem,reconciliada FROM replica WHERE id=1').fetchone()
            if db.execute('PRAGMA main.user_version').fetchone()[0] != 1:
                raise RelatorioVencido('Os vínculos de notas ainda não foram conciliados')
            origens = [_fechamento(tuple(financeiro) if financeiro else None, empresa, None, agora)]
            for f in filiais:
                estado = db.execute(f'SELECT empresa,filial,watermark,origem,reconciliada FROM p{f}.estado WHERE id=1').fetchone()
                origens.append(_fechamento(tuple(estado) if estado else None, empresa, f, agora))
            dados_em = min(d for d, _ in origens)
            versao_atual = '|'.join(v for _, v in origens)
            if versao is not None and versao != versao_atual:
                raise VersaoTrocada('A versão do Resumo Financeiro mudou')
            totais_titulos = dict(db.execute(f'''WITH T AS ({titulos}) SELECT COUNT(*) titulos,
                COUNT(*) FILTER (WHERE pagamento IS NULL) titulos_abertos,
                COUNT(*) FILTER (WHERE pagamento IS NULL AND vencimento<:hoje) titulos_vencidos,
                COUNT(DISTINCT cliente) FILTER (WHERE pagamento IS NULL AND vencimento<:hoje) clientes_inadimplentes,
                COALESCE(SUM(MAX(saldo,0)) FILTER (WHERE pagamento IS NULL),0) saldo_aberto_centavos,
                COALESCE(SUM(MAX(saldo,0)) FILTER (WHERE pagamento IS NULL AND vencimento<:hoje),0) saldo_vencido_centavos,
                COALESCE(SUM(MAX(recebido,0)),0) recebido_centavos FROM T''', params).fetchone())
            totais_pedidos = dict(db.execute(f'''WITH P AS ({pendentes}) SELECT COUNT(*) pedidos_abertos,
                COALESCE(SUM(MAX(valor,0)),0) pedidos_centavos FROM P''', params).fetchone())
            itens = []
            if visao != 'resumo':
                consulta = titulos if visao == 'duplicatas' else pendentes
                itens = [dict(r) for r in db.execute(f'''SELECT * FROM ({consulta})
                    ORDER BY documento DESC,filial,codigo LIMIT :limite OFFSET :inicio_pagina''', params)]
    except sqlite3.DatabaseError as erro:
        raise RelatorioVencido('Réplica financeira indisponível') from erro
    dados = dict(cod_empresa_bi=empresa, filiais=list(filiais), itens=itens, totais={**totais_titulos, **totais_pedidos})
    return dict(dados=dados, origem=dados_em, versao=versao_atual)
