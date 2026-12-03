"""Totalizadores históricos dos títulos na mesma transação da réplica."""
import json


def atualizar(destino, filiais, *, mudou):
    destino.execute('''CREATE TABLE IF NOT EXISTS titulos_preparados (
        filial INTEGER PRIMARY KEY, titulos INTEGER NOT NULL, saldo_aberto_centavos INTEGER NOT NULL,
        recebido_centavos INTEGER NOT NULL, anos TEXT NOT NULL)''')
    if not mudou and destino.execute('SELECT COUNT(*) FROM titulos_preparados').fetchone()[0] == len(filiais):
        return
    for filial in filiais:
        totais = destino.execute('''SELECT COUNT(*),
            COALESCE(SUM(MAX(ValorDuplicata+ValorJuros-ValorDesconto-ValorRecebido,0))
              FILTER (WHERE DataPagamento IS NULL OR DataPagamento<'1901-01-01'),0),
            COALESCE(SUM(MAX(ValorRecebido,0)),0)
            FROM Duplicatas WHERE Empresa=? AND TipoDuplicata=2''', (filial,)).fetchone()
        anos = [ano for ano, in destino.execute('''SELECT DISTINCT substr(DataVencimento,1,4) ano
            FROM Duplicatas WHERE Empresa=? AND TipoDuplicata=2
              AND DataVencimento>='1901-01-01' ORDER BY ano DESC''', (filial,))]
        destino.execute('INSERT OR REPLACE INTO titulos_preparados VALUES (?,?,?,?,?)', (filial, *totais, json.dumps(anos)))


def obter(db, filiais):
    if not db.execute("SELECT 1 FROM sqlite_schema WHERE name='titulos_preparados'").fetchone():
        return None
    marcadores = ','.join('?' for _ in filiais)
    linhas = db.execute(f'''SELECT filial,titulos,saldo_aberto_centavos,recebido_centavos,anos
        FROM titulos_preparados WHERE filial IN ({marcadores}) ORDER BY filial''', filiais).fetchall()
    if len(linhas) != len(filiais):
        return None
    chaves = ('titulos', 'saldo_aberto_centavos', 'recebido_centavos')
    totais = {chave: sum(linha[i] for linha in linhas) for i, chave in enumerate(chaves, 1)}
    anos = sorted({ano for linha in linhas for ano in json.loads(linha[4])}, reverse=True)
    return totais, anos, tuple(linha[0] for linha in linhas if linha[1])
