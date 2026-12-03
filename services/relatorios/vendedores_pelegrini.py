"""Vendedores e regras de participação dos relatórios da Pelegrini."""

from functools import lru_cache
import unicodedata

from produtos_rsys import BLOCKED_NAMES, BLOCKED_SELLERS

VENDEDORES_RECEITA_CCH = ('8', '10', '11', '14', '20', '34', '47', '51', '59', '99', '512')

# The RSYS projection has only the principal seller. Use the same aliases and
# precedence as vendedores1004.ts for that field.
CCH = (
    ('999', 'BRUNO B', ('999',)), ('8', 'DARI', ('DARI',)),
    ('250', 'DAYVID', ('1032', 'DAYVID')), ('512', 'EDER', ('512',)),
    ('99', 'ELIANE', ('99',)), ('20', 'ELIELTON', ('20',)),
    ('87', 'EVALDO', ('87',)), ('34', 'FERNANDO M', ('45', 'FERNANDO M', 'FERNANDO M CCH')),
    ('14', 'MAGALHÃES', ('14',)), ('11', 'MARCIO', ('11',)),
    ('47', 'RAFAEL', ('85', 'RAFAEL', 'RAFAEL CCH')),
    ('10', 'XEXEU', ('XEXEU', 'XEXEU CCH')),
)

CODIGOS_FORCA_P = frozenset(map(str, BLOCKED_SELLERS))
NOMES_CHEVROLET = {codigo: nome for codigo, nome, _ in CCH}


def normalizar_nome(nome):
    return ''.join(c for c in unicodedata.normalize('NFD', nome or '').upper()
                   if not unicodedata.combining(c)).strip()


def vendedor_forca_p(codigo, nome):
    return codigo in CODIGOS_FORCA_P or any(termo in nome for termo in BLOCKED_NAMES)


@lru_cache(maxsize=1024)
def vendedor_chevrolet(codigo, nome):
    nome_normalizado = normalizar_nome(nome)
    if vendedor_forca_p(codigo, nome_normalizado):
        return None
    for canonico, nome_canonico, aliases in CCH:
        if any(codigo == alias or alias in nome_normalizado for alias in aliases):
            codigo, nome_normalizado = canonico, normalizar_nome(nome_canonico)
            break
    if codigo in VENDEDORES_RECEITA_CCH or ('ERLAN' in nome_normalizado and 'C.CH' in nome_normalizado) or (
        'WANDERSON' in nome_normalizado and 'LIGEI' in nome_normalizado
    ):
        return codigo if codigo and codigo != '0' else (nome or '').strip() or None
    return None
