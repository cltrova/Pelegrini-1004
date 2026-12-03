"""Carrega e atualiza os pedidos pendentes e seus cadastros na VPS."""
import argparse
from contextlib import closing, contextmanager
from datetime import date
from decimal import Decimal
import json
from pathlib import Path
import sqlite3
from time import sleep

from pymssql import OperationalError

from carregar_estoque import iniciar_leitura
from estoque_rsys import ESCOPOS
from pedidos_abertos import em_aberto
from pedidos_abertos_rsys import (
    CAMPOS, LOTE_PENDENTES, REFERENCIAS, alteracoes, limites, lote, referencias, referencias_alteradas,
)


PROJECAO = 'pedidos-abertos-rsys-v1'
DEPENDENCIAS = ('Pedidos', *REFERENCIAS)


def preparar(destino):
    destino.executescript('''
        CREATE TABLE IF NOT EXISTS estado (
            id INTEGER PRIMARY KEY CHECK (id=1), empresa TEXT NOT NULL, filial INTEGER NOT NULL,
            identidade TEXT NOT NULL, watermark INTEGER NOT NULL, origem TEXT NOT NULL,
            proximo INTEGER, ultimo INTEGER, reconciliada INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS pedidos (
            pedido INTEGER PRIMARY KEY, data TEXT NOT NULL, cliente TEXT NOT NULL,
            interno INTEGER, externo INTEGER, dados TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS pedidos_por_data ON pedidos(data,pedido);
        CREATE TABLE IF NOT EXISTS cadastros (
            tabela TEXT NOT NULL, codigo TEXT NOT NULL, dados TEXT,
            PRIMARY KEY(tabela,codigo)
        ) WITHOUT ROWID;
    ''')


def estado_atual(destino):
    estados = destino.execute('''SELECT empresa,filial,identidade,watermark,origem,proximo,ultimo,reconciliada
        FROM estado WHERE id=1''')
    linha = estados.fetchone()
    return dict(zip((col[0] for col in estados.description), linha)) if linha else None


def _codificar(valor):
    if isinstance(valor, Decimal):
        return int(valor) if valor.as_tuple().exponent == 0 else str(valor)
    if isinstance(valor, date):
        return valor.isoformat()
    raise TypeError(f'Tipo de origem não previsto: {type(valor).__name__}')


def _json(dados):
    return json.dumps(dados, ensure_ascii=False, separators=(',', ':'), default=_codificar)


def _gravar(destino, linhas):
    for linha in linhas:
        _, pedido, *_ = linha
        if not em_aberto(linha):
            destino.execute('DELETE FROM pedidos WHERE pedido=?', (int(pedido),))
            continue
        campos = dict(zip(CAMPOS, linha, strict=True))
        destino.execute('''INSERT INTO pedidos VALUES (?,?,?,?,?,?)
            ON CONFLICT(pedido) DO UPDATE SET data=excluded.data,cliente=excluded.cliente,
                interno=excluded.interno,externo=excluded.externo,dados=excluded.dados''',
            (int(pedido), campos['DataMovimento'].isoformat(), campos['CodEntidade'],
             campos['CodVendInterno'], campos['CodVendExterno'], _json(linha)))


@contextmanager
def _leitura(conectar_fonte, empresa, estado):
    try:
        conexao = conectar_fonte()
    except OperationalError as erro:
        codigo = erro.args[0] if erro.args else None
        if isinstance(codigo, tuple):
            codigo = codigo[0] if codigo else None
        if codigo not in (20002, 20003, 20017, 20047):
            raise
        sleep(2)
        conexao = conectar_fonte()
    with closing(conexao), closing(conexao.cursor()) as cursor:
        fonte = iniciar_leitura(cursor, empresa, estado, dependencias=DEPENDENCIAS, projecao=PROJECAO)
        yield cursor, fonte
        cursor.execute('ROLLBACK TRANSACTION')


def carregar(destino, empresa, filial, conectar_fonte, *, pausa=8, max_lotes=None):
    if (empresa not in ESCOPOS or type(filial) is not int or filial not in ESCOPOS[empresa].filiais
            or not 1 <= pausa <= 60 or (max_lotes is not None and max_lotes < 1)):
        raise ValueError('Escopo ou cadência de pedidos inválidos')
    preparar(destino)
    estado = estado_atual(destino)
    if estado is None:
        with _leitura(conectar_fonte, empresa, None) as (cursor, (identidade, versao, origem)):
            primeiro, ultimo = limites(cursor, empresa, filial)
        with destino:
            destino.execute('INSERT INTO estado VALUES (1,?,?,?,?,?,?,?,0)',
                            (empresa, filial, identidade, versao, origem.isoformat(), primeiro, ultimo))
        estado = estado_atual(destino)
    if (estado['empresa'], estado['filial']) != (empresa, filial):
        raise ValueError('O arquivo pertence a outra filial')
    lotes = 0
    while estado['proximo'] is not None:
        inicio = estado['proximo']
        ultimo = estado['ultimo']
        with _leitura(conectar_fonte, empresa, estado) as (cursor, _):
            linhas = lote(cursor, empresa, filial, inicio, ultimo + 1)
        proximo = int(linhas[-1][1]) + 1 if len(linhas) == LOTE_PENDENTES and linhas[-1][1] < ultimo else None
        destino.execute('BEGIN IMMEDIATE')
        with destino:
            if estado_atual(destino) != estado:
                raise ValueError('Outro processo já avançou a carga de pedidos')
            _gravar(destino, linhas)
            destino.execute('UPDATE estado SET proximo=? WHERE id=1', (proximo,))
        lotes += 1
        print(empresa, filial, 'lote', lotes, 'linhas brutas', len(linhas), flush=True)
        if max_lotes is not None and lotes >= max_lotes:
            return
        estado = estado_atual(destino)
        if estado['proximo'] is not None:
            sleep(pausa)


def _atualizar_cadastro(destino, cursor, tabela, chaves, anterior, atual, primeira):
    chaves = set(chaves) - {None}
    atuais = {codigo for codigo, in destino.execute('SELECT codigo FROM cadastros WHERE tabela=?', (tabela,))}
    descartadas = atuais - {str(codigo) for codigo in chaves}
    destino.executemany('DELETE FROM cadastros WHERE tabela=? AND codigo=?',
                       ((tabela, codigo) for codigo in descartadas))
    alteradas = referencias_alteradas(cursor, tabela, anterior, atual) if not primeira and anterior < atual else set()
    ler = {codigo for codigo in chaves if str(codigo) not in atuais or codigo in alteradas}
    if ler:
        dados = referencias(cursor, tabela, ler)
        destino.executemany('INSERT OR REPLACE INTO cadastros VALUES (?,?,?)', (
            (tabela, str(codigo), _json(dados[codigo]) if codigo in dados else None) for codigo in ler
        ))


def sincronizar(destino, empresa, filial, conectar_fonte):
    destino.execute('BEGIN IMMEDIATE')
    with destino:
        estado = estado_atual(destino)
        if (not estado or estado['proximo'] is not None or
                (estado['empresa'], estado['filial']) != (empresa, filial)):
            raise ValueError('A carga de pedidos ainda não está completa para esta filial')
        anterior = estado['watermark']
        primeira = not estado['reconciliada']
        with _leitura(conectar_fonte, empresa, estado) as (cursor, (_, atual, origem)):
            if origem.isoformat() < estado['origem']:
                raise ValueError('Relógio da captura de pedidos retrocedeu')
            excluir, atualizar = alteracoes(cursor, empresa, filial, anterior, atual)
            destino.executemany('DELETE FROM pedidos WHERE pedido=?', ((pedido,) for pedido in excluir))
            _gravar(destino, atualizar)
            entidades = (codigo for codigo, in destino.execute('SELECT DISTINCT cliente FROM pedidos'))
            _atualizar_cadastro(destino, cursor, 'Entidades', entidades, anterior, atual, primeira)
            cidades = (codigo for codigo, in destino.execute('''SELECT DISTINCT json_extract(C.dados,'$[2]')
                FROM (SELECT DISTINCT cliente FROM pedidos) P
                JOIN cadastros C ON C.tabela='Entidades' AND C.codigo=P.cliente'''))
            _atualizar_cadastro(destino, cursor, 'Cidades', cidades, anterior, atual, primeira)
            vendedores = (codigo for codigo, in destino.execute('SELECT interno FROM pedidos UNION SELECT externo FROM pedidos'))
            _atualizar_cadastro(destino, cursor, 'Vendedores', vendedores, anterior, atual, primeira)
            if empresa == '1004':
                _atualizar_cadastro(destino, cursor, 'Empresas', (filial,), anterior, atual, primeira)
            destino.execute('UPDATE estado SET watermark=?,origem=?,reconciliada=1 WHERE id=1',
                            (atual, origem.isoformat()))
    return len(excluir), len(atualizar)


def configurar_diario(destino):
    modo, = destino.execute("PRAGMA journal_mode=WAL").fetchone()
    if modo != "wal":
        raise RuntimeError("Não foi possível ativar WAL para a réplica de pedidos")


def main():
    from os import umask
    from sincronizar_produtos import conectar

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('empresa', choices=ESCOPOS)
    parser.add_argument('filial', type=int)
    parser.add_argument('arquivo', type=Path)
    parser.add_argument('--sql', type=Path, required=True)
    parser.add_argument('--tunel', type=int, required=True)
    modo_execucao = parser.add_mutually_exclusive_group()
    modo_execucao.add_argument('--carga', action='store_true')
    modo_execucao.add_argument('--se-pronta', action='store_true')
    parser.add_argument('--max-lotes', type=int)
    args = parser.parse_args()
    if args.max_lotes is not None and not args.carga:
        parser.error('--max-lotes exige --carga')
    umask(0o077)
    if args.se_pronta and not args.arquivo.is_file():
        return

    def conectar_fonte():
        return conectar(args.sql, args.empresa, timeout=12, porta_tunel=args.tunel)

    modo = 'rwc' if args.carga else 'rw'
    with closing(sqlite3.connect(args.arquivo.resolve().as_uri() + f'?mode={modo}', uri=True)) as destino:
        if args.carga:
            configurar_diario(destino)
            carregar(destino, args.empresa, args.filial, conectar_fonte, max_lotes=args.max_lotes)
            if args.max_lotes is not None or estado_atual(destino)['reconciliada']:
                return
        if args.se_pronta:
            if not destino.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='estado'").fetchone():
                return
            estado = estado_atual(destino)
            if not estado or not estado['reconciliada']:
                return
        if not args.carga:
            configurar_diario(destino)
        print(args.empresa, args.filial, sincronizar(destino, args.empresa, args.filial, conectar_fonte), flush=True)


if __name__ == '__main__':
    main()
