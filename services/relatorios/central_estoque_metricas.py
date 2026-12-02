"""Situação da Central calculada com os movimentos e custos já replicados."""
from datetime import timedelta

from estoque_rsys import ESCOPOS


def consumo_recente(db, empresa, hoje, *, consolidado=False):
    """Agrupa primeiro pela empresa do movimento, como a consulta da Central."""
    escopo = ESCOPOS[empresa]
    chave = 'produto' if consolidado else 'filial, produto'
    linhas = db.execute(f'''
        WITH agrupados AS (
            SELECT empresa,filial,produto,MAX(instante) ultima,
                SUM(CASE WHEN tipo=2 THEN ABS(COALESCE(quantidade,0)) ELSE 0 END) saida,
                SUM(CASE WHEN tipo=1 THEN ABS(COALESCE(quantidade,0)) ELSE 0 END) devolucao
            FROM movimentos
            WHERE instante >= ? AND instante < ?
                AND ((tipo=2 AND operacao IN (SELECT unnest(?::INTEGER[]))) OR
                     (tipo=1 AND operacao IN (SELECT unnest(?::INTEGER[]))))
            GROUP BY empresa,filial,produto
        ),
        ponderados AS (
            SELECT A.filial,A.produto,A.ultima,A.saida*GREATEST(COALESCE(S.principais,0),1) saida
            FROM agrupados A
            LEFT JOIN estoque_saldos S ON S.filial=A.empresa AND S.produto=A.produto
            WHERE A.saida<>0 OR A.devolucao<>0
        )
        SELECT {chave}, SUM(saida), MIN(CAST(ultima AS DATE))
        FROM ponderados GROUP BY {chave}
    ''', [hoje - timedelta(days=90), hoje + timedelta(days=1),
          list(escopo.saidas), list(escopo.devolucoes)]).fetchall()
    return {tuple(linha[:-2]): tuple(linha[-2:]) for linha in linhas}


def situacao(quantidade, consumo, hoje):
    if quantidade <= 0:
        return 'out'
    if consumo is None or consumo[0] <= 0:
        return 'available'
    saida, primeira_data = consumo
    dias = min(90, (hoje - primeira_data).days + 1)
    if dias <= 0:
        raise ValueError('Movimento da Central após a data de referência')
    if quantidade * dias < 15 * saida:
        return 'critical'
    if quantidade * dias < 30 * saida:
        return 'low'
    return 'available'
