from contextlib import closing
from datetime import date
from decimal import Decimal
import unittest

import duckdb

from central_estoque_metricas import consumo_recente, situacao


class MetricasCentralTest(unittest.TestCase):
    def test_consumo_preserva_filial_multiplicidade_e_data_do_grupo(self):
        hoje = date(2026, 12, 2)
        with closing(duckdb.connect()) as db:
            db.execute('''
                CREATE TABLE movimentos(empresa INTEGER,filial INTEGER,produto INTEGER,instante TIMESTAMP,
                    tipo INTEGER,operacao INTEGER,quantidade DECIMAL(10,3));
                CREATE TABLE estoque_saldos(filial INTEGER,produto INTEGER,principais INTEGER);
                INSERT INTO estoque_saldos VALUES (2,10,2),(3,10,0);
                INSERT INTO movimentos VALUES
                    (2,2,10,'2026-11-15 12:00:00',2,61,4),
                    (2,2,10,'2026-11-29 12:00:00',1,92,1),
                    (3,3,10,'2026-11-17 12:00:00',2,62,3),
                    (3,3,10,'2026-12-02 12:00:00',2,14,60),
                    (3,3,10,'2026-12-03 12:00:00',2,62,60);
            ''')
            self.assertEqual(consumo_recente(db, '10041', hoje), {
                (2,10): (Decimal(8), date(2026, 11, 29)),
                (3,10): (Decimal(3), date(2026, 11, 17)),
            })
            self.assertEqual(consumo_recente(db, '10041', hoje, consolidado=True), {
                (10,): (Decimal(11), date(2026, 11, 17)),
            })

    def test_fronteiras_da_cobertura_da_central(self):
        hoje = date(2026, 12, 2)
        consumo = (Decimal(4), date(2026, 11, 29))
        self.assertEqual(situacao(0, consumo, hoje), 'out')
        self.assertEqual(situacao(14, consumo, hoje), 'critical')
        self.assertEqual(situacao(15, consumo, hoje), 'low')
        self.assertEqual(situacao(30, consumo, hoje), 'available')
        self.assertEqual(situacao(1, None, hoje), 'available')
