"""Confere em disco se o Estoque Retroativo terminou nas duas casas."""
from contextlib import closing
from pathlib import Path
import sqlite3
import sys


def pronta(diretorio):
    for empresa in ('1004', '10041'):
        arquivo = diretorio / f'movimentos-{empresa}.sqlite'
        try:
            with closing(sqlite3.connect(arquivo.resolve().as_uri() + '?mode=ro', uri=True, timeout=1)) as base:
                movimento = base.execute('SELECT 1 FROM captura WHERE id=1 AND empresa=? AND proximo=fim',
                                         (empresa,)).fetchone()
                catalogo = base.execute('SELECT 1 FROM captura_catalogo WHERE id=1 AND empresa=? AND concluido=1',
                                        (empresa,)).fetchone()
                totais, = base.execute("""SELECT COUNT(*) FROM sqlite_schema WHERE type='table'
                    AND name IN ('saldo_mensal','saldo_total','custos_medios')""").fetchone()
                if not movimento or not catalogo or totais != 3:
                    return False
        except sqlite3.Error:
            return False
    return True


if __name__ == '__main__':
    sys.exit(0 if pronta(Path(sys.argv[1])) else 1)
