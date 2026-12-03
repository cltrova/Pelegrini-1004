"""Grava um livro contábil privado e retomável na VPS."""
import argparse
from collections import defaultdict
from contextlib import closing
from itertools import count
import json
from pathlib import Path
import sqlite3
from time import perf_counter, sleep
from os import umask

from estoque_rsys import ESCOPOS
from financeiro_rsys import MAX_LINHAS_LOTE, contas, exercicios, iniciar_snapshot, lancamentos
from sincronizar_produtos import conectar


ESQUEMA = '''
CREATE TABLE IF NOT EXISTS estado (
    id INTEGER PRIMARY KEY CHECK (id=1), empresa TEXT NOT NULL, filial INTEGER NOT NULL,
    periodo TEXT NOT NULL, identidade TEXT NOT NULL, watermark INTEGER, origem TEXT NOT NULL,
    ultimo TEXT, carregado INTEGER NOT NULL DEFAULT 0, reconciliado INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS plano (
    tradutor INTEGER PRIMARY KEY, codigo TEXT, nivel INTEGER, descricao TEXT
);
CREATE TABLE IF NOT EXISTS livro (
    lote INTEGER NOT NULL, numero INTEGER NOT NULL, sequencia INTEGER NOT NULL, tipo TEXT NOT NULL,
    conta INTEGER NOT NULL, contraparte INTEGER NOT NULL, data TEXT, gravacao INTEGER, centavos INTEGER,
    PRIMARY KEY(lote,numero,sequencia,tipo,conta,contraparte)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS saldos (
    mes TEXT NOT NULL, conta INTEGER NOT NULL, tipo TEXT NOT NULL, gravacao INTEGER NOT NULL,
    total INTEGER NOT NULL, valores INTEGER NOT NULL, centavos INTEGER NOT NULL,
    PRIMARY KEY(mes,conta,tipo,gravacao)
) WITHOUT ROWID;
'''


def estado_atual(destino):
    return destino.execute('SELECT * FROM estado WHERE id=1').fetchone()


def acumular_saldos(destino, linhas, sinal=1):
    saldos = defaultdict(lambda: [0, 0, 0])
    for _, _, _, tipo, conta, _, data, gravacao, centavos in linhas:
        chave = (data[:7] if data else '', conta, tipo, -32768 if gravacao is None else gravacao)
        grupo = saldos[chave]
        grupo[0] += sinal
        if centavos is not None:
            grupo[1] += sinal
            grupo[2] += sinal * centavos
    destino.executemany('''INSERT INTO saldos VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(mes,conta,tipo,gravacao) DO UPDATE SET total=saldos.total+excluded.total,
        valores=saldos.valores+excluded.valores,centavos=saldos.centavos+excluded.centavos''',
                       [(*chave, *saldo) for chave, saldo in saldos.items()])


def gravar_lote(destino, estado, escopo, fonte, plano, linhas):
    destino.execute('BEGIN IMMEDIATE')
    try:
        if estado_atual(destino) != estado:
            raise ValueError('A captura avançou enquanto o lote era lido')
        if estado is None:
            identidade, watermark, origem = fonte
            destino.execute('INSERT INTO estado(id,empresa,filial,periodo,identidade,watermark,origem) VALUES(1,?,?,?,?,?,?)',
                            (*escopo, identidade, watermark, origem.isoformat()))
            destino.executemany('INSERT INTO plano VALUES (?,?,?,?)', plano)
        destino.executemany('INSERT INTO livro VALUES (?,?,?,?,?,?,?,?,?)', linhas)
        acumular_saldos(destino, linhas)
        if linhas:
            destino.execute('UPDATE estado SET ultimo=? WHERE id=1', (json.dumps(linhas[-1][:6]),))
        else:
            destino.execute('UPDATE estado SET carregado=1 WHERE id=1')
        destino.commit()
    except BaseException:
        destino.rollback()
        raise


def resumir_livro(destino):
    """Mantém débitos, créditos e tipos de gravação distintos para conferência."""
    return destino.execute('''SELECT NULLIF(S.mes,''),S.conta,P.codigo,S.tipo,NULLIF(S.gravacao,-32768),
        S.total,S.valores,CASE WHEN S.valores>0 THEN S.centavos END
        FROM saldos S LEFT JOIN plano P ON P.tradutor=S.conta ORDER BY S.mes,S.conta,S.tipo,S.gravacao''').fetchall()


def garantir_saldos(destino):
    destino.executescript(ESQUEMA)
    versao, = destino.execute('PRAGMA user_version').fetchone()
    if versao not in (0, 1):
        raise ValueError('Formato local do livro contábil desconhecido')
    if versao == 0:
        destino.execute('BEGIN IMMEDIATE')
        with destino:
            if destino.execute('PRAGMA user_version').fetchone()[0] == 0:
                destino.execute('DELETE FROM saldos')
                destino.execute('''INSERT INTO saldos
                    SELECT COALESCE(substr(data,1,7),''),conta,tipo,COALESCE(gravacao,-32768),
                        COUNT(*),COUNT(centavos),COALESCE(SUM(centavos),0)
                    FROM livro GROUP BY 1,2,3,4''')
                destino.execute('PRAGMA user_version=1')


def carregar(destino, empresa, filial, periodo, conectar_fonte, *, lote=2000, pausa=1.5, max_lotes=None, amostra=False):
    if not 1 <= lote <= MAX_LINHAS_LOTE or not 1 <= pausa <= 60 or (max_lotes is not None and max_lotes < 1):
        raise ValueError('Cadência da captura contábil inválida')
    if amostra and max_lotes != 1:
        raise ValueError('Amostra contábil limitada a um lote')
    escopo = empresa, filial, periodo
    garantir_saldos(destino)
    estado = estado_atual(destino)
    if estado and (estado[1:4] != escopo or estado[5] is None or amostra):
        raise ValueError('A captura existente tem outro escopo ou é apenas uma amostra')
    if estado and estado[8]:
        return
    with closing(conectar_fonte()) as con, closing(con.cursor()) as cur:
        for numero in count(1):
            if estado and estado[8]:
                return
            inicio = perf_counter()
            fonte = iniciar_snapshot(cur, empresa, watermark=estado[5] if estado else None, amostra=amostra)
            if estado and fonte[0] != estado[4]:
                raise ValueError('A identidade da origem contábil mudou')
            plano = []
            if not estado:
                if periodo not in exercicios(cur, empresa, filial):
                    raise ValueError('Exercício sem plano confirmado para a filial')
                plano = contas(cur, empresa, filial, periodo)
                if not plano:
                    raise ValueError('Plano contábil da filial vazio')
            depois = tuple(json.loads(estado[7])) if estado and estado[7] else None
            linhas = lancamentos(cur, empresa, filial, periodo, depois=depois, tamanho=lote)
            cur.execute('ROLLBACK TRANSACTION')
            gravar_lote(destino, estado, escopo, fonte, plano, linhas)
            print(empresa, filial, periodo, numero, len(linhas), round((perf_counter() - inicio) * 1000), flush=True)
            if not linhas or numero == max_lotes:
                return
            estado = estado_atual(destino)
            sleep(pausa)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('empresa', choices=ESCOPOS)
    parser.add_argument('filial', type=int)
    parser.add_argument('periodo')
    parser.add_argument('arquivo', type=Path)
    parser.add_argument('--sql', required=True, type=Path)
    parser.add_argument('--tunel', required=True, type=int)
    parser.add_argument('--lote', type=int, default=2000)
    parser.add_argument('--pausa', type=float, default=1.5)
    parser.add_argument('--max-lotes', type=int)
    parser.add_argument('--amostra', action='store_true')
    args = parser.parse_args()
    umask(0o077)
    args.arquivo.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(args.arquivo)) as db:
        carregar(db, args.empresa, args.filial, args.periodo,
                 lambda: conectar(args.sql, args.empresa, timeout=9, porta_tunel=args.tunel),
                 lote=args.lote, pausa=args.pausa, max_lotes=args.max_lotes, amostra=args.amostra)
