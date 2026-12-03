from contextlib import closing
from datetime import date, datetime, timezone
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import MagicMock, patch

from pymssql import OperationalError

from carregar_vendas_perdidas import carregar, ler_lote


class CapturaVendasPerdidasTest(unittest.TestCase):
    def test_acumula_meia_noite_apenas_no_lote_que_inicia_na_data(self):
        cursor = MagicMock()
        cursor.description = [('Empresa',), ('Pedido.Data',)]
        cursor.fetchmany.side_effect = [
            [(1, datetime(2026, 11, 26, 11)), (1, datetime(2026, 11, 27))], [],
        ]
        linhas = ler_lote(cursor, 'SELECT', 1, date(2026, 11, 26), date(2026, 11, 27))
        self.assertEqual([data for data, _ in linhas], ['2026-11-26T11:00:00'])
        cursor.fetchmany.side_effect = [[(0, datetime(2026, 11, 26, 11))], []]
        with self.assertRaises(ValueError):
            ler_lote(cursor, 'SELECT', 1, date(2026, 11, 26), date(2026, 11, 27))

    def test_retoma_depois_da_queda_e_registra_cada_periodo_uma_vez(self):
        inicio, fim = date(2026, 11, 26), date(2026, 11, 28)
        origem = datetime(2026, 12, 2, tzinfo=timezone.utc)
        conectar = MagicMock(side_effect=[OperationalError(20002, 'túnel'), MagicMock(), MagicMock()])
        with TemporaryDirectory() as diretorio:
            arquivo = Path(diretorio) / 'perdas.sqlite'
            with (patch('carregar_vendas_perdidas.fonte', return_value=('origem', 123, origem, 'SELECT')),
                  patch('carregar_vendas_perdidas.ler_lote',
                        side_effect=[[('2026-11-26T10:00:00', '{}')], []]),
                  patch('carregar_vendas_perdidas.sleep') as esperar):
                carregar(arquivo, '1004', inicio, fim, conectar, dias=1)
                carregar(arquivo, '1004', inicio, fim, conectar, dias=1)
                self.assertEqual(conectar.call_count, 3)
                self.assertEqual([chamada.args for chamada in esperar.call_args_list], [(8,), (8,)])
            with closing(sqlite3.connect(arquivo)) as db:
                self.assertEqual(db.execute('SELECT proximo,watermark,carregado FROM estado').fetchone(),
                                 ('2026-11-28', 123, 1))
                self.assertEqual(db.execute('SELECT lote,ordem FROM perdas').fetchall(), [('2026-11-26', 0)])
