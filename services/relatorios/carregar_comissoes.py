"""Carrega o histórico de comissões por período e aplica as alterações da origem."""
import argparse
from contextlib import closing, contextmanager
from datetime import date, timedelta
from os import umask
from pathlib import Path
import sqlite3
from time import sleep

from pymssql import OperationalError

from carregar_estoque import iniciar_leitura
from change_tracking_produtos import configurar
from comissoes_apuracao import contribuir
from comissoes_replica import aplicar_fatos, estado_atual, gravar_cadastros, preparar
from comissoes_rsys import (
    CHAVES_METAS, DEPENDENCIAS, MAX_DIAS_LOTE, MAX_LINHAS, LoteComissoesGrande, alteracoes, devolucoes, filiais, limites,
    metas, mudou_cadastro, operacoes, proximo_dia, vendas, vendedores,
)
from estoque_rsys import ESCOPOS


PROJECAO = 'comissoes-vps-v1'


def _conectar_com_retentativa(conectar):
    for pausa in (2, 4, 8, 0):
        try:
            return conectar()
        except OperationalError as erro:
            codigo = erro.args[0] if erro.args else None
            if isinstance(codigo, tuple):
                codigo = codigo[0] if codigo else None
            if not pausa or codigo not in (20002, 20003, 20017, 20047):
                raise
            sleep(pausa)


@contextmanager
def _leitura(conectar, empresa, estado):
    with closing(conectar()) as conexao, closing(conexao.cursor()) as cursor:
        fonte = iniciar_leitura(cursor, empresa, estado, dependencias=DEPENDENCIAS, projecao=PROJECAO)
        yield cursor, fonte
        cursor.execute('ROLLBACK TRANSACTION')


def _proximo(base):
    return base.execute('''SELECT filial,proximo,ultimo FROM progresso
        WHERE proximo IS NOT NULL ORDER BY filial LIMIT 1''').fetchone()


def _ajustar_janela(dias, vendas, devolucoes):
    maior = max(vendas, devolucoes)
    if maior == 0:
        return min(MAX_DIAS_LOTE, max(1, 2 * dias))
    alvo = MAX_LINHAS * 4 // 5
    return max(1, min(MAX_DIAS_LOTE, 2 * dias, dias * alvo // maior))


def carregar(base, empresa, conectar, *, pausa=8, max_lotes=None):
    escopo = filiais(empresa)
    if not 1 <= pausa <= 60 or (max_lotes is not None and max_lotes < 1):
        raise ValueError('Cadência da carga de comissões inválida')
    preparar(base)
    estado = estado_atual(base)
    if not estado:
        with _leitura(conectar, empresa, None) as (cursor, (identidade, versao, origem)):
            intervalos = [(f, *limites(cursor, empresa, f)) for f in escopo]
        with base:
            base.execute('INSERT INTO estado VALUES (1,?,?,?,?,0)', (empresa, identidade, versao, origem.isoformat()))
            base.executemany('INSERT INTO progresso VALUES (?,?,?)',
                             ((f, a.isoformat() if a else None, b.isoformat() if b else None) for f, a, b in intervalos))
        estado = estado_atual(base)
    if estado['empresa'] != empresa:
        raise ValueError('A réplica de comissões pertence a outra casa')
    pagina, lotes = 31, 0
    while marcador := _proximo(base):
        filial, faixa, limite = marcador
        inicio, ultimo = date.fromisoformat(faixa), date.fromisoformat(limite)
        dias = min(pagina, (ultimo - inicio).days + 1, (date.max - inicio).days)
        fim = inicio + timedelta(days=dias) if dias else None
        seguinte = fim
        try:
            with _leitura(conectar, empresa, estado) as (cursor, _):
                faturados = vendas(cursor, empresa, filial, inicio, fim)
                devolvidos = devolucoes(cursor, empresa, filial, inicio, fim)
                if not faturados and not devolvidos and fim is not None and fim <= ultimo:
                    seguinte = proximo_dia(cursor, empresa, filial, fim)
        except LoteComissoesGrande:
            pagina = max(1, dias // 2)
            sleep(pausa)
            continue
        base.execute('BEGIN IMMEDIATE')
        with base:
            if _proximo(base) != marcador or estado_atual(base) != estado:
                raise ValueError('A réplica avançou enquanto o lote de comissões era lido')
            aplicar_fatos(base, (), contribuir(faturados, devolvidos))
            proximo = seguinte.isoformat() if seguinte is not None and seguinte <= ultimo else None
            base.execute('UPDATE progresso SET proximo=? WHERE filial=?', (proximo, filial))
        lotes += 1
        print(empresa, filial, inicio.isoformat(), fim.isoformat() if fim else None,
              'vendas', len(faturados), 'devoluções', len(devolvidos), flush=True)
        if max_lotes is not None and lotes >= max_lotes:
            return
        if dias and proximo:
            pagina = _ajustar_janela(dias, len(faturados), len(devolvidos))
        if _proximo(base):
            sleep(pausa)


def sincronizar(base, empresa, conectar):
    estado = estado_atual(base)
    if not estado or estado['empresa'] != empresa or _proximo(base):
        raise ValueError('A carga de comissões ainda não está completa')
    with _leitura(conectar, empresa, estado) as (cursor, (_, versao, origem)):
        anterior = estado['watermark']
        excluir, faturados, devolvidos = alteracoes(cursor, empresa, anterior, versao)
        cadastro = None
        if not estado['reconciliado'] or mudou_cadastro(cursor, anterior, versao):
            cadastro = (metas(cursor, empresa), vendedores(cursor), operacoes(cursor))
    if origem.isoformat() < estado['origem']:
        raise ValueError('Relógio da origem das comissões retrocedeu')
    base.execute('BEGIN IMMEDIATE')
    with base:
        if estado_atual(base) != estado:
            raise ValueError('Outra atualização de comissões já foi gravada')
        aplicar_fatos(base, excluir, contribuir(faturados, devolvidos))
        if cadastro:
            gravar_cadastros(base, *cadastro)
        base.execute('UPDATE estado SET watermark=?,origem=?,reconciliado=1 WHERE id=1',
                     (versao, origem.isoformat()))
    return {'exclusoes': len(excluir), 'vendas': len(faturados), 'devolucoes': len(devolvidos)}


def main():
    from sincronizar_produtos import conectar

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('empresa', choices=ESCOPOS)
    parser.add_argument('arquivo', type=Path)
    parser.add_argument('--sql', type=Path, required=True)
    parser.add_argument('--tunel', type=int, required=True)
    modos = parser.add_mutually_exclusive_group()
    modos.add_argument('--carga', action='store_true')
    modos.add_argument('--se-pronta', action='store_true')
    modos.add_argument('--ativar-metas', action='store_true')
    modos.add_argument('--conferir-metas', action='store_true')
    parser.add_argument('--max-lotes', type=int)
    args = parser.parse_args()
    if args.max_lotes is not None and not args.carga:
        parser.error('--max-lotes exige --carga')
    umask(0o077)

    def conectar_fonte():
        return _conectar_com_retentativa(lambda: conectar(args.sql, args.empresa, timeout=12, porta_tunel=args.tunel))

    if args.ativar_metas or args.conferir_metas:
        with closing(conectar_fonte()) as conexao, closing(conexao.cursor()) as cursor:
            print(configurar(cursor, args.empresa, aplicar=args.ativar_metas, chaves=CHAVES_METAS), flush=True)
        return
    if args.se_pronta and not args.arquivo.is_file():
        return
    modo = 'rwc' if args.carga else 'rw'
    with closing(sqlite3.connect(args.arquivo.resolve().as_uri() + f'?mode={modo}', uri=True)) as base:
        if args.carga:
            carregar(base, args.empresa, conectar_fonte, max_lotes=args.max_lotes)
        if args.se_pronta:
            if not base.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='estado'").fetchone():
                return
            estado = estado_atual(base)
            if not estado or not estado['reconciliado']:
                return
        if args.max_lotes is None:
            print(args.empresa, sincronizar(base, args.empresa, conectar_fonte), flush=True)


if __name__ == '__main__':
    main()
