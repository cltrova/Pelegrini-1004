$ErrorActionPreference = 'Stop'
$visitas = 'C:\ApiSql\Visitas'
$python = Join-Path $visitas '.venv\Scripts\python.exe'
$destino = Join-Path $PSScriptRoot 'exclusoes-pelegrini.sqlite3'
$exportar = @'
from contextlib import closing
from pathlib import Path
import sqlite3
import sys

visitas, destino = (Path(argumento).resolve() for argumento in sys.argv[1:])
origem = visitas / "dados-exclusoes" / "exclusoes.sqlite3"
parcial = destino.with_suffix(".parcial")
if not origem.is_file() and b"registrar_exclusao" in (visitas / "app.py").read_bytes():
    raise SystemExit("Arquivo de exclusoes ausente na instalacao de Visitas.")
if parcial.exists():
    raise SystemExit("Ja existe uma exportacao parcial. Preserve o arquivo para conferencia.")
with closing(sqlite3.connect(parcial)) as copia:
    if origem.is_file():
        with closing(sqlite3.connect(origem.as_uri() + "?mode=ro", uri=True)) as leitura:
            leitura.backup(copia)
    else:
        copia.execute("""CREATE TABLE exclusoes (
            relatorio_id INTEGER PRIMARY KEY,
            visitador_id TEXT NOT NULL,
            excluido_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
    if copia.execute("PRAGMA integrity_check").fetchone() != ("ok",):
        raise SystemExit("A copia de exclusoes nao passou na verificacao.")
    total = copia.execute("SELECT COUNT(*) FROM exclusoes").fetchone()[0]
parcial.replace(destino)
print("Exclusoes exportadas:", total)
'@

$exportar | & $python -B - $visitas $destino
if ($LASTEXITCODE -ne 0) { throw 'A exportacao de exclusoes falhou.' }
