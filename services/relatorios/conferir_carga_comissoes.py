"""Libera a próxima captura histórica quando Comissões estiver conciliada nas duas casas."""
from contextlib import closing
from pathlib import Path
import sqlite3
from sys import argv


def pronta(diretorio):
    for empresa, filiais in (('1004', (1,)), ('10041', (2, 3))):
        arquivo = diretorio / f'comissoes-{empresa}.sqlite'
        try:
            with closing(sqlite3.connect(arquivo.resolve().as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
                estado = db.execute('SELECT empresa,reconciliado FROM estado WHERE id=1').fetchone()
                progresso = db.execute('SELECT filial,proximo FROM progresso ORDER BY filial').fetchall()
                if estado != (empresa, 1) or progresso != [(f,None) for f in filiais]:
                    return False
        except sqlite3.Error:
            return False
    return True


if __name__ == '__main__':
    raise SystemExit(0 if pronta(Path(argv[1])) else 1)
