"""Acumulados do saldo histórico calculados sobre os movimentos locais."""
from decimal import Decimal


def _movimenta(prefixo=''):
    return (f'{prefixo}tipo IN (1,2) AND {prefixo}afeta_estoque=1 '
            f'AND {prefixo}empresa_estoque IS NOT NULL AND {prefixo}produto_movimento IS NOT NULL '
            f'AND {prefixo}quantidade IS NOT NULL')


PEDIDO_ABERTO = f"{_movimenta()} AND pedido>0 AND controle=0 AND data>='1900-01-01'"


def _milesimos(prefixo=''):
    # O RSYS usa decimal(10,3). A conversão individual para milésimos cabe em um inteiro exato.
    return (f'(CASE {prefixo}tipo WHEN 2 THEN -1 ELSE 1 END * '
            f'CAST(ROUND(CAST({prefixo}quantidade AS REAL)*1000) AS INTEGER))')


def _gatilho(evento, linha, sinal):
    prefixo = linha + '.'
    filial, produto, mes = f'{linha}.empresa_estoque', f'{linha}.produto_movimento', f'substr({linha}.data,1,7)'
    chave = f'filial={filial} AND produto={produto}'
    delta = sinal + _milesimos(prefixo)
    return f'''CREATE TRIGGER saldo_movimento_{evento.lower()} AFTER {evento} ON movimentos
        WHEN {_movimenta(prefixo)}
        BEGIN
            INSERT OR IGNORE INTO saldo_mensal VALUES ({filial},{produto},{mes},COALESCE((
                SELECT acumulado FROM saldo_mensal WHERE {chave} AND mes<{mes}
                ORDER BY mes DESC LIMIT 1),0));
            UPDATE saldo_mensal SET acumulado=acumulado+({delta}) WHERE {chave} AND mes>={mes};
            INSERT INTO saldo_total VALUES ({filial},{produto},{delta})
                ON CONFLICT(filial,produto) DO UPDATE SET quantidade=quantidade+excluded.quantidade;
        END'''


def preparar_saldos(destino):
    """Instala a projeção e a manutenção incremental numa transação local."""
    with destino:
        destino.execute('BEGIN IMMEDIATE')
        if destino.execute('SELECT proximo=fim FROM captura WHERE id=1').fetchone() != (1,):
            raise ValueError('A captura dos movimentos precisa terminar antes de preparar os saldos')
        destino.execute(f'''CREATE INDEX IF NOT EXISTS movimento_pedido_aberto ON movimentos
            (empresa_estoque,data,produto_movimento,tipo,quantidade) WHERE {PEDIDO_ABERTO}''')
        if destino.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='saldo_mensal'").fetchone():
            return
        destino.execute('''CREATE TABLE saldo_mensal (
            filial INTEGER, produto INTEGER, mes TEXT, acumulado INTEGER NOT NULL,
            PRIMARY KEY(filial,produto,mes)) WITHOUT ROWID''')
        destino.execute('''CREATE TABLE saldo_total (
            filial INTEGER, produto INTEGER, quantidade INTEGER NOT NULL,
            PRIMARY KEY(filial,produto)) WITHOUT ROWID''')
        destino.execute(f'''CREATE INDEX movimento_saldo_mes ON movimentos (
            substr(data,1,7),empresa_estoque,produto_movimento,data,quantidade,tipo)
            WHERE {_movimenta()}''')
        destino.execute(f'''INSERT INTO saldo_mensal
            SELECT empresa_estoque,produto_movimento,substr(data,1,7) AS mes,
                SUM(SUM({_milesimos()})) OVER (PARTITION BY empresa_estoque,produto_movimento ORDER BY substr(data,1,7))
            FROM movimentos WHERE {_movimenta()} GROUP BY empresa_estoque,produto_movimento,substr(data,1,7)''')
        destino.execute('''INSERT INTO saldo_total
            SELECT a.filial,a.produto,a.acumulado FROM saldo_mensal a
            JOIN (SELECT filial,produto,MAX(mes) AS mes FROM saldo_mensal GROUP BY filial,produto) b
            USING (filial,produto,mes)''')
        destino.execute(_gatilho('INSERT', 'NEW', '+'))
        destino.execute(_gatilho('DELETE', 'OLD', '-'))


def saldo_posterior(destino, filial, data):
    """Retorna por produto a variação líquida estritamente posterior ao corte."""
    corte = data.isoformat(timespec='microseconds')
    mes = corte[:7]
    cursor = destino.execute(f'''WITH parcial AS (
        SELECT produto_movimento AS produto,SUM({_milesimos()}) AS quantidade
        FROM movimentos WHERE {_movimenta()} AND substr(data,1,7)=? AND empresa_estoque=? AND data<=?
        GROUP BY produto_movimento
    )
    SELECT t.produto,t.quantidade - COALESCE((SELECT a.acumulado FROM saldo_mensal a
        WHERE a.filial=t.filial AND a.produto=t.produto AND a.mes<?
        ORDER BY a.mes DESC LIMIT 1),0) - COALESCE(p.quantidade,0)
    FROM saldo_total t LEFT JOIN parcial p ON p.produto=t.produto WHERE t.filial=?''', (mes, filial, corte, mes, filial))
    return {produto: Decimal(valor).scaleb(-3) for produto, valor in cursor}
