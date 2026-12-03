"""Lê os insumos do Assistente de Estoque exclusivamente das réplicas locais."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
import sqlite3
from zoneinfo import ZoneInfo

from central_estoque import estado_catalogo
from estoque_painel import _inicio_mes, origem_reconciliada
from estoque_rsys import ESCOPOS
from giro_compras import estado_compras
from historico import RelatorioVencido, VALIDADE


CAMPOS_ESTOQUE = ('cod_empresa', 'cod_produto', 'empresa', 'produto', 'marca', 'grupo', 'cod_fornecedor',
                  'classe_abc', 'quantidade_estoque', 'valor_estoque', 'custo_medio', 'data_ultima_venda',
                  'data_ultima_compra', 'data_ultima_movimentacao')
CAMPOS_GIRO = ('cod_empresa', 'cod_produto', 'data_movimento', 'saida_venda', 'valor_venda',
               'entrada_compra', 'entrada_devolucao', 'entrada_transferencia')


def _catalogo(db, empresa):
    estoque = {}
    for filial, produto, fonte in db.execute('SELECT filial,produto,registro FROM itens ORDER BY filial,produto,ordinal'):
        registro = json.loads(fonte)
        marca = registro.get('marca') or ''
        if empresa == '10041' and 'AGRALE' in marca.upper():
            continue
        chave = filial, produto
        if chave in estoque:
            continue
        estoque[chave] = {
            'cod_empresa': filial,
            'cod_produto': produto,
            'empresa': registro['empresa'] or '',
            'produto': registro['produto'] or '',
            'marca': marca,
            'grupo': registro.get('grupo') or 'Sem grupo',
            'cod_fornecedor': str(registro.get('cod_fornecedor') or ''),
            'classe_abc': registro.get('classe_abc') or '',
            'quantidade_estoque': float(registro['quantidade_estoque']),
            'valor_estoque': float(registro['valor_estoque']),
            'custo_medio': float(registro['custo_medio']),
            'data_ultima_venda': registro.get('data_ultima_venda'),
            'data_ultima_compra': registro.get('data_ultima_compra'),
            'data_ultima_movimentacao': registro.get('data_ultima_movimentacao'),
        }
    return estoque


def _movimento(giro, filial, produto, dia):
    chave = filial, produto, dia
    if chave not in giro:
        giro[chave] = dict(cod_empresa=filial, cod_produto=produto, data_movimento=dia,
                           saida_venda=0, valor_venda=0, entrada_compra=0,
                           entrada_devolucao=0, entrada_transferencia=0)
    return giro[chave]


def _vendas(db, empresa, inicio, agora, estoque, giro):
    escopo = ESCOPOS[empresa]
    linhas = db.execute("""SELECT filial,produto,CAST(instante AS DATE) dia,
        SUM(CASE WHEN tipo=2 THEN ABS(COALESCE(quantidade,0)) ELSE 0 END) AS vendas,
        SUM(CASE WHEN tipo=2 THEN ABS(COALESCE(valor,0)) ELSE -ABS(COALESCE(valor,0)) END) AS valor_liquido,
        SUM(CASE WHEN tipo=1 THEN ABS(COALESCE(quantidade,0)) ELSE 0 END) AS devolucoes
        FROM movimentos WHERE instante>=? AND instante<=?
        AND ((tipo=2 AND operacao IN (SELECT unnest(?::INTEGER[])))
          OR (tipo=1 AND operacao IN (SELECT unnest(?::INTEGER[]))))
        GROUP BY filial,produto,dia""", [inicio, agora, list(escopo.saidas), list(escopo.devolucoes)]).fetchall()
    for filial, produto, dia, vendas, valor, devolucoes in linhas:
        if (filial, produto) in estoque:
            _movimento(giro, filial, produto, dia.isoformat()).update(
                saida_venda=float(vendas), valor_venda=float(valor), entrada_devolucao=float(devolucoes))


def _entradas(db, empresa, inicio, agora, instante, estoque, giro):
    versao, origem, operacoes = estado_compras(db, empresa, instante)
    codigos = [(codigo, tipo) for codigo, tipo in operacoes.items() if tipo in (0, 3)]
    db.execute('CREATE TEMP TABLE operacoes_assistente (operacao INTEGER PRIMARY KEY,tipo INTEGER NOT NULL)')
    db.executemany('INSERT INTO operacoes_assistente VALUES (?,?)', codigos)
    filiais = ESCOPOS[empresa].filiais
    marcas = ','.join('?' for _ in filiais)
    linhas = db.execute(f"""SELECT filial,produto,dia,O.tipo,SUM(M.quantidade)
        FROM giro_compras_diarias M JOIN operacoes_assistente O USING(operacao)
        WHERE M.dia>=? AND M.dia<=? AND M.empresa IN ({marcas})
        GROUP BY filial,produto,dia,O.tipo HAVING SUM(M.quantidade)<>0""",
        (inicio.date().isoformat(), agora.date().isoformat(), *filiais))
    for filial, produto, dia, tipo, quantidade in linhas:
        if (filial, produto) in estoque:
            campo = 'entrada_compra' if tipo == 0 else 'entrada_transferencia'
            _movimento(giro, filial, produto, dia)[campo] = quantidade / 1000
    return versao, origem


def consultar(base, central, retroativo, *, instante=None):
    empresa = base.empresa
    instante = instante or datetime.now(timezone.utc)
    agora = instante.astimezone(ZoneInfo('America/Sao_Paulo')).replace(tzinfo=None)
    inicio = min(_inicio_mes(agora, 3), agora.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=90))
    estoque_path = (central / f'central-{empresa}.sqlite').resolve().as_uri() + '?mode=ro'
    compras_path = (retroativo / f'movimentos-{empresa}.sqlite').resolve().as_uri() + '?mode=ro'
    try:
        with closing(sqlite3.connect(estoque_path, uri=True, timeout=2)) as catalogo:
            catalogo.execute('BEGIN')
            versao_catalogo, origem_catalogo = estado_catalogo(catalogo, empresa, instante)
            estoque = _catalogo(catalogo, empresa)
        giro = {}
        with closing(base._db.cursor()) as db:
            db.begin()
            origem_vendas, versao_vendas = origem_reconciliada(db, instante)
            _vendas(db, empresa, inicio, agora, estoque, giro)
        with closing(sqlite3.connect(compras_path, uri=True, timeout=2)) as compras:
            compras.execute('BEGIN')
            versao_entradas, origem_entradas = _entradas(compras, empresa, inicio, agora, instante, estoque, giro)
    except sqlite3.Error as erro:
        raise RelatorioVencido('As réplicas do Assistente de Estoque estão indisponíveis') from erro
    origem = min(origem_catalogo, origem_vendas, origem_entradas)
    if datetime.now(timezone.utc) - origem >= VALIDADE:
        raise RelatorioVencido('Os dados do Assistente de Estoque venceram durante a leitura')
    return {'dados': {'estoque': [tuple(linha[campo] for campo in CAMPOS_ESTOQUE) for linha in estoque.values()],
                      'giro': [tuple(linha[campo] for campo in CAMPOS_GIRO) for linha in giro.values()]},
            'origem': origem, 'versao': f'{versao_catalogo}:{versao_vendas}:{versao_entradas}'}
