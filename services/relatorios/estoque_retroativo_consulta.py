"""Consulta do relatório de Estoque Retroativo na réplica local da VPS."""
from contextlib import closing
from datetime import date, datetime, time, timezone
from decimal import Decimal
from functools import lru_cache
import json
import sqlite3

from estoque_retroativo import ZERO, preco_venda, valores_retroativos
from estoque_retroativo_custos import custos_historicos
from estoque_retroativo_saldos import saldo_posterior
from estoque_rsys import ESCOPOS
from historico import RelatorioVencido, VALIDADE


_preco_pela_lista = lru_cache(maxsize=32_768)(preco_venda)


def _decimal(valor):
    return Decimal(valor) if valor is not None else None


@lru_cache(maxsize=4096)
def _codigo(valor):
    return valor.rstrip().casefold() if valor is not None else ''


def _precos(db, filial, empresa_id, marcas, refs):
    parametros = {int(f): (int(tipo) if tipo is not None else None, casas) for f, tipo, casas in refs['parametros']}
    tipo, casas = parametros.get(filial, (None, None))
    if casas is None:
        return {}
    moedas = {_codigo(id): (int(tipo) if tipo is not None else None, _decimal(cotacao))
              for id, tipo, cotacao in refs['moedas']}
    vendas = {}
    for produto, moeda, custo, margem, marca in db.execute('''SELECT L.produto,L.moeda,L.custo,L.margem,P.marca
        FROM precos L JOIN produtos P ON P.produto=L.produto WHERE L.filial=?''', (filial,)):
        modo, cotacao = moedas.get(_codigo(moeda), (None, None))
        _, acrescimo = marcas.get(_codigo(marca), (None, None))
        valor = _preco_pela_lista(_decimal(custo), _decimal(margem), tipo, modo, cotacao, acrescimo, casas, empresa_id)
        if valor is not None and (produto not in vendas or valor > vendas[produto]):
            vendas[produto] = valor
    return vendas


def _linhas_filial(db, empresa, filial, corte, refs):
    filiais = {int(f): (identificador, nome) for f, identificador, nome, _, _ in refs['empresas']}
    identificador, nome = filiais[filial]
    if identificador and _codigo(identificador) in ('dinamar', 'megaremi', 'dinatec'):
        raise RelatorioVencido('A filial passou a usar outra regra de custo de fornecedor')
    marcas = {_codigo(id): (nome, _decimal(acrescimo)) for id, nome, acrescimo in refs['marcas']}
    filial_custo = {int(f): int(principal) for f, principal in refs['empresas_custo_medio']}.get(filial, filial) or filial
    posteriores = saldo_posterior(db, filial, corte)
    produtos = db.execute('''SELECT P.produto,P.descricao,P.fabricante,P.original,P.marca,P.unidade,S.produto,S.atual
        FROM produtos P LEFT JOIN saldos S ON S.produto=P.produto AND S.filial=? ORDER BY P.produto''', (filial,)).fetchall()
    saldos = {produto: (_decimal(atual) or ZERO) - posteriores.get(produto, ZERO)
              for produto, *_, vinculo, atual in produtos if vinculo is None or atual is not None}
    custos = custos_historicos(db, filial, filial_custo, corte, [p for p, saldo in saldos.items() if saldo])
    precos = _precos(db, filial, identificador, marcas, refs)
    for produto, descricao, fabricante, original, marca, unidade, _, _ in produtos:
        yield dict(CodEmpresa_bi=int(empresa), empresa_codigo=filial, empresa_estoque=filial,
                   empresa_nome=nome.strip() if nome is not None else None,
                   cod_produto=produto, descricao=descricao, numero_fabricante=fabricante, numero_original=original,
                   marca=marcas.get(_codigo(marca), (None, None))[0], unidade=unidade, data_estoque=corte,
                   preco_venda_unitario=precos.get(produto, ZERO),
                   **valores_retroativos(saldos.get(produto), *custos.get(produto, ())))


def estado_retroativo(db, empresa, instante):
    estado = db.execute('''SELECT M.identidade,M.watermark,M.origem FROM captura M
        JOIN captura_catalogo C ON C.id=M.id AND C.empresa=M.empresa AND C.origem=M.origem AND C.watermark=M.watermark
        JOIN conciliacao K ON K.id=M.id AND K.watermark=M.watermark
        WHERE M.empresa=? AND M.proximo=M.fim AND C.concluido=1''', (empresa,)).fetchone()
    if not estado:
        raise RelatorioVencido('O Estoque Retroativo ainda não foi reconciliado')
    identidade, versao, origem_iso = estado
    origem = datetime.fromisoformat(origem_iso)
    if not 0 <= (instante - origem).total_seconds() < VALIDADE.total_seconds():
        raise RelatorioVencido('O Estoque Retroativo venceu')
    if db.execute('SELECT 1 FROM produtos WHERE tipo_lote=1 AND lote_unitario=1 LIMIT 1').fetchone():
        raise RelatorioVencido('A origem passou a ter produtos de lote unitário')
    return origem, f'{identidade}:{versao}'


def consultar(diretorio, empresa, dia, filial=None, *, instante=None):
    escopo = ESCOPOS.get(empresa)
    if not escopo or (filial is not None and filial not in escopo.filiais) or type(dia) is not date or dia.year < 1753:
        raise ValueError('Data ou filial fora do escopo de Estoque Retroativo')
    instante = instante or datetime.now(timezone.utc)
    arquivo = (diretorio / f'movimentos-{empresa}.sqlite').resolve()
    try:
        with closing(sqlite3.connect(arquivo.as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
            db.execute('BEGIN')
            origem, versao = estado_retroativo(db, empresa, instante)
            refs = {tabela: json.loads(registros) for tabela, registros in db.execute('SELECT * FROM dimensoes')}
            corte = datetime.combine(dia, time.min)
            dados = [linha for f in (escopo.filiais if filial is None else (filial,))
                     for linha in _linhas_filial(db, empresa, f, corte, refs)]
    except (sqlite3.Error, KeyError) as erro:
        raise RelatorioVencido('A réplica de Estoque Retroativo está indisponível') from erro
    return {'dados': dados, 'origem': origem, 'versao': versao}
