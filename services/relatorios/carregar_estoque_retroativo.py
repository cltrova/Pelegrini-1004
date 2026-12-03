"""Copia os movimentos brutos do Estoque Retroativo em lotes retomáveis."""
import argparse
from contextlib import closing, nullcontext
from datetime import datetime
from decimal import Decimal
import json
from os import umask
from pathlib import Path
import sqlite3
from time import perf_counter, sleep

from pymssql import OperationalError

from carregar_estoque import iniciar_leitura
from estoque_retroativo_custos import atualizar_operacoes_custo, preparar_custos
from estoque_retroativo_rsys import MAX_CHAVES, cadastro, dimensoes, limites_movimentos, movimentos
from estoque_retroativo_saldos import preparar_saldos
from estoque_rsys import ESCOPOS
from giro_compras import preparar_compras
from sincronizar_produtos import conectar


PROJECAO = 'estoque-retroativo-movimentos-v1'
PROJECAO_CATALOGO = 'estoque-retroativo-catalogo-v1'
LOTE_PADRAO = 5000
LIMITE_REUSO_LEITURA_MS = 30_000
FONTES_CATALOGO = ('Produtos', 'EstoqueProduto', 'ItemListaPreco', 'Marcas', 'Moedas',
                   'Operacoes', 'ParamControle', 'Empresas')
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
ESQUEMA_CATALOGO = '''
CREATE TABLE IF NOT EXISTS captura_catalogo (
    id INTEGER PRIMARY KEY CHECK(id=1), empresa TEXT NOT NULL, identidade TEXT NOT NULL,
    watermark INTEGER NOT NULL, origem TEXT NOT NULL, ultimo INTEGER, concluido INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS produtos (
    produto INTEGER PRIMARY KEY, descricao TEXT, fabricante TEXT, original TEXT, marca TEXT,
    unidade TEXT, grupo INTEGER, tipo_lote INTEGER, lote_unitario INTEGER
);
CREATE TABLE IF NOT EXISTS saldos (
    produto INTEGER NOT NULL, filial INTEGER NOT NULL, atual TEXT, reserva_entrada TEXT, reserva_saida TEXT,
    PRIMARY KEY(produto, filial)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS precos (
    produto INTEGER NOT NULL, filial INTEGER NOT NULL, lista INTEGER NOT NULL,
    moeda TEXT, custo TEXT, margem TEXT, PRIMARY KEY(produto, filial, lista)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS dimensoes (
    tabela TEXT PRIMARY KEY, registros TEXT NOT NULL
) WITHOUT ROWID;
'''
INTEIROS = {0, 1, 2, 3, 4, 6, 7, 9, 10, 11}
INSERIR = 'INSERT INTO movimentos VALUES (' + ','.join('?' for _ in range(20)) + ')'


def _serializar(linhas, inteiros=INTEIROS):
    for linha in linhas:
        yield tuple(int(v) if i in inteiros and v is not None else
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


class SessaoLeitura:
    def __init__(self, conectar):
        self.conectar = conectar
        self.conexao = None

    def abrir(self):
        if self.conexao is None:
            self.conexao = self.conectar()
        return self.conexao

    def close(self):
        conexao, self.conexao = self.conexao, None
        if conexao is not None:
            conexao.close()


def _codigo_sql(erro):
    codigo = erro.args[0] if erro.args else None
    if isinstance(codigo, tuple):
        return codigo[0] if codigo else None
    return codigo


def _ler_origem(abrir_origem, empresa, anterior, ler, *, dependencias=('MovEstoque',), projecao=PROJECAO,
                sessao=None, repetir_timeout=True):
    for tentativa in range(3):
        try:
            conexao = nullcontext(sessao.abrir()) if sessao else closing(abrir_origem())
            with conexao as con, closing(con.cursor()) as cur:
                dados = iniciar_leitura(cur, empresa, anterior, dependencias=dependencias, projecao=projecao)
                linhas = ler(cur)
                cur.execute('ROLLBACK TRANSACTION')
                return dados, linhas
        except OperationalError as erro:
            if sessao:
                sessao.close()
            codigo = _codigo_sql(erro)
            if codigo not in (20002, 20003, 20017, 20047) or tentativa == 2 or (codigo == 20003 and not repetir_timeout):
                raise
            print(f'Estoque Retroativo {empresa}: retomando leitura após falha de transporte {codigo}.', flush=True)
            sleep(4 * (tentativa + 1))


def carregar(destino, empresa, abrir_origem, *, lote=LOTE_PADRAO, pausa=8, max_lotes=None):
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
    with closing(SessaoLeitura(abrir_origem)) as sessao:
        while inicio < ultimo:
            instante = perf_counter()
            fim = min(inicio + lote, ultimo)
            lote_maior = fim - inicio > LOTE_PADRAO
            try:
                _, linhas = _ler_origem(abrir_origem, empresa, anterior,
                                        lambda cur: movimentos(cur, empresa, inicio, fim), sessao=sessao,
                                        repetir_timeout=not lote_maior)
            except OperationalError as erro:
                if not lote_maior or _codigo_sql(erro) != 20003:
                    raise
                lote = LOTE_PADRAO
                print(f'Estoque Retroativo {empresa}: reduzindo o lote após tempo limite na chave {inicio}.', flush=True)
                sleep(pausa)
                continue
            leitura_ms = round(1000 * (perf_counter() - instante))
            gravar_lote(destino, inicio, fim, linhas)
            print(empresa, inicio, fim, len(linhas), round(1000 * (perf_counter() - instante)), flush=True)
            if leitura_ms >= LIMITE_REUSO_LEITURA_MS:
                sessao.close()
                print(f'Estoque Retroativo {empresa}: conexão renovada após leitura de {leitura_ms} ms.', flush=True)
            inicio = fim
            numero += 1
            if numero == max_lotes:
                return
            if inicio < ultimo:
                sleep(pausa)
    print(f'Estoque Retroativo {empresa}: captura inicial concluída, aguardando reconciliação.', flush=True)


def _gravar_pagina_catalogo(destino, ultimo, produtos, saldos, precos):
    proximo = int(produtos[-1][0]) if produtos else ultimo
    with destino:
        alteracoes = destino.execute('''UPDATE captura_catalogo SET ultimo=?,concluido=?
            WHERE id=1 AND ultimo IS ? AND concluido=0''', (proximo, int(not produtos), ultimo)).rowcount
        if alteracoes != 1:
            raise ValueError('O catálogo retroativo avançou durante a leitura')
        gravar_catalogo(destino, produtos, saldos, precos)
    return proximo


def gravar_catalogo(destino, produtos, saldos, precos):
    destino.executemany('INSERT INTO produtos VALUES (?,?,?,?,?,?,?,?,?)', _serializar(produtos, {0, 6, 7, 8}))
    destino.executemany('INSERT INTO saldos VALUES (?,?,?,?,?)', _serializar(saldos, {0, 1}))
    destino.executemany('INSERT INTO precos VALUES (?,?,?,?,?,?)', _serializar(precos, {0, 1, 2}))


def gravar_dimensoes(destino, referencias):
    destino.executemany('INSERT OR REPLACE INTO dimensoes VALUES(?,?)',
                        ((tabela, json.dumps(linhas, ensure_ascii=False, default=str))
                         for tabela, linhas in referencias.items()))
    if 'operacoes' in referencias:
        atualizar_operacoes_custo(destino, referencias['operacoes'])


def carregar_catalogo(destino, empresa, abrir_origem, *, pausa=8, max_lotes=None):
    if empresa not in ESCOPOS or not 1 <= pausa <= 60 or (max_lotes is not None and max_lotes < 1):
        raise ValueError('Cadência ou empresa inválida para o catálogo retroativo')
    destino.executescript(ESQUEMA_CATALOGO)
    estado = destino.execute('SELECT * FROM captura_catalogo WHERE id=1').fetchone()
    opcoes = dict(dependencias=FONTES_CATALOGO, projecao=PROJECAO_CATALOGO)
    if estado is None:
        dados, referencias = _ler_origem(abrir_origem, empresa, None, lambda cur: dimensoes(cur, empresa), **opcoes)
        identidade, versao, origem = dados
        with destino:
            destino.execute('INSERT INTO captura_catalogo (id,empresa,identidade,watermark,origem) VALUES(1,?,?,?,?)',
                            (empresa, identidade, versao, origem.isoformat()))
            gravar_dimensoes(destino, referencias)
        estado = destino.execute('SELECT * FROM captura_catalogo WHERE id=1').fetchone()
    _, empresa_gravada, identidade, versao, _, ultimo, concluido = estado
    if empresa != empresa_gravada or not identidade.endswith(':' + PROJECAO_CATALOGO):
        raise ValueError('O arquivo pertence a outro catálogo de Estoque Retroativo')
    if concluido:
        return
    anterior = {'identidade': identidade, 'watermark': versao}
    numero = 0
    with closing(SessaoLeitura(abrir_origem)) as sessao:
        while True:
            _, pagina = _ler_origem(abrir_origem, empresa, anterior,
                                    lambda cur: cadastro(cur, empresa, depois=ultimo), sessao=sessao, **opcoes)
            ultimo = _gravar_pagina_catalogo(destino, ultimo, *pagina)
            print(empresa, 'catálogo', len(pagina[0]), flush=True)
            numero += 1
            if not pagina[0] or numero == max_lotes:
                return
            sleep(pausa)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--empresa', choices=ESCOPOS)
    parser.add_argument('--diretorio', type=Path, required=True)
    parser.add_argument('--sql', type=Path, required=True)
    parser.add_argument('--tunel', type=int, required=True)
    parser.add_argument('--lote', type=int, default=LOTE_PADRAO)
    parser.add_argument('--pausa', type=float, default=8)
    parser.add_argument('--max-lotes', type=int)
    args = parser.parse_args()
    umask(0o077)
    args.diretorio.mkdir(mode=0o700, parents=True, exist_ok=True)
    for empresa in (args.empresa,) if args.empresa else ESCOPOS:
        def abrir_origem():
            return conectar(args.sql, empresa, timeout=9, porta_tunel=args.tunel)

        with closing(sqlite3.connect(args.diretorio / f'movimentos-{empresa}.sqlite')) as destino:
            carregar(destino, empresa, abrir_origem, lote=args.lote, pausa=args.pausa, max_lotes=args.max_lotes)
            if args.max_lotes is None:
                carregar_catalogo(destino, empresa, abrir_origem, pausa=args.pausa)
                preparar_saldos(destino)
                preparar_custos(destino)
                preparar_compras(destino)
