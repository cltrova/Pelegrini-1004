"""Carrega e reconcilia os exercícios contábeis de cada filial, uma de cada vez."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3
from subprocess import check_output
from time import sleep
from urllib.parse import quote

from carregar_financeiro import carregar, estado_atual
from estoque_rsys import ESCOPOS
from financeiro_rsys import MAX_LINHAS_LOTE, exercicios
from sincronizar_financeiro import sincronizar
from sincronizar_produtos import conectar


CARGAS_EM_CURSO = ('pelegrini-central-estoque-carga.service', 'pelegrini-vendas-perdidas-carga.service')


def aguardar_outras_cargas():
    anteriores = set()
    while True:
        ativas = {unidade for unidade in CARGAS_EM_CURSO
                  if check_output(['/usr/bin/systemctl', 'show', '-p', 'ActiveState', '--value', unidade],
                                  text=True).strip() in ('activating', 'active', 'reloading')}
        if not ativas:
            return
        for unidade in sorted(ativas - anteriores):
            print(f'Financeiro aguardando {unidade}', flush=True)
        anteriores = ativas
        sleep(25)


def carregar_livros(diretorio, credencial, porta, *, pausa=8):
    for empresa, escopo in ESCOPOS.items():
        def abrir_banco():
            return conectar(credencial, empresa, timeout=10, porta_tunel=porta)

        with closing(abrir_banco()) as con, closing(con.cursor()) as cur:
            periodos = {filial: exercicios(cur, empresa, filial) for filial in escopo.filiais}
        for filial, disponiveis in periodos.items():
            if not disponiveis:
                print(f'Financeiro {empresa} filial {filial}: sem exercício contábil', flush=True)
            for periodo in sorted(disponiveis, reverse=True):
                arquivo = diretorio / f'livro-{empresa}-{filial}-{quote(periodo, safe="")}.sqlite'
                with closing(sqlite3.connect(arquivo)) as destino:
                    carregar(destino, empresa, filial, periodo, abrir_banco,
                             lote=MAX_LINHAS_LOTE, pausa=pausa)
                    print(sincronizar(destino, empresa, abrir_banco), flush=True)


def atualizar_livros(diretorio, empresa, abrir_banco):
    if empresa not in ESCOPOS:
        raise ValueError('Empresa fora do escopo financeiro')
    for arquivo in sorted(diretorio.glob(f'livro-{empresa}-*.sqlite')):
        with closing(sqlite3.connect(arquivo.resolve().as_uri() + '?mode=rw', uri=True, timeout=3)) as destino:
            estado = estado_atual(destino)
            if estado and (estado[1] != empresa or estado[2] not in ESCOPOS[empresa].filiais):
                raise ValueError('Livro fora da empresa selecionada')
            if estado and estado[8] and estado[9]:
                yield sincronizar(destino, empresa, abrir_banco)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--diretorio', type=Path, required=True)
    parser.add_argument('--sql', type=Path, required=True)
    parser.add_argument('--tunel', type=int, required=True)
    parser.add_argument('--atualizar', choices=ESCOPOS)
    args = parser.parse_args()
    if args.atualizar:
        def abrir_banco():
            return conectar(args.sql, args.atualizar, timeout=9, porta_tunel=args.tunel)

        for resultado in atualizar_livros(args.diretorio, args.atualizar, abrir_banco):
            print(resultado, flush=True)
    else:
        aguardar_outras_cargas()
        carregar_livros(args.diretorio, args.sql, args.tunel)
