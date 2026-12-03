from datetime import datetime
import json
import sqlite3
import unittest

from distribuidores_estoque import _catalogo, _cortes
from historico import RelatorioVencido


class DistribuidoresEstoqueTest(unittest.TestCase):
    def test_fechamentos_incluem_o_ultimo_instante_do_mes_e_limitam_mes_atual(self):
        agora = datetime(2024, 3, 2, 14, 55)
        self.assertEqual(list(_cortes('2024-01', agora)), [
            ('2024-01', datetime(2024, 1, 31, 23, 59, 59, 999999)),
            ('2024-02', datetime(2024, 2, 29, 23, 59, 59, 999999)),
            ('2024-03', agora),
        ])

    def test_catalogo_prioriza_grupo_e_exclui_outra_filial(self):
        with sqlite3.connect(':memory:') as db:
            db.execute('CREATE TABLE itens (produto INTEGER, filial INTEGER, registro TEXT)')
            db.executemany('INSERT INTO itens VALUES (?,?,?)', [
                (1, 1, json.dumps({'marca': 'MWM', 'grupo': 'Eaton caixas', 'cod_grupo_produto': 'E'})),
                (2, 1, json.dumps({'marca': 'ZF Brasil', 'grupo': 'Transmissões', 'cod_grupo_produto': 'Z'})),
                (3, 2, json.dumps({'marca': 'MIC', 'grupo': 'Outro grupo'})),
            ])
            self.assertEqual(_catalogo(db), {1: ('EATON', 'E', 'Eaton caixas'), 2: ('ZF', 'Z', 'Transmissões')})
            db.execute('INSERT INTO itens VALUES (?,?,?)',
                       (1, 1, json.dumps({'marca': 'MWM', 'grupo': 'Outro grupo'})))
            with self.assertRaises(RelatorioVencido):
                _catalogo(db)
