from datetime import datetime
from decimal import Decimal
import unittest
from unittest.mock import Mock

from duplicatas_calculo import DATA_ZERO_RSYS, atraso, data_fluxo, saldo_atual
from duplicatas_rsys import CAMPOS_MOVIMENTO, CAMPOS_TITULO, alteracoes, documentos_vinculados, movimentos, titulos


class DuplicatasRsysTest(unittest.TestCase):
    def test_busca_pedido_na_nota_com_a_chave_completa_e_limite_de_parametros(self):
        cursor = Mock()
        cursor.fetchall.side_effect = [[(Decimal(2), Decimal(2), 1, 91, 12)], [(3, 2, 257, None, 0)]]
        chaves = [(2, 2, n) for n in range(1, 257)] + [(3, 2, 257), (2, 2, 1)]
        self.assertEqual(documentos_vinculados(cursor, '10041', chaves), {(2, 2, 1): (91, 12), (3, 2, 257): (None, 0)})
        cursor.execute.assert_called_once()
        cursor.nextset.assert_called_once_with()
        sql, parametros = cursor.execute.call_args.args
        self.assertEqual(len(parametros), 771)
        self.assertEqual(parametros[-3:], (3, 2, 257))
        self.assertEqual(sql.count('OPTION (MAXDOP 1)'), 2)
        self.assertIn('N.Empresa=D.Empresa AND N.TipoControle=D.TipoControle', sql)
        cursor.reset_mock()
        with self.assertRaises(ValueError):
            documentos_vinculados(cursor, '1004', [(2, 2, 1)])
        cursor.execute.assert_not_called()

    def test_recusa_envio_com_conjunto_de_notas_ausente(self):
        cursor = Mock()
        cursor.fetchall.return_value = []
        cursor.nextset.return_value = None

        with self.assertRaisesRegex(ValueError, 'incompleto'):
            documentos_vinculados(cursor, '1004', [(1, 2, n) for n in range(1, 258)])

    def test_retoma_titulos_com_os_tres_campos_da_chave(self):
        cursor = Mock()
        cursor.fetchall.return_value = [('DOC', 2, 2) + (None,) * (len(CAMPOS_TITULO) - 3)]
        self.assertEqual(titulos(cursor, '10041', depois=('DOC', 2, 1), tamanho=500),
                         cursor.fetchall.return_value)
        sql, params = cursor.execute.call_args.args
        self.assertIn('CodDuplicata=CONVERT(varchar(15),%s) AND Empresa=%s AND TipoDuplicata>%s', sql)
        self.assertEqual(sql.count('%s'), len(params))
        self.assertEqual(params[:2], (2, 3))

    def test_movimento_respeita_filial_do_titulo(self):
        cursor = Mock()
        cursor.fetchall.return_value = [(1, 2, 3, 4, 3) + (None,) * (len(CAMPOS_MOVIMENTO) - 5)]
        self.assertEqual(movimentos(cursor, '10041', depois=(1, 2, 3, 3)),
                         cursor.fetchall.return_value)
        sql, params = cursor.execute.call_args.args
        self.assertIn('WHERE EmpresaDuplicata IN (%s,%s)', sql)
        self.assertIn('NumOcorrencia>%s', sql)
        self.assertEqual(sql.count('%s'), len(params))
        with self.assertRaises(ValueError):
            movimentos(cursor, '1004')
        with self.assertRaises(ValueError):
            movimentos(cursor, '10041', tamanho=5001)

    def test_rastreamento_remove_movimento_que_mudou_de_filial_do_titulo(self):
        cursor = Mock()
        chave = (2, 1, 300, 2)
        outro = (2, 1, 300, 3)
        dados = (3,) + (None,) * (len(CAMPOS_MOVIMENTO) - 5)
        cursor.fetchall.side_effect = [[], [(*chave, None), (*outro, 2, *dados)]]
        resultado = alteracoes(cursor, '10041', 40, 43)
        self.assertEqual(resultado, {'Duplicatas': ([], []), 'MovDuplicata': ([chave], [outro + dados])})
        self.assertIn('AND R.EmpresaDuplicata IN (2,3)', cursor.execute.call_args.args[0])
        self.assertEqual(cursor.execute.call_args.args[1], (40, 43))


class DuplicatasCalculoTest(unittest.TestCase):
    def test_saldo_com_recebimento_parcial_e_valor_nulo(self):
        valor, juros, desconto, recebido = map(Decimal, ('100.01', '2.10', '5.01', '11.07'))
        self.assertEqual(saldo_atual(valor, juros, desconto, recebido), Decimal('86.03'))
        self.assertIsNone(saldo_atual(None, juros, desconto, recebido))

    def test_calendario_respeita_feriados_e_dias_de_liberacao(self):
        sexta = datetime(2026, 11, 27)
        segunda = datetime(2026, 11, 30)
        quarta = datetime(2026, 12, 2)
        self.assertEqual(data_fluxo(sexta, 2, 2, {segunda}), quarta)
        self.assertEqual(data_fluxo(sexta, 1, 2, {segunda}), sexta)
        self.assertEqual(data_fluxo(datetime(2026, 11, 28), 2, 0, {segunda}), datetime(2026, 12, 1))
        self.assertEqual(data_fluxo(datetime(9999, 12, 31), 2, 2, set()), datetime(9999, 12, 31))
        self.assertIsNone(data_fluxo(None, 2, 2, set()))

    def test_atraso_conta_viradas_de_dia_e_trata_data_zero_como_view(self):
        vencimento = datetime(2026, 12, 1, 23, 59)
        agora = datetime(2026, 12, 2, 0, 1)
        self.assertEqual(atraso(vencimento, DATA_ZERO_RSYS, agora), 1)
        self.assertEqual(atraso(vencimento, None, agora), 1)
        self.assertEqual(atraso(vencimento, agora, agora), 1)
        self.assertEqual(atraso(None, agora, agora), 0)
        self.assertLess(atraso(agora, DATA_ZERO_RSYS, vencimento), 0)
