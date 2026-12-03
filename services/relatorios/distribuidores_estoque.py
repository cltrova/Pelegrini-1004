"""Prepara o custo de estoque mensal de Distribuidores na VPS."""
import argparse
from collections import defaultdict
from contextlib import closing
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
import json
from os import umask
from pathlib import Path
import sqlite3
from zoneinfo import ZoneInfo

from central_estoque import estado_catalogo
from estoque_retroativo import ZERO, valores_retroativos
from estoque_retroativo_consulta import estado_retroativo
from estoque_retroativo_custos import custos_fornecedor_por_mes, custos_historicos
from estoque_retroativo_saldos import saldo_posterior
from historico import RelatorioVencido


EMPRESA = '1004'
FILIAL = 1
MARCAS = ('MWM', 'EATON', 'ZF', 'CUMMINS', 'MERITOR', 'MIC')
FUSO = ZoneInfo('America/Sao_Paulo')


def classificar(marca, grupo):
    grupo_normalizado = grupo.upper()
    for fabricante in ('MWM', 'EATON'):
        if grupo_normalizado.startswith(fabricante):
            return fabricante
    nome = str(marca or '').strip().upper()
    return next((m for m in MARCAS if nome == m or nome.startswith(m + ' ')), None)


def _catalogo(db):
    itens = {}
    for produto, registro in db.execute('SELECT produto,registro FROM itens WHERE filial=?', (FILIAL,)):
        item = json.loads(registro)
        grupo = str(item.get('grupo') or '').strip() or 'Sem grupo'
        marca = classificar(item.get('marca'), grupo)
        if marca is None:
            continue
        chave = (marca, str(item.get('cod_grupo_produto') or ''), grupo)
        if itens.setdefault(produto, chave) != chave:
            raise RelatorioVencido('Produto com mais de uma classificação de distribuidor')
    return itens


def _cortes(primeiro, atual):
    mes = date.fromisoformat(primeiro + '-01')
    while mes <= atual.date():
        seguinte = date(mes.year + (mes.month == 12), mes.month % 12 + 1, 1)
        fim = datetime.combine(seguinte, time.min) - timedelta(microseconds=1)
        yield mes.isoformat()[:7], min(fim, atual)
        mes = seguinte


def _saldos_mensais(db, atuais):
    base = atuais.copy()
    for produto, quantidade in db.execute('SELECT produto,quantidade FROM saldo_total WHERE filial=?', (FILIAL,)):
        if produto in base:
            base[produto] -= Decimal(quantidade).scaleb(-3)
    saldos = {p: s for p, s in base.items() if s}
    saldos_mensais = defaultdict(list)
    for produto, mes, acumulado in db.execute('SELECT produto,mes,acumulado FROM saldo_mensal WHERE filial=?', (FILIAL,)):
        if produto in base:
            saldos_mensais[mes].append((produto, base[produto] + Decimal(acumulado).scaleb(-3)))
    return saldos, saldos_mensais


def custos_por_grupo(db, catalogo, instante):
    origem, versao = estado_retroativo(db, EMPRESA, instante)
    dados_filiais = db.execute("SELECT registros FROM dimensoes WHERE tabela='empresas_custo_medio'").fetchone()
    if dados_filiais is None:
        raise RelatorioVencido('Filiais de custo ainda não preparadas')
    filial_custo = {int(f): int(p) for f, p in json.loads(dados_filiais[0])}.get(FILIAL) or FILIAL
    produtos = {p: (vinculo, atual) for p, vinculo, atual in db.execute('''SELECT P.produto,S.produto,S.atual
        FROM produtos P LEFT JOIN saldos S ON S.produto=P.produto AND S.filial=?''', (FILIAL,)) if p in catalogo}
    if produtos.keys() != catalogo.keys():
        raise RelatorioVencido('Catálogo e Estoque Retroativo divergem na lista de produtos')
    atuais = {p: Decimal(atual) if atual is not None else ZERO
              for p, (vinculo, atual) in produtos.items() if vinculo is None or atual is not None}
    primeiro = db.execute('SELECT MIN(mes) FROM saldo_mensal WHERE filial=?', (FILIAL,)).fetchone()[0]
    if primeiro is None:
        raise RelatorioVencido('Estoque Retroativo sem período para Distribuidores')
    agora_local = instante.astimezone(FUSO).replace(tzinfo=None)

    def linhas():
        saldos, saldos_mensais = _saldos_mensais(db, atuais)
        custos_mensais = defaultdict(list)
        for produto, mes, custo in custos_fornecedor_por_mes(db, FILIAL, atuais):
            custos_mensais[mes].append((produto, custo))
        fornecedores = {}
        for mes in sorted(m for m in custos_mensais if m < primeiro):
            fornecedores.update(custos_mensais[mes])
        for mes, corte in _cortes(primeiro, agora_local):
            if corte == agora_local:
                posteriores = saldo_posterior(db, FILIAL, corte)
                saldos = {p: s for p, atual in atuais.items() if (s := atual - posteriores.get(p, ZERO))}
                custos = custos_historicos(db, FILIAL, filial_custo, corte, list(saldos))
                fornecedores = {p: campos[0] for p, campos in custos.items()}
            else:
                for produto, saldo in saldos_mensais[mes]:
                    if saldo:
                        saldos[produto] = saldo
                    else:
                        saldos.pop(produto, None)
                fornecedores.update(custos_mensais[mes])
            grupos = defaultdict(int)
            for produto, saldo in saldos.items():
                valor = valores_retroativos(saldo, fornecedor=fornecedores.get(produto))['valor_custo_for_total']
                grupos[catalogo[produto]] += int(valor.scaleb(4))
            yield from ((mes, *grupo, valor) for grupo, valor in sorted(grupos.items()))

    return origem, versao, linhas()


def _abrir(arquivo):
    return sqlite3.connect(arquivo.resolve().as_uri() + '?mode=ro', uri=True, timeout=2)


def preparar(central, retroativo, saida, *, instante=None):
    instante = instante or datetime.now(timezone.utc)
    if saida.resolve() in (central.resolve(), retroativo.resolve()):
        raise ValueError('A saída precisa ser um arquivo diferente das fontes')
    with closing(_abrir(central)) as catalogo, closing(_abrir(retroativo)) as estoque:
        catalogo.execute('BEGIN')
        estoque.execute('BEGIN')
        versao_catalogo, origem_catalogo = estado_catalogo(catalogo, EMPRESA, instante)
        origem, versao, linhas = custos_por_grupo(estoque, _catalogo(catalogo), instante)
        with closing(sqlite3.connect(saida)) as destino, destino:
            destino.execute('BEGIN IMMEDIATE')
            destino.execute('''CREATE TABLE IF NOT EXISTS estoque_mensal (
                mes TEXT, marca TEXT, cod_grupo TEXT, grupo TEXT, custo_x10000 INTEGER NOT NULL,
                PRIMARY KEY(mes,marca,cod_grupo,grupo)) WITHOUT ROWID''')
            destino.execute('CREATE TABLE IF NOT EXISTS origem_estoque (origem TEXT NOT NULL, versao TEXT NOT NULL)')
            destino.execute('DELETE FROM estoque_mensal')
            destino.execute('DELETE FROM origem_estoque')
            destino.executemany('INSERT INTO estoque_mensal VALUES (?,?,?,?,?)', linhas)
            destino.execute('INSERT INTO origem_estoque VALUES (?,?)',
                            (min(origem, origem_catalogo).isoformat(), f'{versao_catalogo}:{versao}'))
            return destino.execute('SELECT COUNT(*) FROM estoque_mensal').fetchone()[0]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for nome in ('central', 'retroativo', 'saida'):
        parser.add_argument(nome, type=Path)
    args = parser.parse_args()
    umask(0o077)
    print('Posições mensais por grupo:', preparar(args.central, args.retroativo, args.saida), flush=True)
