"""Reconcilia o livro replicado pelo Change Tracking, em uma transação local."""
import argparse
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
import sqlite3

from carregar_financeiro import acumular_saldos, estado_atual, garantir_saldos
from estoque_rsys import ESCOPOS
from financeiro_rsys import alteracoes, iniciar_snapshot
from sincronizar_produtos import conectar


def aplicar(destino, estado, versao, origem, exclusoes, atualizacoes, plano):
    if not estado or not estado[8] or estado[5] is None or versao < estado[5]:
        raise ValueError('Somente uma carga contábil completa e rastreada pode ser reconciliada')
    if origem < datetime.fromisoformat(estado[6]):
        raise ValueError('Relógio da origem contábil retrocedeu')
    destino.execute('BEGIN IMMEDIATE')
    try:
        if estado_atual(destino) != estado:
            raise ValueError('A réplica contábil avançou durante a leitura')
        predicado = 'WHERE lote=? AND numero=? AND sequencia=? AND tipo=? AND conta=? AND contraparte=?'
        afetadas = set(exclusoes) | {ln[:6] for ln in atualizacoes}
        anteriores = [ln for chave in afetadas if (ln := destino.execute('SELECT * FROM livro ' + predicado, chave).fetchone())]
        acumular_saldos(destino, anteriores, -1)
        destino.executemany('DELETE FROM livro ' + predicado, exclusoes)
        destino.executemany('''INSERT INTO livro VALUES (?,?,?,?,?,?,?,?,?)
            ON CONFLICT(lote,numero,sequencia,tipo,conta,contraparte) DO UPDATE SET
            data=excluded.data,gravacao=excluded.gravacao,centavos=excluded.centavos''', atualizacoes)
        acumular_saldos(destino, atualizacoes)
        if afetadas:
            destino.execute('DELETE FROM saldos WHERE total=0')
        if plano is not None:
            destino.execute('DELETE FROM plano')
            destino.executemany('INSERT INTO plano VALUES (?,?,?,?)', plano)
        destino.execute('UPDATE estado SET watermark=?,origem=?,reconciliado=1 WHERE id=1',
                        (versao, origem.isoformat()))
        destino.commit()
    except BaseException:
        destino.rollback()
        raise


def sincronizar(destino, empresa, conectar_fonte):
    garantir_saldos(destino)
    estado = estado_atual(destino)
    if not estado or not estado[8] or estado[5] is None or estado[1] != empresa:
        raise ValueError('A carga contábil ainda não está pronta para reconciliação')
    _, _, filial, periodo, identidade, anterior, *_ = estado
    with closing(conectar_fonte()) as con, closing(con.cursor()) as cur:
        raiz, atual, origem = iniciar_snapshot(cur, empresa, watermark=anterior)
        if raiz != identidade:
            raise ValueError('A identidade da origem contábil mudou')
        exclusoes, atualizacoes, plano = alteracoes(cur, empresa, filial, periodo, anterior, atual)
        cur.execute('ROLLBACK TRANSACTION')
    aplicar(destino, estado, atual, origem, exclusoes, atualizacoes, plano)
    return {'empresa': empresa, 'filial': filial, 'origem': origem.isoformat(), 'versao': atual,
            'idade_s': round((datetime.now(timezone.utc) - origem).total_seconds(), 3),
            'exclusoes': len(exclusoes), 'atualizacoes': len(atualizacoes), 'plano_atualizado': plano is not None}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('empresa', choices=ESCOPOS)
    parser.add_argument('arquivo', type=Path)
    parser.add_argument('--sql', required=True, type=Path)
    parser.add_argument('--tunel', required=True, type=int)
    args = parser.parse_args()
    with closing(sqlite3.connect(args.arquivo.resolve().as_uri() + '?mode=rw', uri=True)) as db:
        print(sincronizar(db, args.empresa, lambda: conectar(args.sql, args.empresa, timeout=9,
                                                             porta_tunel=args.tunel)), flush=True)
