"""Reconcilia movimentos, saldos e listas do Estoque Retroativo no mesmo snapshot."""
import argparse
from collections.abc import Iterable
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
import sqlite3
from time import sleep

from pymssql import OperationalError

from carregar_estoque import iniciar_leitura, validar_ancora
from carregar_estoque_retroativo import (FONTES_CATALOGO, INSERIR, PROJECAO, PROJECAO_CATALOGO,
                                         _captura, _codigo_sql, _serializar, gravar_catalogo, gravar_dimensoes)
from estoque_retroativo_rsys import (MAX_PRODUTOS, alteracoes, cadastro_dos_produtos,
                                     dimensoes, produtos_alterados)
from estoque_rsys import ESCOPOS
from giro_compras import preparar_compras
from sincronizar_produtos import conectar


@dataclass(frozen=True)
class Catalogo:
    estado: tuple
    referencias: dict
    paginas: Iterable


def _estado_catalogo(destino):
    existe = destino.execute('''SELECT 1 FROM sqlite_master WHERE type='table' AND name='captura_catalogo' ''').fetchone()
    if existe:
        return destino.execute('SELECT * FROM captura_catalogo WHERE id=1').fetchone()
    return None


def _aplicar_catalogo(destino, catalogo, versao, origem):
    estado = catalogo.estado
    if (not estado[6] or versao < estado[3] or origem < datetime.fromisoformat(estado[4])
            or _estado_catalogo(destino) != estado):
        raise ValueError('O marcador do catálogo retroativo mudou ou é inválido')
    for codigos, dados in catalogo.paginas:
        for tabela in ('precos', 'saldos', 'produtos'):
            destino.executemany(f'DELETE FROM {tabela} WHERE produto=?', ((codigo,) for codigo in codigos))
        gravar_catalogo(destino, *dados)
    gravar_dimensoes(destino, catalogo.referencias)
    destino.execute('UPDATE captura_catalogo SET watermark=?,origem=? WHERE id=1', (versao, origem.isoformat()))


def aplicar(destino, estado, lotes, versao, origem, *, catalogo=None):
    """Grava o delta e torna o marcador visível somente ao concluir a leitura."""
    if (estado[4] != estado[5] or versao < estado[2]
            or origem < datetime.fromisoformat(estado[3])):
        raise ValueError('Marcador de sincronização do Estoque Retroativo inválido')
    total = disponiveis = 0
    with destino:
        destino.execute('BEGIN IMMEDIATE')
        if _captura(destino) != estado:
            raise ValueError('A captura de Estoque Retroativo avançou durante a leitura')
        if catalogo is not None:
            _aplicar_catalogo(destino, catalogo, versao, origem)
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


def _paginas_catalogo(cursor, empresa, codigos):
    for posicao in range(0, len(codigos), MAX_PRODUTOS):
        chaves = codigos[posicao:posicao + MAX_PRODUTOS]
        yield chaves, cadastro_dos_produtos(cursor, empresa, chaves)


def abrir_com_retentativa(abrir_origem):
    try:
        return abrir_origem()
    except OperationalError as erro:
        if _codigo_sql(erro) not in (20002, 20003, 20017, 20047):
            raise
        sleep(2)
        return abrir_origem()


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
        estado_catalogo = _estado_catalogo(destino)
        if estado_catalogo and estado_catalogo[6]:
            preparar_compras(destino)
        catalogo = None
        total_produtos = None
        with closing(abrir_com_retentativa(abrir_origem)) as fonte, closing(fonte.cursor()) as cursor:
            identidade, versao, origem = iniciar_leitura(cursor, empresa, anterior,
                                                        dependencias=('MovEstoque',), projecao=PROJECAO)
            if estado_catalogo and estado_catalogo[6]:
                if estado_catalogo[1] != empresa:
                    raise ValueError('O arquivo pertence a outro catálogo de Estoque Retroativo')
                identidade_catalogo = identidade.rsplit(':', 1)[0] + ':' + PROJECAO_CATALOGO
                ancora = {'identidade': estado_catalogo[2], 'watermark': estado_catalogo[3]}
                validar_ancora(cursor, identidade_catalogo, versao, ancora, FONTES_CATALOGO)
                referencias = dimensoes(cursor, empresa)
                codigos = produtos_alterados(cursor, empresa, estado_catalogo[3], versao)
                catalogo = Catalogo(estado_catalogo, referencias, _paginas_catalogo(cursor, empresa, codigos))
                total_produtos = len(codigos)

            def ler_lotes():
                yield from alteracoes(cursor, empresa, estado[2], versao)
                cursor.execute('ROLLBACK TRANSACTION')

            total, disponiveis = aplicar(destino, estado, ler_lotes(), versao, origem, catalogo=catalogo)
    return empresa, versao, total, disponiveis, origem.isoformat(), total_produtos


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
