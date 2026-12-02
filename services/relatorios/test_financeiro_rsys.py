from datetime import datetime
from decimal import Decimal
import unittest
from unittest.mock import Mock

from financeiro_rsys import alteracoes, contas, lancamentos


class FinanceiroRsysTest(unittest.TestCase):
    def test_lote_restringe_filial_e_retoma_todas_as_partes_da_chave(self):
        cursor = Mock()
        cursor.fetchall.return_value = [(Decimal(2), '2015', 1, 8, 3, 'D', 860, 12,
                                           datetime(2025, 11, 21, 15, 10), 0, Decimal('1234.29'))]
        anterior = (1, 8, 3, 'D', 860, 11)
        resultado = lancamentos(cursor, '10041', 2, '2015', depois=anterior, tamanho=15)
        sql, params = cursor.execute.call_args.args
        self.assertIn('TOP (15)', sql)
        self.assertIn('WHERE Empresa=%s AND Periodo=CONVERT(varchar(20),%s)', sql)
        self.assertIn('CodContrapartida>%s', sql)
        self.assertEqual(sql.count('%s'), len(params))
        self.assertEqual(params[:2], (2, '2015'))
        self.assertEqual(resultado, [(1, 8, 3, 'D', 860, 12, '2025-11-21T15:10:00', 0, 123429)])

    def test_recusa_filial_estranha_na_consulta_e_na_resposta(self):
        cursor = Mock()
        with self.assertRaises(ValueError):
            contas(cursor, '10041', 80, '2015')
        cursor.execute.assert_not_called()
        cursor.fetchall.return_value = [(3, '2015', 1, 1, 1, 'C', 80, 0, None, 0, Decimal('0'))]
        with self.assertRaises(ValueError):
            lancamentos(cursor, '10041', 2, '2015')

    def test_rastreamento_distingue_uma_exclusao_de_um_registro_sem_valor(self):
        cursor = Mock()
        cursor.fetchall.return_value = [
            (2, '2015', 1, 2, 1, 'D', 50, 0, None, None, None, None),
            (2, '2015', 1, 3, 1, 'C', 60, 0, 2, None, 0, None),
        ]
        cursor.fetchone.return_value = 0,
        exclusoes, alterados, plano = alteracoes(cursor, '10041', 2, '2015', 12, 15)
        self.assertEqual(exclusoes, [(1, 2, 1, 'D', 50, 0)])
        self.assertEqual(alterados, [(1, 3, 1, 'C', 60, 0, None, 0, None)])
        self.assertIsNone(plano)
        self.assertEqual(cursor.execute.call_args_list[0].args[1], (12, 15, 2, '2015'))
