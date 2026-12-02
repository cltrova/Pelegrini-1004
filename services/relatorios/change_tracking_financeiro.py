"""Confere o rastreamento das chaves da captura contábil."""
from change_tracking_produtos import configurar
from financeiro_rsys import CHAVE_LANCAMENTO


CHAVES = {
    'ExercicioContabil': ('Empresa', 'Periodo'),
    'PlanoContas': ('Tradutor', 'Periodo', 'Empresa'),
    'LancamentosContabeis': ('Empresa', 'Periodo', *CHAVE_LANCAMENTO),
}


def configurar_financeiro(cursor, empresa, *, aplicar=False):
    return configurar(cursor, empresa, aplicar=aplicar, chaves=CHAVES)
