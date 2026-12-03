"""Importa as exclusões do Windows antes de transferir a rota pública."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3


def importar(origem: Path, destino: Path) -> tuple[int, int]:
    if origem.resolve() == destino.resolve():
        raise ValueError("Use arquivos distintos de origem e destino.")
    campos = "relatorio_id,visitador_id,excluido_em"
    with (closing(sqlite3.connect(origem.resolve().as_uri() + "?mode=ro", uri=True)) as copia,
          closing(sqlite3.connect(destino.resolve().as_uri() + "?mode=rw", uri=True)) as base):
        copia.execute("PRAGMA trusted_schema=OFF")
        if copia.execute("PRAGMA integrity_check").fetchone() != ("ok",):
            raise ValueError("A cópia do Windows não passou na verificação.")
        tipo = copia.execute("SELECT type FROM sqlite_schema WHERE name='exclusoes'").fetchone()
        if tipo != ("table",):
            raise ValueError("A cópia do Windows não contém a tabela de exclusões.")
        linhas = copia.execute(f"SELECT {campos} FROM exclusoes ORDER BY relatorio_id").fetchall()
        base.execute("BEGIN IMMEDIATE")
        with base:
            antes = base.total_changes
            for identificador, visitador, data in linhas:
                if type(identificador) is not int or identificador <= 0 or not visitador or not data:
                    raise ValueError("A cópia do Windows contém uma exclusão inválida.")
                existente = base.execute("SELECT visitador_id,excluido_em FROM exclusoes WHERE relatorio_id=?",
                                         (identificador,)).fetchone()
                if existente is not None:
                    if existente != (visitador, data):
                        raise ValueError("Uma exclusão já gravada difere da cópia do Windows.")
                    continue
                base.execute(f"INSERT INTO exclusoes ({campos}) VALUES (?,?,?)", (identificador, visitador, data))
            return len(linhas), base.total_changes - antes


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origem", type=Path)
    parser.add_argument("destino", type=Path)
    args = parser.parse_args()
    total, novos = importar(args.origem, args.destino)
    print(f"{total} exclusões conferidas, {novos} importadas.")
