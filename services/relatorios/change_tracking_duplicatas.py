"""Confere e ativa o rastreamento de títulos e movimentos na origem."""
import argparse
from contextlib import closing
from pathlib import Path

from change_tracking_produtos import configurar
from duplicatas_rsys import CHAVES
from estoque_rsys import ESCOPOS


def configurar_duplicatas(cursor, empresa, *, aplicar=False, somente_titulos=False):
    chaves = {'Duplicatas': CHAVES['Duplicatas']} if somente_titulos else CHAVES
    return configurar(cursor, empresa, aplicar=aplicar, chaves=chaves)


if __name__ == '__main__':
    from sincronizar_produtos import conectar

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('empresa', choices=ESCOPOS)
    parser.add_argument('--sql', type=Path, required=True)
    parser.add_argument('--tunel', type=int, required=True)
    parser.add_argument('--aplicar', action='store_true')
    parser.add_argument('--somente-titulos', action='store_true')
    args = parser.parse_args()
    with closing(conectar(args.sql, args.empresa, timeout=9, porta_tunel=args.tunel)) as con:
        with closing(con.cursor()) as cur:
            print(configurar_duplicatas(cur, args.empresa, aplicar=args.aplicar, somente_titulos=args.somente_titulos), flush=True)
