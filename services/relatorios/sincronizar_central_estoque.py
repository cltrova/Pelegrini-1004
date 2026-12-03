"""Reconcilia o catálogo da Central com o Change Tracking, sem atender às telas."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3
from time import perf_counter, sleep

from carregar_central_estoque import aplicar_reconciliacao
from carregar_estoque import iniciar_leitura
from central_custo_fornecedor import ler_custos
from central_estoque_rsys import catalogo_dos_produtos, produtos_de_cadastro, produtos_de_movimentos
from estoque_rsys import ESCOPOS, alteracoes, filiais_confirmadas, validar_view_custos
from sincronizar_estoque_movimentos import lotes
from sincronizar_produtos import conectar


def produtos_afetados(destino, cursor, empresa, mudancas):
    produtos = {produto for produto, in mudancas['Produtos']}
    produtos.update(produto for tabela in ('EstoqueProduto', 'ItemListaPreco')
                    for produto, _ in mudancas[tabela])
    for chaves in lotes(mudancas['MovEstoque'], 200):
        produtos.update(produtos_de_movimentos(cursor, empresa, chaves))
        marcadores = ','.join(['(?,?)'] * len(chaves))
        params = tuple(valor for chave in chaves for valor in chave)
        produtos.update(produto for produto, in destino.execute(f'''
            WITH alterados(filial,lancamento) AS (VALUES {marcadores})
            SELECT R.produto FROM alterados A
            JOIN movimentos_referencia R ON R.filial=A.filial AND R.lancamento=A.lancamento
        ''', params))
    for tabela in ('Grupos', 'Linhas', 'Marcas', 'Moedas', 'Operacoes', 'ParamControle'):
        for chaves in lotes((codigo for codigo, in mudancas[tabela]), 200):
            produtos.update(produtos_de_cadastro(cursor, empresa, tabela, chaves))
    return produtos


def sincronizar(destino, empresa, conectar_banco, *, retroativo=None):
    inicio = perf_counter()
    estado = destino.execute('SELECT * FROM estado').fetchone()
    if not estado or estado[0] != empresa or not estado[5]:
        raise ValueError('A carga inicial da Central ainda não terminou')
    anterior = {'identidade': estado[1], 'watermark': estado[2]}
    precisao = None
    with closing(conectar_banco()) as con, closing(con.cursor()) as cur:
        identidade, versao, origem = iniciar_leitura(cur, empresa, anterior)
        validar_view_custos(cur)
        nomes = filiais_confirmadas(cur, empresa)
        mudancas = alteracoes(cur, empresa, anterior['watermark'], versao, central=True)
        if retroativo is not None and mudancas['ParamControle']:
            filiais = tuple(filial for filial, in mudancas['ParamControle'])
            precisao = dict.fromkeys(filiais)
            marcas = ','.join('%s' for _ in filiais)
            cur.execute(f'SELECT Empresa,QtdCasasCusto FROM dbo.ParamControle WHERE Empresa IN ({marcas})',
                        filiais)
            precisao.update((int(filial), int(casas) if casas is not None else None)
                            for filial, casas in cur.fetchall())
            # Na versão verificada da ViewCustosProduto, ParamControle só ajusta o custo do fornecedor.
            mudancas['ParamControle'] = []
        produtos = produtos_afetados(destino, cur, empresa, mudancas)
        linhas = []
        for numero, lote in enumerate(lotes(produtos, 100)):
            if numero:
                sleep(1)
            linhas.extend(catalogo_dos_produtos(cur, empresa, lote))
        cur.execute('ROLLBACK TRANSACTION')
    custos = None
    if precisao is not None:
        custos = (precisao, ler_custos(retroativo, empresa, identidade, versao, precisao))
    filiais_renomeadas = {filial: nomes[filial] for filial, in mudancas['Empresas']}
    capturados, registros = aplicar_reconciliacao(destino, empresa, estado, produtos, linhas,
                                                   versao, origem, filiais_renomeadas, custos=custos)
    return {'empresa': empresa, 'origem': origem.isoformat(), 'versao': versao, 'afetados': len(produtos),
            'capturados': capturados, 'registros': registros, 'ciclo_ms': round((perf_counter() - inicio) * 1000)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('empresa', choices=ESCOPOS)
    parser.add_argument('arquivo', type=Path)
    parser.add_argument('--sql', required=True, type=Path)
    parser.add_argument('--tunel', required=True, type=int)
    parser.add_argument('--estoque-retroativo-diretorio', type=Path)
    parser.add_argument('--se-carregado', action='store_true')
    args = parser.parse_args()
    if args.se_carregado and not args.arquivo.is_file():
        raise SystemExit(0)
    conexao = args.arquivo.resolve().as_uri() + '?mode=rw'
    with closing(sqlite3.connect(conexao, uri=True)) as db:
        if args.se_carregado:
            estado = db.execute('SELECT carregado FROM estado').fetchone()
            if not estado or not estado[0]:
                raise SystemExit(0)
        db.execute('PRAGMA journal_mode=WAL')
        print(sincronizar(db, args.empresa, lambda: conectar(args.sql, args.empresa, timeout=15,
                                                           porta_tunel=args.tunel),
                           retroativo=args.estoque_retroativo_diretorio), flush=True)
