"""Registra a exclusão lógica de relatórios fora do banco do ERP."""
import os
import sqlite3
from contextlib import closing
from pathlib import Path


def caminho_exclusoes():
    return Path(os.environ.get("VISITAS_EXCLUSOES_DB", Path(__file__).parent / "dados-exclusoes" / "exclusoes.sqlite3"))


def inicializar():
    with closing(sqlite3.connect(caminho_exclusoes())) as db, db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS exclusoes (
                relatorio_id INTEGER PRIMARY KEY,
                visitador_id TEXT NOT NULL,
                excluido_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
        """)


def conectar():
    return sqlite3.connect(caminho_exclusoes().resolve().as_uri() + "?mode=rw", uri=True)


def registrar_exclusao(relatorio_id, visitador_id):
    with closing(conectar()) as db, db:
        db.execute("INSERT OR IGNORE INTO exclusoes (relatorio_id, visitador_id) VALUES (?, ?)",
                   (relatorio_id, visitador_id))


def filtrar_excluidos(cursor, conditions):
    with closing(conectar()) as db:
        ids = db.execute("SELECT relatorio_id FROM exclusoes").fetchall()
    if ids:
        cursor.execute("CREATE TABLE #VisitasExcluidas (relatorio_id BIGINT NOT NULL PRIMARY KEY)")
        cursor.executemany("INSERT INTO #VisitasExcluidas (relatorio_id) VALUES (%s)", ids)
        conditions.append("id NOT IN (SELECT relatorio_id FROM #VisitasExcluidas)")
