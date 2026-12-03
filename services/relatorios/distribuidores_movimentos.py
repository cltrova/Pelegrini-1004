"""Prepara receitas, devoluções e entradas de Distribuidores por dia e operação."""
import argparse
from contextlib import closing
import csv
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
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
from estoque_retroativo_saldos import _movimenta
from giro_compras import _entrada
from historico import RelatorioVencido, VALIDADE


EPOCA = date(1970, 1, 1)


def _parcelas(financeiro):
    return financeiro.execute('''WITH titulos AS (
        SELECT TipoDuplicata tipo,CodControle controle,CAST(ROUND(ValorDuplicata*100) AS INTEGER) valor,
            CAST(julianday(date(DataVencimento))-2440587.5 AS INTEGER) vencimento
        FROM Duplicatas
        WHERE Empresa=? AND TipoDuplicata IN (1,2) AND TipoControle=TipoDuplicata
            AND CodControle>0 AND FlagDevolucao=0 AND ValorDuplicata>0 AND date(DataVencimento) IS NOT NULL
    )
    SELECT tipo,controle,SUM(valor),SUM(valor*vencimento)
    FROM titulos GROUP BY tipo,controle HAVING SUM(valor)>0''', (FILIAL,))


def _csv(db, nome, colunas, linhas):
    with nome.open('w', newline='', encoding='utf-8') as arquivo:
        csv.writer(arquivo).writerows(linhas)
    db.execute(f'CREATE TEMP TABLE {nome.stem} AS SELECT * FROM read_csv(?, columns={colunas}, header=false)',
               [str(nome)])


def _receitas(db):
    return db.execute('''WITH classificadas AS (
        SELECT P.*, coalesce(nullif(trim(P.grupo),''),'Sem grupo') AS grupo_rotulo,
            CASE WHEN P.tipo=2 THEN coalesce(nullif(abs(P.venda),0),abs(P.liquido),0) ELSE 0 END AS venda_item,
            CASE WHEN starts_with(upper(trim(P.grupo)),'MWM') THEN 'MWM'
                 WHEN starts_with(upper(trim(P.grupo)),'EATON') THEN 'EATON'
                 ELSE regexp_extract(upper(trim(P.marca)),'^(MWM|EATON|ZF|CUMMINS|MERITOR|MIC)( |$)',1)
            END AS distribuidor
        FROM produtos P
    ), fatos AS (
        SELECT P.*, coalesce(C.cod_grupo,'') AS cod_grupo,coalesce(O.operacao,-1) AS operacao,
            (PAR.dias_valor - PAR.valor*date_diff('day',DATE '1970-01-01',P.dia))/PAR.valor AS dias
        FROM classificadas P LEFT JOIN itens C ON P.codigo=C.produto::VARCHAR
            AND P.distribuidor=C.marca AND P.grupo_rotulo=C.grupo
        LEFT JOIN operacoes O ON P.movimento=O.lancamento AND P.codigo=O.produto::VARCHAR
        LEFT JOIN (SELECT * FROM parcelas WHERE tipo=2) PAR ON P.tipo=PAR.tipo AND P.documento=PAR.controle
        WHERE P.distribuidor<>''
    )
    SELECT dia::VARCHAR,distribuidor,cod_grupo,grupo_rotulo,operacao,0,
        sum(venda_item),
        sum(CASE WHEN tipo=1 THEN coalesce(nullif(abs(liquido),0),abs(devolucao),0) ELSE 0 END),
        sum(CASE WHEN tipo=2 THEN abs(coalesce(custo,0)) ELSE -abs(coalesce(custo,0)) END),
        0::DECIMAL(26,4),
        sum(CASE WHEN dias>=0 THEN venda_item ELSE 0 END),
        sum(CASE WHEN dias>=0 THEN CAST(ROUND(venda_item*dias,4) AS DECIMAL(32,4)) ELSE 0 END),
        0::DECIMAL(26,4),0::DECIMAL(26,4)
    FROM fatos GROUP BY ALL ORDER BY 1,2,3,4,5''')


def _tipos_estoque(db):
    tipos = db.execute("SELECT registros FROM dimensoes WHERE tabela='tipos_operacoes'").fetchone()
    if tipos is None:
        raise RelatorioVencido('Tipos de operação do estoque ainda indisponíveis')
    return dict(json.loads(tipos[0]))


def _compras(db, itens, parcelas, tipos):
    consulta = db.execute(f'''SELECT substr(data,1,10),produto_custo,operacao,valor_total,controle
        FROM movimentos WHERE {_entrada()} AND empresa=? AND empresa_estoque=?''', (FILIAL, FILIAL))
    for dia, produto, operacao, bruto, controle in consulta:
        tipo = tipos.get(operacao)
        if produto in itens and tipo in (0, 3) and bruto is not None:
            valor = Decimal(bruto)
            peso = dias_valor = 0
            if tipo == 0 and valor > 0 and controle in parcelas:
                dias = parcelas[controle] - (date.fromisoformat(dia) - EPOCA).days
                if dias >= 0:
                    peso = valor
                    dias_valor = (valor * dias).quantize(Decimal('0.0001'), rounding=ROUND_HALF_UP)
            yield dia, *itens[produto], operacao, int(tipo == 3), 0, 0, 0, valor, 0, 0, peso, dias_valor


def _transferencias_saida(db, itens, tipos):
    codigos = [codigo for codigo, tipo in tipos.items() if tipo == 3]
    if not codigos:
        return
    consulta = db.execute(f'''SELECT substr(data,1,10),produto_movimento,operacao,valor_total,quantidade,custo_fornecedor
        FROM movimentos WHERE {_movimenta()} AND tipo=2 AND empresa=? AND empresa_estoque=?
            AND operacao IN (SELECT value FROM json_each(?))''', (FILIAL, FILIAL, json.dumps(codigos)))
    for dia, produto, operacao, valor, quantidade, custo in consulta:
        if produto in itens and valor is not None:
            cmv = (abs(Decimal(quantidade)) * Decimal(custo or 0)).quantize(Decimal('0.0001'), rounding=ROUND_HALF_UP)
            yield dia, *itens[produto], operacao, 2, abs(Decimal(valor)), 0, cmv, 0, 0, 0, 0, 0


def _preparar(destino, linhas):
    destino.execute('DROP TABLE IF EXISTS movimento_diario')
    destino.execute('''CREATE TABLE movimento_diario (
        dia TEXT, marca TEXT, cod_grupo TEXT, grupo TEXT, operacao INTEGER, transferencia INTEGER,
        venda_x10000 INTEGER NOT NULL, devolucao_x10000 INTEGER NOT NULL,
        cmv_x10000 INTEGER NOT NULL, compra_x10000 INTEGER NOT NULL,
        venda_prazo_base_x10000 INTEGER NOT NULL, venda_prazo_dias_x10000 INTEGER NOT NULL,
        compra_prazo_base_x10000 INTEGER NOT NULL, compra_prazo_dias_x10000 INTEGER NOT NULL,
        PRIMARY KEY(dia,marca,cod_grupo,grupo,operacao,transferencia)) WITHOUT ROWID''')
    destino.executemany('''INSERT INTO movimento_diario VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(dia,marca,cod_grupo,grupo,operacao,transferencia) DO UPDATE SET
        venda_x10000=venda_x10000+excluded.venda_x10000,
        devolucao_x10000=devolucao_x10000+excluded.devolucao_x10000,
        cmv_x10000=cmv_x10000+excluded.cmv_x10000,
        compra_x10000=compra_x10000+excluded.compra_x10000,
        venda_prazo_base_x10000=venda_prazo_base_x10000+excluded.venda_prazo_base_x10000,
        venda_prazo_dias_x10000=venda_prazo_dias_x10000+excluded.venda_prazo_dias_x10000,
        compra_prazo_base_x10000=compra_prazo_base_x10000+excluded.compra_prazo_base_x10000,
        compra_prazo_dias_x10000=compra_prazo_dias_x10000+excluded.compra_prazo_dias_x10000''', linhas)


def preparar(central, retroativo, produtos, titulos, saida, *, instante=None):
    if saida.resolve() == produtos.resolve():
        raise ValueError('A saída precisa ser um arquivo diferente das fontes')
    with closing(duckdb.connect(str(produtos), read_only=True, config={'threads': 1, 'memory_limit': '384MB'})) as vendas:
        return preparar_com_conexao(central, retroativo, vendas, titulos, saida, instante=instante)


def preparar_com_conexao(central, retroativo, produtos, titulos, saida, *, instante=None):
    """Usa um cursor privado, inclusive quando Produtos já roda na mesma VPS."""
    instante = instante or datetime.now(timezone.utc)
    if saida.resolve() in (central.resolve(), retroativo.resolve(), titulos.resolve()):
        raise ValueError('A saída precisa ser um arquivo diferente das fontes')
    with (closing(_abrir(central)) as catalogo, closing(_abrir(retroativo)) as estoque,
          closing(_abrir(titulos)) as financeiro,
          closing(produtos.cursor()) as vendas,
          TemporaryDirectory() as temporario):
        catalogo.execute('BEGIN')
        estoque.execute('BEGIN')
        financeiro.execute('BEGIN')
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
        realidade = financeiro.execute('SELECT identidade,watermark,origem,reconciliada FROM replica WHERE empresa=?',
                                       (EMPRESA,)).fetchone()
        if not realidade or not realidade[3]:
            raise RelatorioVencido('A réplica de Duplicatas ainda não foi reconciliada')
        identidade, v_financeiro, origem_financeira, _ = realidade
        o_financeiro = datetime.fromisoformat(origem_financeira)
        if not timedelta(0) <= instante - o_financeiro < VALIDADE:
            raise RelatorioVencido('O histórico de Duplicatas venceu')
        origem = min(o_catalogo, o_estoque, o_vendas, o_financeiro).isoformat()
        identidade_catalogo, = catalogo.execute('SELECT identidade FROM estado WHERE empresa=?', (EMPRESA,)).fetchone()
        versao = f'v2:{identidade_catalogo}:{v_catalogo}:{v_estoque}:{v_vendas}:{identidade}:{v_financeiro}'

        with closing(sqlite3.connect(saida, timeout=4)) as destino, destino:
            destino.execute('PRAGMA journal_mode=WAL')
            destino.execute('BEGIN IMMEDIATE')
            destino.execute('CREATE TABLE IF NOT EXISTS origem_movimentos (origem TEXT NOT NULL, versao TEXT NOT NULL)')
            anterior = destino.execute('SELECT origem,versao FROM origem_movimentos').fetchone()
            if anterior and anterior[1] == versao:
                if anterior[0] < origem:
                    destino.execute('UPDATE origem_movimentos SET origem=?', (origem,))
                return destino.execute('SELECT COUNT(*) FROM movimento_diario').fetchone()[0]
            if anterior and anterior[0] > origem:
                raise RelatorioVencido('As fontes são anteriores à versão já preparada')

            itens = _catalogo(catalogo)
            tipos = _tipos_estoque(estoque)
            pasta = Path(temporario)
            _csv(vendas, pasta / 'itens.csv', "{'produto':'BIGINT','marca':'VARCHAR','cod_grupo':'VARCHAR','grupo':'VARCHAR'}",
                 ((p, *i) for p, i in itens.items()))
            _csv(vendas, pasta / 'operacoes.csv', "{'lancamento':'BIGINT','produto':'BIGINT','operacao':'INT'}",
                 estoque.execute('SELECT lancamento,produto_movimento,operacao FROM movimentos WHERE empresa=?', (FILIAL,)))
            parcelas = _parcelas(financeiro).fetchall()
            _csv(vendas, pasta / 'parcelas.csv', "{'tipo':'INT','controle':'BIGINT','valor':'BIGINT','dias_valor':'BIGINT'}",
                 parcelas)
            parcelas_compra = {controle: Decimal(dias) / peso for tipo, controle, peso, dias in parcelas if tipo == 1}
            cursor = _receitas(vendas)

            def receitas():
                while lote := cursor.fetchmany(4096):
                    yield from lote

            linhas = chain(receitas(), _compras(estoque, itens, parcelas_compra, tipos),
                           _transferencias_saida(estoque, itens, tipos))
            _preparar(destino, ((*linha[:6], *(int(Decimal(n).scaleb(4)) for n in linha[6:])) for linha in linhas))
            destino.execute('DELETE FROM origem_movimentos')
            destino.execute('INSERT INTO origem_movimentos VALUES (?,?)', (origem, versao))
            return destino.execute('SELECT COUNT(*) FROM movimento_diario').fetchone()[0]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for nome in ('central', 'retroativo', 'produtos', 'titulos', 'saida'):
        parser.add_argument(nome, type=Path)
    args = parser.parse_args()
    umask(0o077)
    print('Movimentos diários por grupo:',
          preparar(args.central, args.retroativo, args.produtos, args.titulos, args.saida), flush=True)
