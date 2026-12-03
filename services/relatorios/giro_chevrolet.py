"""Primeira página do Giro, sobre a mesma leitura incremental da Chevrolet."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from estoque_painel import _inicio_mes, origem_reconciliada
from historico import RelatorioVencido, VALIDADE


ORDENS = {'produto': 'LOWER(descricao)', 'valor_estoque': 'valor', 'total_vendas': 'vendas',
          'quantidade_estoque': 'qtd', 'cobertura_meses': 'COALESCE(cobertura,0)'}


def validar_filtros(filtros):
    if (not isinstance(filtros, dict) or set(filtros) - {'marcas','grupos','empresas','status','busca','ordem','dir','limite','offset'}
            or not isinstance(filtros.get('ordem','valor_estoque'),str) or filtros.get('ordem','valor_estoque') not in ORDENS
            or filtros.get('dir','desc') not in ('desc','asc')
            or type(filtros.get('limite',50)) is not int or not 1 <= filtros.get('limite',50) <= 500
            or type(filtros.get('offset',0)) is not int or not 0 <= filtros.get('offset',0) <= 2_147_483_647
            or not isinstance(filtros.get('busca',''),str) or len(filtros.get('busca',''))>160):
        raise ValueError('Filtro de giro inválido')
    for key in ('marcas','grupos','empresas','status'):
        lista = filtros.get(key, [])
        if not isinstance(lista,list) or len(lista)>64 or any(not isinstance(v,str) or len(v)>160 for v in lista):
            raise ValueError('Seleção de giro inválida')
    if set(filtros.get('status',[])) - {'atendendo','alerta','faltando','excesso'}:
        raise ValueError('Status de giro inválido')
    return filtros


def primeira_pagina(base, *, filtros=None, instante=None):
    if base.empresa != '10041':
        raise ValueError('Giro disponível exclusivamente para a Chevrolet')
    filtros = validar_filtros({} if filtros is None else filtros)
    instante = instante or datetime.now(timezone.utc)
    hoje = instante.astimezone(ZoneInfo('America/Sao_Paulo')).replace(tzinfo=None)
    with closing(base._db.cursor()) as db:
        db.begin()
        try:
            origem, versao = origem_reconciliada(db, instante)
            # A consulta da R18 agrupa por empresa de origem, filial do saldo e produto.
            db.execute('''CREATE TEMP TABLE giro_linhas AS
                WITH ultimas AS (
                    SELECT filial,produto,MAX(instante) ultima FROM movimentos
                    JOIN estoque_operacoes ON codigo=operacao WHERE tipo=2 GROUP BY filial,produto
                ), operacoes AS (
                    SELECT empresa,filial,produto,MAX(instante) instante,
                        SUM(CASE WHEN tipo=2 THEN ABS(COALESCE(quantidade,0)) ELSE 0 END) v,
                        SUM(CASE WHEN tipo=1 THEN ABS(COALESCE(quantidade,0)) ELSE 0 END) d,
                        SUM(CASE WHEN tipo=2 THEN ABS(COALESCE(quantidade,0)*COALESCE(custo,0)) ELSE 0 END) saida
                    FROM movimentos WHERE instante>=? AND instante<?
                      AND ((tipo=2 AND operacao IN (61,62,6,394,125,3)) OR (tipo=1 AND operacao IN (92,77,78)))
                    GROUP BY empresa,filial,produto
                ), movimentos_giro AS (
                    SELECT A.filial,A.produto,SUM((v-d)*GREATEST(V.principais,1)) vendas,
                        SUM(saida*GREATEST(V.principais,1)) saida,
                        MAX(instante) FILTER (WHERE v>d) ultima,
                        FIRST(CASE WHEN V.principais>0 THEN V.custo ELSE 0 END
                            ORDER BY instante DESC,A.empresa) custo
                    FROM operacoes A JOIN estoque_saldos V ON V.filial=A.empresa AND V.produto=A.produto
                    WHERE v<>0 OR d<>0 GROUP BY A.filial,A.produto
                ), saldos AS (
                    SELECT S.filial,P.produto,P.descricao,P.marca,P.nome_grupo,F.nome,
                        CAST(S.quantidade * CASE WHEN P.elegivel THEN GREATEST(S.principais,1) ELSE 1 END AS DOUBLE) qtd,
                        CAST(S.quantidade * CASE WHEN P.elegivel THEN S.principais*S.custo ELSE M.custo END AS DOUBLE) valor,
                        CAST(COALESCE(M.vendas,0) AS DOUBLE) vendas,
                        CAST(COALESCE(M.saida,0) AS DOUBLE) saida,
                        GREATEST(CASE WHEN P.elegivel THEN U.ultima END,M.ultima) ultima
                    FROM estoque_saldos S JOIN estoque_produtos P USING(produto)
                    JOIN estoque_filiais F ON F.filial=S.filial
                    LEFT JOIN movimentos_giro M ON M.filial=S.filial AND M.produto=S.produto
                    LEFT JOIN ultimas U ON U.filial=S.filial AND U.produto=S.produto
                    WHERE S.filial IN (2,3) AND (P.elegivel OR M.produto IS NOT NULL)
                      AND COALESCE(P.marca,'') NOT ILIKE '%AGRALE%'
                )
                SELECT *, CASE WHEN qtd=0 THEN 'faltando'
                    WHEN vendas=0 THEN CASE WHEN qtd>0 THEN 'excesso' ELSE 'faltando' END
                    WHEN qtd/(vendas/3)<1 THEN 'faltando' WHEN qtd/(vendas/3)<2 THEN 'alerta'
                    WHEN qtd/(vendas/3)>6 THEN 'excesso' ELSE 'atendendo' END status,
                    CASE WHEN vendas>0 THEN qtd/(vendas/3) END cobertura,
                    GREATEST(0,FLOOR(epoch(?::TIMESTAMP-ultima)/86400))::INTEGER dias
                FROM saldos''', [_inicio_mes(hoje, 3), hoje.replace(hour=0, minute=0, second=0, microsecond=0)+timedelta(days=1), hoje])
            criterios, args = [], []
            for key, col in [('marcas','marca'),('grupos','nome_grupo'),('empresas','nome')]:
                if filtros.get(key):
                    criterios.append(f"COALESCE({col},'') IN (SELECT unnest(?::VARCHAR[]))")
                    args.append(filtros[key])
            if filtros.get('busca'):
                criterios.append("(contains(lower(descricao),lower(?)) OR contains(lower(marca),lower(?)))")
                args.extend([filtros['busca']]*2)
            where = ' WHERE ' + ' AND '.join(criterios) if criterios else ''
            stats = db.execute("""SELECT status,COUNT(*),SUM(CASE WHEN qtd>0 AND
                (status='excesso' OR (ultima IS NOT NULL AND dias>90)) THEN valor ELSE 0 END),
                SUM(cobertura),COUNT(cobertura) FROM giro_linhas""" + where + " GROUP BY status", args).fetchall()
            counts = dict.fromkeys(('atendendo','alerta','faltando','excesso'),0)
            capital = cobertura = 0.0
            conhecidos = 0
            for status, total, valor, soma, numero in stats:
                counts[status] = total
                capital += valor or 0
                cobertura += soma or 0
                conhecidos += numero
            selecionados = filtros.get('status',[])
            total = sum(counts[s] for s in set(selecionados)) if selecionados else sum(counts.values())
            if selecionados:
                where += (' AND ' if where else ' WHERE ') + 'status IN (SELECT unnest(?::VARCHAR[]))'
                args.append(selecionados)
            ordem = ORDENS[filtros.get('ordem','valor_estoque')]
            direcao = 'DESC' if filtros.get('dir','desc') == 'desc' else 'ASC'
            limite = filtros.get('limite',50)
            offset = min(filtros.get('offset',0), ((max(total,1)-1)//limite)*limite)
            cursor = db.execute('''SELECT 10041 cod_empresa_bi,filial cod_empresa,produto cod_produto,
                COALESCE(descricao,'') produto,COALESCE(marca,'') marca,COALESCE(nome_grupo,'') grupo,nome empresa,
                qtd quantidade_estoque,valor valor_estoque,vendas total_vendas,0 total_compras,
                CASE WHEN qtd>0 THEN vendas/qtd ELSE 0 END giro,status,
                CASE WHEN ultima IS NOT NULL THEN dias END dias_sem_venda,CAST(ultima AS VARCHAR) ultima_venda,
                saida total_saida_venda,0 total_entrada_compra,0 total_saida_transferencia,
                0 total_entrada_transferencia,cobertura cobertura_meses
                FROM giro_linhas''' + where + f' ORDER BY {ordem} {direcao},valor DESC,cod_produto,filial LIMIT ? OFFSET ?',
                [*args,limite,offset])
            cols = [col[0] for col in cursor.description]
            linhas = [dict(zip(cols,row)) for row in cursor.fetchall()]
            opcoes = {key: [r[0] for r in db.execute(f'SELECT DISTINCT {col} FROM giro_linhas WHERE {col} IS NOT NULL ORDER BY 1').fetchall()]
                      for key,col in [('marcas','marca'),('grupos','nome_grupo')]}
            db.commit()
        except Exception:
            db.rollback()
            raise
    if datetime.now(timezone.utc)-origem >= VALIDADE:
        raise RelatorioVencido('Consulta de giro vencida')
    return {'origem':origem,'versao':versao,'dados':{'cod_empresa_bi':10041,'cod_empresas':[2,3],
            'itens':linhas,'total':total,'offset':offset,'opcoes':opcoes,
            'resumo':{'counts':counts,'idleCapital':capital,'knownCoverageCount':conhecidos,
                      'averageKnownCoverageMonths':cobertura/conhecidos if conhecidos else 0}}}
