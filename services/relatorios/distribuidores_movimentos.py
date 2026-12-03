"""Prepara receitas, devoluções e entradas de Distribuidores por dia e operação."""
import argparse
from contextlib import closing
import csv
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from itertools import chain
import json
from os import umask
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory

import duckdb

from central_estoque import estado_catalogo
from distribuidores_estoque import EMPRESA, FILIAL, _abrir, _catalogo
from estoque_retroativo_consulta import estado_retroativo
from giro_compras import _entrada
from historico import RelatorioVencido, VALIDADE


def _csv(db, nome, colunas, linhas):
    with nome.open('w', newline='', encoding='utf-8') as arquivo:
        csv.writer(arquivo).writerows(linhas)
    db.execute(f'CREATE TEMP TABLE {nome.stem} AS SELECT * FROM read_csv(?, columns={colunas}, header=false)',
               [str(nome)])


def _receitas(db):
    return db.execute('''WITH classificadas AS (
        SELECT P.*, coalesce(nullif(trim(P.grupo),''),'Sem grupo') AS grupo_rotulo,
            CASE WHEN starts_with(upper(trim(P.grupo)),'MWM') THEN 'MWM'
                 WHEN starts_with(upper(trim(P.grupo)),'EATON') THEN 'EATON'
                 ELSE regexp_extract(upper(trim(P.marca)),'^(MWM|EATON|ZF|CUMMINS|MERITOR|MIC)( |$)',1)
            END AS distribuidor
        FROM produtos P
    )
    SELECT P.dia::VARCHAR,P.distribuidor,
        coalesce(C.cod_grupo,''),P.grupo_rotulo,coalesce(O.operacao,-1),0,
        sum(CASE WHEN P.tipo=2 THEN coalesce(nullif(abs(P.venda),0),abs(P.liquido),0) ELSE 0 END),
        sum(CASE WHEN P.tipo=1 THEN coalesce(nullif(abs(P.liquido),0),abs(P.devolucao),0) ELSE 0 END),
        sum(CASE WHEN P.tipo=2 THEN abs(coalesce(P.custo,0)) ELSE -abs(coalesce(P.custo,0)) END),
        0::DECIMAL(26,4)
    FROM classificadas P LEFT JOIN itens C ON P.codigo=C.produto::VARCHAR
        AND P.distribuidor=C.marca AND P.grupo_rotulo=C.grupo
    LEFT JOIN operacoes O ON P.movimento=O.lancamento AND P.codigo=O.produto::VARCHAR
    WHERE P.distribuidor<>'' GROUP BY ALL ORDER BY 1,2,3,4,5''')


def _compras(db, itens):
    tipos = db.execute("SELECT registros FROM dimensoes WHERE tabela='tipos_operacoes'").fetchone()
    if tipos is None:
        raise RelatorioVencido('Tipos de operação do estoque ainda indisponíveis')
    tipos = dict(json.loads(tipos[0]))
    consulta = db.execute(f'''SELECT substr(data,1,10),produto_custo,operacao,valor_total
        FROM movimentos WHERE {_entrada()} AND empresa=? AND empresa_estoque=?''', (FILIAL, FILIAL))
    for dia, produto, operacao, valor in consulta:
        tipo = tipos.get(operacao)
        if produto in itens and tipo in (0, 3) and valor is not None:
            yield dia, *itens[produto], operacao, int(tipo == 3), 0, 0, 0, valor


def _preparar(destino, linhas):
    destino.execute('''CREATE TABLE IF NOT EXISTS movimento_diario (
        dia TEXT, marca TEXT, cod_grupo TEXT, grupo TEXT, operacao INTEGER, transferencia INTEGER,
        venda_x10000 INTEGER NOT NULL, devolucao_x10000 INTEGER NOT NULL,
        cmv_x10000 INTEGER NOT NULL, compra_x10000 INTEGER NOT NULL,
        PRIMARY KEY(dia,marca,cod_grupo,grupo,operacao,transferencia)) WITHOUT ROWID''')
    destino.execute('DELETE FROM movimento_diario')
    destino.executemany('''INSERT INTO movimento_diario VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(dia,marca,cod_grupo,grupo,operacao,transferencia) DO UPDATE SET
        venda_x10000=venda_x10000+excluded.venda_x10000,
        devolucao_x10000=devolucao_x10000+excluded.devolucao_x10000,
        cmv_x10000=cmv_x10000+excluded.cmv_x10000,
        compra_x10000=compra_x10000+excluded.compra_x10000''', linhas)


def preparar(central, retroativo, produtos, saida, *, instante=None):
    instante = instante or datetime.now(timezone.utc)
    if saida.resolve() in (central.resolve(), retroativo.resolve(), produtos.resolve()):
        raise ValueError('A saída precisa ser um arquivo diferente das fontes')
    with (closing(_abrir(central)) as catalogo, closing(_abrir(retroativo)) as estoque,
          closing(duckdb.connect(str(produtos), read_only=True, config={'threads': 1, 'memory_limit': '384MB'})) as vendas,
          TemporaryDirectory() as temporario):
        catalogo.execute('BEGIN')
        estoque.execute('BEGIN')
        vendas.begin()
        v_catalogo, o_catalogo = estado_catalogo(catalogo, EMPRESA, instante)
        o_estoque, v_estoque = estado_retroativo(estoque, EMPRESA, instante)
        revisao = vendas.execute('SELECT versao,origem,confirmado,proximo_lote FROM produtos_revisao').fetchone()
        if not revisao or not revisao[2] or revisao[3] is not None:
            raise RelatorioVencido('O histórico de Produtos ainda não foi reconciliado')
        v_vendas, o_vendas = revisao[:2]
        o_vendas = o_vendas.replace(tzinfo=timezone.utc)
        if not timedelta(0) <= instante - o_vendas < VALIDADE:
            raise RelatorioVencido('O histórico de Produtos venceu')

        itens = _catalogo(catalogo)
        pasta = Path(temporario)
        _csv(vendas, pasta / 'itens.csv', "{'produto':'BIGINT','marca':'VARCHAR','cod_grupo':'VARCHAR','grupo':'VARCHAR'}",
             ((p, *i) for p, i in itens.items()))
        _csv(vendas, pasta / 'operacoes.csv', "{'lancamento':'BIGINT','produto':'BIGINT','operacao':'INT'}",
             estoque.execute('SELECT lancamento,produto_movimento,operacao FROM movimentos WHERE empresa=?', (FILIAL,)))
        cursor = _receitas(vendas)

        def receitas():
            while lote := cursor.fetchmany(4096):
                yield from lote

        linhas = chain(receitas(), _compras(estoque, itens))
        with closing(sqlite3.connect(saida)) as destino, destino:
            destino.execute('BEGIN IMMEDIATE')
            _preparar(destino, ((*linha[:6], *(int(Decimal(n).scaleb(4)) for n in linha[6:])) for linha in linhas))
            destino.execute('CREATE TABLE IF NOT EXISTS origem_movimentos (origem TEXT NOT NULL, versao TEXT NOT NULL)')
            destino.execute('DELETE FROM origem_movimentos')
            destino.execute('INSERT INTO origem_movimentos VALUES (?,?)',
                            (min(o_catalogo, o_estoque, o_vendas).isoformat(), f'{v_catalogo}:{v_estoque}:{v_vendas}'))
            return destino.execute('SELECT COUNT(*) FROM movimento_diario').fetchone()[0]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for nome in ('central', 'retroativo', 'produtos', 'saida'):
        parser.add_argument(nome, type=Path)
    args = parser.parse_args()
    umask(0o077)
    print('Movimentos diários por grupo:', preparar(args.central, args.retroativo, args.produtos, args.saida), flush=True)
