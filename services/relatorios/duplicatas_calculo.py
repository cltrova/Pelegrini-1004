"""Regras de ViewDuplicatas e Calc_DataFluxo aplicadas na VPS."""
from datetime import datetime, timedelta


DATA_ZERO_RSYS = datetime(1900, 1, 1)
UM_DIA = timedelta(days=1)


def saldo_atual(valor, juros, desconto, recebido):
    if any(campo is None for campo in (valor, juros, desconto, recebido)):
        return None
    return valor + juros - desconto - recebido


def atraso(vencimento, pagamento, agora):
    if vencimento is None:
        return 0
    if pagamento in (None, DATA_ZERO_RSYS) and vencimento < agora:
        pagamento = agora
    return (pagamento.date() - vencimento.date()).days if pagamento is not None else 0


def data_fluxo(vencimento, tipo, dias_liberacao, feriados, *, primeiro_dia=7):
    if vencimento is None or vencimento.year == 9999:
        return vencimento
    restantes = max(0, int(dias_liberacao or 0)) if tipo == 2 else 0
    atual = vencimento
    while True:
        dia_sql = 1 + (atual.weekday() + 1 - primeiro_dia) % 7
        atual += timedelta(days={1: 1, 7: 2}.get(dia_sql, 0))
        if atual not in feriados:
            if restantes == 0:
                return atual
            restantes -= 1
        atual += UM_DIA
