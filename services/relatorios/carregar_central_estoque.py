"""Cria uma captura privada e retomável da Central, ainda sem servir ao portal."""
import argparse
from collections import Counter
from contextlib import closing
from itertools import count
from pathlib import Path
import sqlite3
from time import perf_counter, sleep

from carregar_estoque import iniciar_leitura
from central_estoque_rsys import catalogo_central
from estoque_rsys import ESCOPOS, validar_view_custos
from historico import linhas_json
from sincronizar_produtos import conectar


REFERENCIAS = ('ref_movimentacao', 'ref_venda', 'ref_compra', 'ref_transferencia')


def gravar_lote(destino, empresa, estado, linhas):
    depois = estado[3]
    filiais = set(ESCOPOS[empresa].filiais)
    indices = Counter()
    linhas_sql = []
    por_produto = {}
    referencias = set()
    for linha in linhas:
        produto, filial = int(linha['cod_produto']), int(linha['cod_empresa'])
        if (int(linha['cod_empresa_bi']) != int(empresa) or filial not in filiais
                or (depois is not None and produto <= depois)):
            raise ValueError('Lote fora do escopo ou do intervalo')
        por_produto.setdefault(produto, set()).add(filial)
        indices[produto, filial] += 1
        registro = {k: v for k, v in linha.items() if k not in REFERENCIAS}
        linhas_sql.append((produto, filial, indices[produto, filial], linhas_json(registro)))
        for chave in REFERENCIAS:
            if linha[chave]:
                _, origem, lancamento = linha[chave].split('|')
                if int(origem) not in filiais:
                    raise ValueError('Referência de movimento fora do escopo')
                referencias.add((int(origem), int(lancamento), produto))
    if any(registradas != filiais for registradas in por_produto.values()):
        raise ValueError('Lote sem todas as filiais de cada produto')
    destino.execute('BEGIN IMMEDIATE')
    try:
        if destino.execute('SELECT * FROM estado').fetchone() != estado:
            raise ValueError('O avanço do catálogo mudou durante a leitura')
        destino.executemany('INSERT INTO itens VALUES (?,?,?,?)', linhas_sql)
        destino.executemany('INSERT INTO movimentos_referencia VALUES (?,?,?)', sorted(referencias))
        if linhas:
            destino.execute('UPDATE estado SET ultimo=?', (max(por_produto),))
        else:
            destino.execute('UPDATE estado SET carregado=1')
        destino.commit()
    except BaseException:
        destino.rollback()
        raise
    return len(por_produto), len(linhas_sql)


def carregar(arquivo, empresa, credencial, tunel, *, lote=100, max_lotes=None, pausa=1.0):
    if not 0.5 <= pausa <= 60 or not 1 <= lote <= 500 or (max_lotes is not None and max_lotes < 1):
        raise ValueError('Cadência da captura inválida')
    arquivo.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(arquivo)) as destino:
        destino.executescript('''
            CREATE TABLE IF NOT EXISTS estado(empresa TEXT NOT NULL, identidade TEXT NOT NULL,
                watermark INTEGER NOT NULL, ultimo INTEGER, origem TEXT NOT NULL,
                carregado INTEGER NOT NULL DEFAULT 0, reconciliado INTEGER NOT NULL DEFAULT 0);
            CREATE UNIQUE INDEX IF NOT EXISTS estado_unico ON estado((1));
            CREATE TABLE IF NOT EXISTS itens(produto INTEGER NOT NULL, filial INTEGER NOT NULL,
                ordinal INTEGER NOT NULL, registro TEXT NOT NULL, PRIMARY KEY(produto,filial,ordinal));
            CREATE TABLE IF NOT EXISTS movimentos_referencia(filial INTEGER NOT NULL,
                lancamento INTEGER NOT NULL, produto INTEGER NOT NULL, PRIMARY KEY(filial,lancamento,produto));
        ''')
        for numero in count(1):
            estado = destino.execute('SELECT * FROM estado').fetchone()
            if estado and (estado[0] != empresa or estado[6]):
                raise ValueError('Esta captura pertence a outra empresa ou já foi reconciliada')
            if estado and estado[5]:
                return
            inicio = perf_counter()
            anterior = {'identidade': estado[1], 'watermark': estado[2]} if estado else None
            with closing(conectar(credencial, empresa, timeout=15, porta_tunel=tunel)) as con, closing(con.cursor()) as cur:
                identidade, versao, origem = iniciar_leitura(cur, empresa, anterior)
                validar_view_custos(cur)
                linhas = catalogo_central(cur, empresa, depois=estado[3] if estado else None, limite=lote)
                cur.execute('ROLLBACK TRANSACTION')
            if not estado:
                with destino:
                    destino.execute('INSERT INTO estado(empresa,identidade,watermark,origem) VALUES (?,?,?,?)',
                                    (empresa, identidade, versao, origem.isoformat()))
                estado = destino.execute('SELECT * FROM estado').fetchone()
            produtos, registros = gravar_lote(destino, empresa, estado, linhas)
            print(empresa, numero, produtos, registros, round((perf_counter() - inicio) * 1000), flush=True)
            if not linhas or numero == max_lotes:
                return
            sleep(pausa)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('empresa', choices=ESCOPOS)
    parser.add_argument('arquivo', type=Path)
    parser.add_argument('--sql', required=True, type=Path)
    parser.add_argument('--tunel', required=True, type=int)
    parser.add_argument('--lote', type=int, default=100)
    parser.add_argument('--max-lotes', type=int)
    parser.add_argument('--pausa', type=float, default=1.0)
    args = parser.parse_args()
    carregar(args.arquivo, args.empresa, args.sql, args.tunel,
             lote=args.lote, max_lotes=args.max_lotes, pausa=args.pausa)
