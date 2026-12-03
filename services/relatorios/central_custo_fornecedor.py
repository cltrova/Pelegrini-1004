"""Refaz a projeção de custo da ViewCustosProduto com preços já replicados."""
from collections import defaultdict
from contextlib import closing
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from itertools import groupby
import json
import sqlite3

from historico import VALIDADE


def _valor_custo(valor, tipo_moeda, cotacao, casas):
    if casas is None or valor is None:
        return Decimal(0)
    custo = Decimal(valor)
    if tipo_moeda != 1 and cotacao is not None:
        custo *= Decimal(cotacao)
    return custo.quantize(Decimal(1).scaleb(-casas), rounding=ROUND_HALF_UP)


def ler_custos(diretorio, empresa, identidade, versao, precisao):
    arquivo = (diretorio / f'movimentos-{empresa}.sqlite').resolve()
    with closing(sqlite3.connect(arquivo.as_uri() + '?mode=ro', uri=True, timeout=3)) as replica:
        replica.execute('BEGIN')
        estado = replica.execute('''SELECT C.identidade,C.origem FROM captura_catalogo C
            JOIN captura M ON C.id=M.id AND C.empresa=M.empresa AND C.watermark=M.watermark AND C.origem=M.origem
            JOIN conciliacao R ON R.id=M.id AND R.watermark=M.watermark
            WHERE C.empresa=? AND C.watermark=? AND C.concluido=1 AND M.proximo=M.fim''', (empresa, versao)).fetchone()
        if not estado or estado[0].rsplit(':', 1)[0] != identidade.rsplit(':', 1)[0]:
            raise ValueError('O catálogo de preços ainda não está na versão da Central')
        origem = datetime.fromisoformat(estado[1])
        idade = datetime.now(timezone.utc) - origem
        if not 0 <= idade.total_seconds() < VALIDADE.total_seconds():
            raise ValueError('O catálogo de preços venceu')
        moedas = replica.execute("SELECT registros FROM dimensoes WHERE tabela='moedas'").fetchone()
        if moedas is None:
            raise ValueError('As moedas do catálogo de preços ainda não estão disponíveis')
        referencias = {str(codigo).rstrip(): (int(tipo) if tipo is not None else None, cotacao)
                       for codigo, tipo, cotacao in json.loads(moedas[0])}
        custos = defaultdict(list)
        filiais = tuple(sorted(precisao))
        marcas = ','.join('?' for _ in filiais)
        for filial, produto, moeda, valor in replica.execute(
                f'SELECT filial,produto,moeda,custo FROM precos WHERE filial IN ({marcas})', filiais):
            tipo, cotacao = referencias.get(str(moeda).rstrip(), (None, None))
            custos[filial, produto].append(_valor_custo(valor, tipo, cotacao, precisao[filial]))
    return custos


def gravar_custos(destino, precisao, custos, produtos_recalculados):
    filiais = tuple(sorted(precisao))
    marcas = ','.join('?' for _ in filiais)
    linhas = destino.execute(
        f'SELECT filial,produto,ordinal FROM itens WHERE filial IN ({marcas}) ORDER BY filial,produto,ordinal', filiais)
    atualizacoes = []
    for (filial, produto), registros in groupby(linhas, key=lambda linha: linha[:2]):
        if produto in produtos_recalculados:
            continue
        ordinais = [ordinal for _, _, ordinal in registros]
        valores = sorted(custos.get((filial, produto), (Decimal(0),)))
        if len(valores) != len(ordinais):
            raise ValueError(f'O número de preços principais mudou no produto {produto}, filial {filial}')
        atualizacoes.extend((str(valor), produto, filial, ordinal)
                            for valor, ordinal in zip(valores, ordinais, strict=True))
    destino.executemany("""UPDATE itens SET registro=json_set(registro,'$.custo_fornecedor',?)
        WHERE produto=? AND filial=? AND ordinal=? AND json_extract(registro,'$.custo_fornecedor') IS NOT ?""",
        ((valor, produto, filial, ordinal, valor) for valor, produto, filial, ordinal in atualizacoes))
