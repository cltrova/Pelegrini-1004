"""Copia os movimentos brutos do Estoque Retroativo em lotes retomáveis."""
import argparse
from contextlib import closing
from datetime import datetime
from decimal import Decimal
from os import umask
from pathlib import Path
import sqlite3
from time import perf_counter, sleep

from pymssql import OperationalError

from carregar_estoque import iniciar_leitura
from estoque_retroativo_rsys import MAX_CHAVES, limites_movimentos, movimentos
from estoque_rsys import ESCOPOS
from sincronizar_produtos import conectar


PROJECAO = 'estoque-retroativo-movimentos-v1'
ESQUEMA = '''
CREATE TABLE IF NOT EXISTS captura (
    id INTEGER PRIMARY KEY CHECK(id=1), empresa TEXT NOT NULL, identidade TEXT NOT NULL,
    watermark INTEGER NOT NULL, origem TEXT NOT NULL, proximo INTEGER NOT NULL, fim INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS movimentos (
    empresa INTEGER NOT NULL, lancamento INTEGER NOT NULL, empresa_estoque INTEGER,
    produto_movimento INTEGER, produto_custo INTEGER, data TEXT NOT NULL, tipo INTEGER NOT NULL,
    afeta_estoque INTEGER, quantidade TEXT, pedido INTEGER, controle INTEGER, operacao INTEGER,
    custo_fornecedor TEXT, custo_medio TEXT, ultimo_custo TEXT, ultimo_custo_real TEXT,
    fator TEXT, atendida TEXT, unitario TEXT, valor_total TEXT,
    PRIMARY KEY(lancamento, empresa)
) WITHOUT ROWID;
'''
INTEIROS = {0, 1, 2, 3, 4, 6, 7, 9, 10, 11}
INSERIR = 'INSERT INTO movimentos VALUES (' + ','.join('?' for _ in range(20)) + ')'


def _serializar(linhas):
    for linha in linhas:
        yield tuple(int(v) if i in INTEIROS and v is not None else
                    v.isoformat(timespec='microseconds') if isinstance(v, datetime) else
                    str(v) if isinstance(v, Decimal) else v for i, v in enumerate(linha))


def _captura(destino):
    return destino.execute('SELECT empresa,identidade,watermark,origem,proximo,fim FROM captura WHERE id=1').fetchone()


def gravar_lote(destino, inicio, fim, linhas):
    with destino:
        atualizado = destino.execute('UPDATE captura SET proximo=? WHERE id=1 AND proximo=? AND fim>=?',
                                     (fim, inicio, fim)).rowcount
        if atualizado != 1:
            raise ValueError('O marcador da captura mudou durante a leitura')
        destino.executemany(INSERIR, _serializar(linhas))


def _ler_origem(abrir_origem, empresa, anterior, ler):
    for tentativa in range(3):
        try:
            with closing(abrir_origem()) as con, closing(con.cursor()) as cur:
                dados = iniciar_leitura(cur, empresa, anterior, dependencias=('MovEstoque',), projecao=PROJECAO)
                linhas = ler(cur)
                cur.execute('ROLLBACK TRANSACTION')
                return dados, linhas
        except OperationalError as erro:
            codigo = erro.args[0] if erro.args else None
            if codigo not in (20002, 20003, 20017, 20047) or tentativa == 2:
                raise
            print(f'Estoque Retroativo {empresa}: retomando leitura após falha de transporte {codigo}.', flush=True)
            sleep(4 * (tentativa + 1))


def carregar(destino, empresa, abrir_origem, *, lote=5000, pausa=8, max_lotes=None):
    if (empresa not in ESCOPOS or not 1 <= lote <= MAX_CHAVES or not 1 <= pausa <= 60
            or (max_lotes is not None and max_lotes < 1)):
        raise ValueError('Cadência ou empresa inválida para Estoque Retroativo')
    destino.executescript(ESQUEMA)
    estado = _captura(destino)
    if estado is None:
        dados, extremos = _ler_origem(abrir_origem, empresa, None, lambda cur: limites_movimentos(cur, empresa))
        identidade, versao, origem = dados
        inicio, fim = extremos or (0, 0)
        with destino:
            destino.execute('INSERT INTO captura VALUES (1,?,?,?,?,?,?)',
                            (empresa, identidade, versao, origem.isoformat(), inicio, fim))
        estado = _captura(destino)
    empresa_gravada, identidade, watermark, _, inicio, ultimo = estado
    if empresa != empresa_gravada or not identidade.endswith(':' + PROJECAO):
        raise ValueError('O arquivo pertence a outra captura de Estoque Retroativo')

    anterior = {'identidade': identidade, 'watermark': watermark}
    numero = 0
    while inicio < ultimo:
        instante = perf_counter()
        fim = min(inicio + lote, ultimo)
        _, linhas = _ler_origem(abrir_origem, empresa, anterior, lambda cur: movimentos(cur, empresa, inicio, fim))
        gravar_lote(destino, inicio, fim, linhas)
        print(empresa, inicio, fim, len(linhas), round(1000 * (perf_counter() - instante)), flush=True)
        inicio = fim
        numero += 1
        if numero == max_lotes:
            return
        if inicio < ultimo:
            sleep(pausa)
    print(f'Estoque Retroativo {empresa}: captura inicial concluída, aguardando reconciliação.', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--empresa', choices=ESCOPOS)
    parser.add_argument('--diretorio', type=Path, required=True)
    parser.add_argument('--sql', type=Path, required=True)
    parser.add_argument('--tunel', type=int, required=True)
    parser.add_argument('--lote', type=int, default=5000)
    parser.add_argument('--pausa', type=float, default=8)
    parser.add_argument('--max-lotes', type=int)
    args = parser.parse_args()
    umask(0o077)
    args.diretorio.mkdir(mode=0o700, parents=True, exist_ok=True)
    for empresa in (args.empresa,) if args.empresa else ESCOPOS:
        with closing(sqlite3.connect(args.diretorio / f'movimentos-{empresa}.sqlite')) as destino:
            carregar(destino, empresa, lambda: conectar(args.sql, empresa, timeout=9, porta_tunel=args.tunel),
                     lote=args.lote, pausa=args.pausa, max_lotes=args.max_lotes)
