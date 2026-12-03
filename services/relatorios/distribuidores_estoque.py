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
from estoque_retroativo_saldos import PEDIDO_ABERTO, _milesimos, saldo_posterior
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
    for produto, fabricante, nome_grupo, codigo_grupo in db.execute('''SELECT produto,
            json_extract(registro,'$.marca'),json_extract(registro,'$.grupo'),json_extract(registro,'$.cod_grupo_produto')
            FROM itens WHERE filial=?''', (FILIAL,)):
        grupo = str(nome_grupo or '').strip() or 'Sem grupo'
        marca = classificar(fabricante, grupo)
        if marca is None:
            continue
        chave = (marca, str(codigo_grupo or ''), grupo)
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


def _devolucao_dos_pedidos(db, produtos, corte):
    por_mes = defaultdict(list)
    for produto, mes, quantidade in db.execute(f'''SELECT produto_movimento,substr(data,1,7),-SUM({_milesimos()})
        FROM movimentos WHERE {PEDIDO_ABERTO} AND empresa_estoque=? AND data<=?
        GROUP BY 1,2''', (FILIAL, corte.isoformat(timespec='microseconds'))):
        if produto in produtos and quantidade:
            por_mes[mes].append((produto, Decimal(quantidade).scaleb(-3)))
    return por_mes


def _acumular_pedidos(ajustes, linhas):
    for produto, quantidade in linhas:
        total = ajustes.get(produto, ZERO) + quantidade
        if total:
            ajustes[produto] = total
        else:
            ajustes.pop(produto, None)


def _custo(saldo, fornecedor):
    valor = valores_retroativos(saldo, fornecedor=fornecedor)['valor_custo_for_total']
    return int(valor.scaleb(4)) if valor is not None else 0


def _estoque_atual(db, catalogo):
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
    return filial_custo, atuais


def _recuar_estoque(db, filial_custo, atuais, ajustes, corte):
    posteriores = saldo_posterior(db, FILIAL, corte)
    saldos = {p: s for p, atual in atuais.items() if (s := atual - posteriores.get(p, ZERO))}
    custos = custos_historicos(db, FILIAL, filial_custo, corte, list(saldos.keys() | ajustes.keys()))
    return saldos, {p: campos[0] for p, campos in custos.items()}


def _agrupar_custos(mes, catalogo, saldos, ajustes, fornecedores):
    grupos = defaultdict(int)
    for produto, saldo in saldos.items():
        grupos[catalogo[produto]] += _custo(saldo, fornecedores.get(produto))
    diferencas = defaultdict(int)
    for produto, quantidade in ajustes.items():
        saldo = saldos.get(produto, ZERO)
        fornecedor = fornecedores.get(produto)
        diferencas[catalogo[produto]] += _custo(saldo + quantidade, fornecedor) - _custo(saldo, fornecedor)
    for grupo in sorted(grupos.keys() | diferencas.keys()):
        com_pedidos = grupos[grupo]
        yield mes, *grupo, com_pedidos, com_pedidos + diferencas[grupo]


def custos_por_grupo(db, catalogo, instante):
    origem, versao = estado_retroativo(db, EMPRESA, instante)
    filial_custo, atuais = _estoque_atual(db, catalogo)
    primeiro = db.execute('SELECT MIN(mes) FROM saldo_mensal WHERE filial=?', (FILIAL,)).fetchone()[0]
    if primeiro is None:
        raise RelatorioVencido('Estoque Retroativo sem período para Distribuidores')
    agora_local = instante.astimezone(FUSO).replace(tzinfo=None)

    def linhas():
        saldos, saldos_mensais = _saldos_mensais(db, atuais)
        pedidos_mensais = _devolucao_dos_pedidos(db, atuais, agora_local)
        ajustes = {}
        for mes, abertos in pedidos_mensais.items():
            if mes < primeiro:
                _acumular_pedidos(ajustes, abertos)
        custos_mensais = defaultdict(list)
        for produto, mes, custo in custos_fornecedor_por_mes(db, FILIAL, atuais):
            custos_mensais[mes].append((produto, custo))
        fornecedores = {}
        for mes in sorted(m for m in custos_mensais if m < primeiro):
            fornecedores.update(custos_mensais[mes])
        for mes, corte in _cortes(primeiro, agora_local):
            _acumular_pedidos(ajustes, pedidos_mensais[mes])
            if corte == agora_local:
                saldos, fornecedores = _recuar_estoque(db, filial_custo, atuais, ajustes, corte)
            else:
                for produto, saldo in saldos_mensais[mes]:
                    if saldo:
                        saldos[produto] = saldo
                    else:
                        saldos.pop(produto, None)
                fornecedores.update(custos_mensais[mes])
            yield from _agrupar_custos(mes, catalogo, saldos, ajustes, fornecedores)

    return origem, versao, linhas()


def _abrir(arquivo):
    return sqlite3.connect(arquivo.resolve().as_uri() + '?mode=ro', uri=True, timeout=2)


def _origem_e_versao(catalogo, estoque, instante):
    versao_catalogo, origem_catalogo = estado_catalogo(catalogo, EMPRESA, instante)
    origem_estoque, versao_estoque = estado_retroativo(estoque, EMPRESA, instante)
    identidade, = catalogo.execute('SELECT identidade FROM estado WHERE empresa=?', (EMPRESA,)).fetchone()
    return min(origem_estoque, origem_catalogo), f'v2:{identidade}:{versao_catalogo}:{versao_estoque}'


def posicao_no_dia(central, retroativo, dia, versao, instante):
    corte = datetime.combine(dia, time.max)
    with closing(_abrir(central)) as catalogo_db, closing(_abrir(retroativo)) as estoque:
        catalogo_db.execute('BEGIN')
        estoque.execute('BEGIN')
        if _origem_e_versao(catalogo_db, estoque, instante)[1] != versao:
            raise RelatorioVencido('A posição mensal de Distribuidores está sendo atualizada')
        catalogo = _catalogo(catalogo_db)
        filial_custo, atuais = _estoque_atual(estoque, catalogo)
        ajustes = {}
        for linhas in _devolucao_dos_pedidos(estoque, atuais, corte).values():
            _acumular_pedidos(ajustes, linhas)
        saldos, fornecedores = _recuar_estoque(estoque, filial_custo, atuais, ajustes, corte)
        return list(_agrupar_custos(dia.isoformat()[:7], catalogo, saldos, ajustes, fornecedores))


def preparar(central, retroativo, saida, *, instante=None):
    instante = instante or datetime.now(timezone.utc)
    if saida.resolve() in (central.resolve(), retroativo.resolve()):
        raise ValueError('A saída precisa ser um arquivo diferente das fontes')
    corte = instante.astimezone(FUSO).replace(tzinfo=None).isoformat(timespec='microseconds')
    with closing(_abrir(central)) as catalogo, closing(_abrir(retroativo)) as estoque:
        catalogo.execute('BEGIN')
        estoque.execute('BEGIN')
        origem_dados, versao = _origem_e_versao(catalogo, estoque, instante)
        origem = origem_dados.isoformat()
        with closing(sqlite3.connect(saida, timeout=4)) as destino, destino:
            destino.execute('PRAGMA journal_mode=WAL')
            destino.execute('BEGIN IMMEDIATE')
            destino.execute('''CREATE TABLE IF NOT EXISTS origem_estoque (
                origem TEXT NOT NULL, versao TEXT NOT NULL, corte TEXT)''')
            if 'corte' not in {coluna[1] for coluna in destino.execute('PRAGMA table_info(origem_estoque)')}:
                destino.execute('ALTER TABLE origem_estoque ADD COLUMN corte TEXT')
            anterior = destino.execute('SELECT origem,versao,corte FROM origem_estoque').fetchone()
            if anterior and (anterior[0] > origem or (anterior[2] and anterior[2] > corte)):
                raise RelatorioVencido('As fontes são anteriores à posição já preparada')
            if anterior and anterior[1] == versao and anterior[2] and anterior[2][:7] == corte[:7]:
                novos_movimentos = estoque.execute('''SELECT 1 FROM movimentos
                    WHERE empresa_estoque=? AND data>? AND data<=? LIMIT 1''', (FILIAL, anterior[2], corte)).fetchone()
                if novos_movimentos is None:
                    destino.execute('UPDATE origem_estoque SET origem=?,corte=?', (origem, corte))
                    return destino.execute('SELECT COUNT(*) FROM estoque_mensal').fetchone()[0]

            _, _, linhas = custos_por_grupo(estoque, _catalogo(catalogo), instante)
            destino.execute('DROP TABLE IF EXISTS estoque_mensal')
            destino.execute('''CREATE TABLE estoque_mensal (
                mes TEXT, marca TEXT, cod_grupo TEXT, grupo TEXT,
                custo_x10000 INTEGER NOT NULL, custo_sem_pedidos_x10000 INTEGER NOT NULL,
                PRIMARY KEY(mes,marca,cod_grupo,grupo)) WITHOUT ROWID''')
            destino.execute('DELETE FROM origem_estoque')
            destino.executemany('INSERT INTO estoque_mensal VALUES (?,?,?,?,?,?)', linhas)
            destino.execute('INSERT INTO origem_estoque VALUES (?,?,?)', (origem, versao, corte))
            return destino.execute('SELECT COUNT(*) FROM estoque_mensal').fetchone()[0]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for nome in ('central', 'retroativo', 'saida'):
        parser.add_argument(nome, type=Path)
    args = parser.parse_args()
    umask(0o077)
    print('Posições mensais por grupo:', preparar(args.central, args.retroativo, args.saida), flush=True)
