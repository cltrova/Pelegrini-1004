"""Reconcilia os movimentos de Estoque Retroativo por Change Tracking."""
import argparse
from contextlib import closing
from datetime import datetime
from pathlib import Path
import sqlite3

from carregar_estoque import iniciar_leitura
from carregar_estoque_retroativo import INSERIR, PROJECAO, _captura, _serializar
from estoque_retroativo_rsys import alteracoes
from estoque_rsys import ESCOPOS
from sincronizar_produtos import conectar


def aplicar(destino, estado, lotes, versao, origem):
    """Grava o delta e torna o marcador visível somente ao concluir a leitura."""
    if (estado[4] != estado[5] or versao < estado[2]
            or origem < datetime.fromisoformat(estado[3])):
        raise ValueError('Marcador de sincronização do Estoque Retroativo inválido')
    total = disponiveis = 0
    with destino:
        destino.execute('BEGIN IMMEDIATE')
        if _captura(destino) != estado:
            raise ValueError('A captura de Estoque Retroativo avançou durante a leitura')
        for lote in lotes:
            destino.executemany('DELETE FROM movimentos WHERE lancamento=? AND empresa=?',
                                ((int(lancamento), int(empresa)) for lancamento, empresa, *_ in lote))
            presentes = [linha[2:] for linha in lote if linha[2] is not None]
            destino.executemany(INSERIR, _serializar(presentes))
            total += len(lote)
            disponiveis += len(presentes)
        destino.execute('''CREATE TABLE IF NOT EXISTS conciliacao (
            id INTEGER PRIMARY KEY CHECK(id=1), watermark INTEGER NOT NULL)''')
        destino.execute('INSERT OR REPLACE INTO conciliacao VALUES (1,?)', (versao,))
        destino.execute('UPDATE captura SET watermark=?,origem=? WHERE id=1', (versao, origem.isoformat()))
    return total, disponiveis


def sincronizar(arquivo, empresa, abrir_origem, *, se_carregado=False):
    if empresa not in ESCOPOS:
        raise ValueError('Empresa fora do escopo de Estoque Retroativo')
    if se_carregado and not arquivo.exists():
        return None
    with closing(sqlite3.connect(arquivo.resolve().as_uri() + '?mode=rw', uri=True, timeout=3)) as destino:
        estado = _captura(destino)
        if not estado or estado[4] != estado[5]:
            if se_carregado:
                return None
            raise ValueError('A captura inicial de Estoque Retroativo está incompleta')
        if estado[0] != empresa or not estado[1].endswith(':' + PROJECAO):
            raise ValueError('O arquivo pertence a outra captura de Estoque Retroativo')
        anterior = {'identidade': estado[1], 'watermark': estado[2]}
        with closing(abrir_origem()) as fonte, closing(fonte.cursor()) as cursor:
            _, versao, origem = iniciar_leitura(cursor, empresa, anterior,
                                               dependencias=('MovEstoque',), projecao=PROJECAO)

            def ler_lotes():
                yield from alteracoes(cursor, empresa, estado[2], versao)
                cursor.execute('ROLLBACK TRANSACTION')

            total, disponiveis = aplicar(destino, estado, ler_lotes(), versao, origem)
    return empresa, versao, total, disponiveis, origem.isoformat()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('empresa', choices=ESCOPOS)
    parser.add_argument('arquivo', type=Path)
    parser.add_argument('--sql', type=Path, required=True)
    parser.add_argument('--tunel', type=int, required=True)
    parser.add_argument('--se-carregado', action='store_true')
    args = parser.parse_args()
    resultado = sincronizar(args.arquivo, args.empresa,
                            lambda: conectar(args.sql, args.empresa, timeout=9, porta_tunel=args.tunel),
                            se_carregado=args.se_carregado)
    if resultado:
        print(resultado, flush=True)
