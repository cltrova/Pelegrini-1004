from datetime import date, datetime
from decimal import Decimal
import unittest
from unittest.mock import Mock

from comissoes_apuracao import apurar, totalizar_por_dia
from comissoes_rsys import vendas


D = Decimal


class ComissoesApuracaoTest(unittest.TestCase):
    def test_totaliza_com_st_devolucao_e_arredondamento_sql(self):
        instante = datetime(2026, 12, 2, 17)
        compra = (2, 111, instante, 10, 62, D('103.07'), D('4.00'), D('6.00'), D('1.00'), D('4.40'),
                  D('70.2345'), D('1.0000'), D('2.37'), 13)
        devolucao = (2, 1, 75, instante, 10, 77, D('10'), D('1'), D('0.50'))
        totais = totalizar_por_dia([compra, (*compra[:4], 99, *compra[5:])], [devolucao], {62: 0, 77: 1})
        meta = (2, 7, 'Dezembro', datetime(2026, 12, 1), datetime(2026, 12, 31), 3)
        metas = ([meta], [(2, 7, 10, 1, D('123.04'), D('20.00'))])
        dia = instante.date()
        nativo, = apurar('10041', dia, dia, totais, metas, {10: 'Teste'},
                         deduzir_devolucao=False, dias_uteis=2)
        self.assertEqual(nativo['FaturadoAteHoje'], D('100.07'))
        self.assertEqual(nativo['ValorTotalCusto'], D('71.2345'))
        self.assertEqual(nativo['MargemVenda'], D('28.819800'))
        self.assertEqual(nativo['PercentualMeta'], D('81.331200'))
        self.assertEqual(nativo['ObjetivoDiario'], D('41.01333333'))
        self.assertEqual(nativo['ObjetivoAteHoje'], D('82.02666666'))
        self.assertEqual(nativo['PMV'], D('13'))
        com_st, = apurar('10041', dia, dia, totais, metas, {}, calcula_st=True, exibir_margem=False)
        self.assertEqual(com_st['FaturadoAteHoje'], D('94.97'))
        self.assertEqual(com_st['BaseComissaoSemST'], D('91.07'))
        self.assertEqual(com_st['MargemVenda'], D('0'))
        self.assertIsNone(com_st['NomeVendedor'])

    def test_preserva_filtros_e_omite_metas_de_outra_empresa(self):
        dia = date(2026, 12, 2)
        ini, fim = datetime(2026, 12, 1), datetime(2026, 12, 31)
        metas = ([(2, 7, 'Dezembro', ini, fim, 20), (80, 7, 'Outra empresa', ini, fim, 20)],
                 [(2, 7, 10, 1, D('100'), D('15')), (2, 7, 11, 2, D('200'), D('20')),
                  (80, 7, 10, 1, D('1000'), D('20'))])
        unica, = apurar('10041', dia, dia, {}, metas, {}, cod_meta=7, vendedor_inicial=11, vendedor_final=11)
        self.assertEqual(unica['Vendedor'], 11)
        self.assertEqual(unica['AFaturar'], D('200'))
        self.assertEqual(len(apurar('10041', dia, dia, {}, metas, {})), 2)
        self.assertEqual(apurar('10041', dia, dia, {}, metas, {}, filial=3), [])
        cursor = Mock()
        with self.assertRaises(ValueError):
            vendas(cursor, '10041', 1, dia, date(2026, 12, 3))
        cursor.execute.assert_not_called()
