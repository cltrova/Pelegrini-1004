"""Consulta os fechamentos e movimentos preparados de Distribuidores na VPS."""
import argparse
from calendar import monthrange
from collections import defaultdict
from contextlib import closing
from datetime import date, datetime, timezone
import json
from pathlib import Path
import sqlite3

from distribuidores_estoque import FUSO, MARCAS, _abrir, posicao_no_dia
from historico import RelatorioVencido, VALIDADE


def _linhas(db, inicio, fim, marcas, operacao_de, operacao_ate, transferencias, pedidos_abertos,
            imputar_transferencia_venda, parcial):
    db.row_factory = sqlite3.Row
    campo_custo = 'custo_x10000' if pedidos_abertos else 'custo_sem_pedidos_x10000'
    if parcial is not None:
        db.execute('CREATE TEMP TABLE fechamento AS SELECT * FROM posicoes.estoque_mensal WHERE 0')
        db.executemany('INSERT INTO fechamento VALUES (?,?,?,?,?,?)', parcial)
    posicoes = ('''SELECT * FROM posicoes.estoque_mensal WHERE mes <> substr(:fim,1,7)
                  UNION ALL SELECT * FROM fechamento''' if parcial is not None
                else 'SELECT * FROM posicoes.estoque_mensal')
    return db.execute(f'''WITH
        posicoes_periodo AS ({posicoes}),
        movimentos AS (
            SELECT substr(dia,1,7) mes,marca,cod_grupo,grupo,
                SUM(venda_x10000) vendas,SUM(devolucao_x10000) devolucoes,
                SUM(cmv_x10000) cmv,SUM(compra_x10000) compras,
                SUM(venda_prazo_base_x10000) venda_base,SUM(venda_prazo_dias_x10000) venda_dias,
                SUM(compra_prazo_base_x10000) compra_base,SUM(compra_prazo_dias_x10000) compra_dias
            FROM movimento_diario
            WHERE dia BETWEEN :inicio AND :fim AND marca IN (SELECT value FROM json_each(:marcas))
                AND (operacao BETWEEN :operacao_de AND :operacao_ate OR (:todas_operacoes AND operacao=-1))
                AND (transferencia=0 OR (:transferencias AND transferencia=1)
                    OR (:imputar_transferencia_venda AND transferencia=2))
            GROUP BY 1,2,3,4
        ), estoque AS (
            SELECT * FROM posicoes_periodo
            WHERE mes BETWEEN substr(:inicio,1,7) AND substr(:fim,1,7)
                AND marca IN (SELECT value FROM json_each(:marcas))
        ), chaves AS (
            SELECT mes,marca,cod_grupo,grupo FROM movimentos
            UNION SELECT mes,marca,cod_grupo,grupo FROM estoque
        ), grupos_estoque AS (
            SELECT DISTINCT marca,cod_grupo,grupo FROM posicoes.estoque_mensal
        ), meses_estoque AS (
            SELECT DISTINCT mes FROM posicoes_periodo
            WHERE mes BETWEEN substr(:inicio,1,7) AND substr(:fim,1,7)
        )
        SELECT K.*,
            CASE WHEN E.mes IS NOT NULL THEN E.{campo_custo}
                 WHEN G.marca IS NOT NULL AND S.mes IS NOT NULL THEN 0
                 ELSE NULL END AS estoque,
            coalesce(M.vendas,0) vendas,coalesce(M.devolucoes,0) devolucoes,
            coalesce(M.cmv,0) cmv,coalesce(M.compras,0) compras,
            M.venda_base,M.venda_dias,M.compra_base,M.compra_dias
        FROM chaves K LEFT JOIN movimentos M USING(mes,marca,cod_grupo,grupo)
            LEFT JOIN estoque E USING(mes,marca,cod_grupo,grupo)
            LEFT JOIN grupos_estoque G USING(marca,cod_grupo,grupo)
            LEFT JOIN meses_estoque S USING(mes)
        ORDER BY K.mes,K.marca,vendas DESC,K.cod_grupo,K.grupo''', {
        'inicio': inicio.isoformat(), 'fim': fim.isoformat(), 'marcas': json.dumps(marcas),
        'operacao_de': operacao_de, 'operacao_ate': operacao_ate,
        'todas_operacoes': (operacao_de, operacao_ate) == (0, 99999), 'transferencias': transferencias,
        'imputar_transferencia_venda': imputar_transferencia_venda,
    }).fetchall()


def _taxa(numerador, denominador, fator=1):
    if numerador is None or denominador is None or denominador <= 0:
        return None
    return numerador * fator / denominador


def _dias(mes, inicio, fim):
    primeiro = date.fromisoformat(mes + '-01')
    ultimo = primeiro.replace(day=monthrange(primeiro.year, primeiro.month)[1])
    return (min(fim, ultimo) - max(inicio, primeiro)).days + 1


def _indicadores(linhas, inicio, fim):
    por_marca = defaultdict(list)
    for linha in linhas:
        por_marca[linha['mes'], linha['marca']].append(linha)
    itens = []
    for (mes, marca), grupos in por_marca.items():
        total_vendas = sum(g['vendas'] for g in grupos)
        total_compras = sum(g['compras'] for g in grupos)
        total_estoque = sum(g['estoque'] or 0 for g in grupos)
        dias = _dias(mes, inicio, fim)
        acumulado = 0
        for grupo in grupos:
            estoque, compras, vendas, devolucoes, cmv = (
                grupo[chave] for chave in ('estoque', 'compras', 'vendas', 'devolucoes', 'cmv')
            )
            liquido = vendas - devolucoes
            acumulado += vendas
            itens.append({
                'mes': mes, 'marca': marca, 'cod_marca': '', 'cod_grupo': grupo['cod_grupo'],
                'grupo': grupo['grupo'], 'classe': None,
                'valor_estoque': _taxa(estoque, 10_000),
                'percentual_estoque': _taxa(estoque, total_estoque, 100),
                'duracao_estoque': _taxa(estoque, cmv, dias),
                'valor_vendas': vendas / 10_000,
                'percentual_vendas': _taxa(vendas, total_vendas, 100),
                'percentual_acumulado_vendas': _taxa(acumulado, total_vendas, 100),
                'margem_venda': _taxa(liquido - cmv, liquido, 100),
                'prazo_medio_venda': _taxa(grupo['venda_dias'], grupo['venda_base']),
                'valor_devolucoes': devolucoes / 10_000,
                'valor_compras': compras / 10_000,
                'percentual_compras': _taxa(compras, total_compras, 100),
                'prazo_medio_compra': _taxa(grupo['compra_dias'], grupo['compra_base']),
                'percentual_diferenca_compra_cmv': _taxa(compras - cmv, cmv, 100),
            })
    return itens


def consultar(estoque, movimentos, inicio, fim, *, marcas=MARCAS, operacao_de=0, operacao_ate=99999,
              transferencias=False, pedidos_abertos=True, imputar_transferencia_venda=False, instante=None,
              fontes_estoque=None):
    """Consulta fechamentos mensais e calcula o último fechamento quando a data é intermediária."""
    if (type(inicio) is not date or type(fim) is not date or inicio.year < 1753 or fim < inicio
            or len(set(marcas)) != len(marcas) or not marcas or set(marcas) - set(MARCAS)
            or type(operacao_de) is not int or type(operacao_ate) is not int
            or not 0 <= operacao_de <= operacao_ate <= 99999
            or any(type(opcao) is not bool for opcao in (transferencias, pedidos_abertos, imputar_transferencia_venda))):
        raise ValueError('Período ou filtros inválidos para Distribuidores')
    try:
        with closing(_abrir(movimentos)) as db:
            db.execute('ATTACH ? AS posicoes', (estoque.resolve().as_uri() + '?mode=ro',))
            db.execute('BEGIN')
            colunas = {coluna[1] for coluna in db.execute('PRAGMA posicoes.table_info(origem_estoque)')}
            campo_corte = 'corte' if 'corte' in colunas else 'NULL'
            posicao = db.execute(f'SELECT origem,versao,{campo_corte} FROM posicoes.origem_estoque').fetchone()
            movimento = db.execute('SELECT origem,versao FROM origem_movimentos').fetchone()
            if not posicao or not movimento:
                raise RelatorioVencido('Estoque ou movimentos de Distribuidores indisponíveis')
            origem_posicao = datetime.fromisoformat(posicao[0])
            origem = min(origem_posicao, datetime.fromisoformat(movimento[0]))
            if instante is not None and not 0 <= (instante - origem).total_seconds() < VALIDADE.total_seconds():
                raise RelatorioVencido('O relatório de Distribuidores venceu')
            ultima_posicao = datetime.fromisoformat(posicao[2]).date() if posicao[2] else origem_posicao.astimezone(FUSO).date()
            if fim > ultima_posicao:
                raise ValueError('A posição de estoque do último mês exige um fechamento preparado')
            parcial = None
            if fim.day != monthrange(fim.year, fim.month)[1] and fim != ultima_posicao:
                if fontes_estoque is None:
                    raise ValueError('A posição de estoque do último mês exige um fechamento preparado')
                parcial = posicao_no_dia(*fontes_estoque, fim, posicao[1], instante or datetime.now(timezone.utc))
            linhas = _linhas(db, inicio, fim, marcas, operacao_de, operacao_ate, transferencias,
                            pedidos_abertos, imputar_transferencia_venda, parcial)
    except sqlite3.Error as erro:
        raise RelatorioVencido('O relatório de Distribuidores não está disponível') from erro
    return {'dados': _indicadores(linhas, inicio, fim), 'origem': origem,
            'versao': f'{posicao[1]}:{movimento[1]}'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('estoque', type=Path)
    parser.add_argument('movimentos', type=Path)
    parser.add_argument('inicio', type=date.fromisoformat)
    parser.add_argument('fim', type=date.fromisoformat)
    args = parser.parse_args()
    resultado = consultar(args.estoque, args.movimentos, args.inicio, args.fim)
    print(json.dumps(resultado, ensure_ascii=False, separators=(',', ':'), default=str))
