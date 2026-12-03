"""Códigos e aliases de vendedor usados nos relatórios da Chevrolet."""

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
