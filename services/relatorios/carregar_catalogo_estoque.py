"""Prepara o catálogo e os saldos de estoque após a captura de movimentos."""
import argparse
from contextlib import closing
from pathlib import Path
from time import sleep

from captura_estoque import CapturaEstoque
from carregar_estoque import iniciar_leitura
from estoque_rsys import ESCOPOS, filiais_confirmadas, saldos, validar_view_custos
from sincronizar_produtos import conectar


def carregar(empresa, diretorio, credencial, porta_tunel, *, pausa=2.0, max_lotes=None):
    if not 0.5 <= pausa <= 60 or (max_lotes is not None and not 1 <= max_lotes <= 10_000):
        raise ValueError('A pausa entre lotes deve limitar a carga no SQL Server')
    with closing(CapturaEstoque(diretorio, empresa)) as base:
        anterior = base.estado()
        if not anterior or any(proximo < fim for _, proximo, fim in anterior['lotes']):
            raise ValueError('A captura de movimentos ainda não terminou')
        if not base.estado_catalogo():
            with closing(conectar(credencial, empresa, timeout=20, porta_tunel=porta_tunel)) as con, closing(con.cursor()) as cur:
                identidade, versao, origem = iniciar_leitura(cur, empresa, anterior)
                validar_view_custos(cur)
                filiais_confirmadas(cur, empresa)
                cur.execute('ROLLBACK TRANSACTION')
            base.iniciar_catalogo(identidade, versao, origem)
        concluidos = 0
        while True:
            catalogo, anterior = base.estado_catalogo(), base.estado()
            if catalogo['concluido']:
                print(f'CATALOGO {empresa} CONCLUIDO; aguardando reconciliacao.', flush=True)
                return
            with closing(conectar(credencial, empresa, timeout=30, porta_tunel=porta_tunel)) as con, closing(con.cursor()) as cur:
                iniciar_leitura(cur, empresa, anterior)
                validar_view_custos(cur)
                filiais_confirmadas(cur, empresa)
                linhas = saldos(cur, empresa, depois=catalogo['ultimo'])
                cur.execute('ROLLBACK TRANSACTION')
            base.gravar_saldos(catalogo, linhas)
            print(f'CATALOGO {empresa}: {len(linhas)} saldos na pagina.', flush=True)
            concluidos += 1
            if max_lotes is not None and concluidos >= max_lotes:
                return
            if linhas:
                sleep(pausa)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    escopo = parser.add_mutually_exclusive_group(required=True)
    escopo.add_argument('--empresa', choices=tuple(ESCOPOS))
    escopo.add_argument('--todas', action='store_true')
    parser.add_argument('--diretorio', type=Path, required=True)
    parser.add_argument('--credencial', type=Path, required=True)
    parser.add_argument('--porta-tunel', type=int)
    parser.add_argument('--pausa', type=float, default=2.0)
    parser.add_argument('--max-lotes', type=int)
    args = parser.parse_args()
    for empresa in ESCOPOS if args.todas else (args.empresa,):
        carregar(empresa, args.diretorio, args.credencial, args.porta_tunel,
                 pausa=args.pausa, max_lotes=args.max_lotes)


if __name__ == '__main__':
    main()
