from contextlib import closing
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from captura_estoque import CapturaEstoque
from estoque_painel import consultar_visao_geral
from historico import RelatorioVencido


class VisaoGeralTest(unittest.TestCase):
    def setUp(self):
        self.temp = self.enterContext(TemporaryDirectory())
        self.base = self.enterContext(closing(CapturaEstoque(Path(self.temp), '1004')))
        self.origem = datetime.now(timezone.utc)
        self.agora = datetime(2026, 11, 30, 12)
        self.base.iniciar('banco', 1, self.origem - timedelta(seconds=3), {1: (1, 2)})
        self.base.gravar_lote(1, 1, 3, [
            (1, 1, 1, 10, datetime(2026, 11, 20), 61, 2,
             Decimal('5.000'), Decimal('80.00'), Decimal('4.0000'), 10001),
            # A devolução pertence ao mesmo grupo de movimentos, inclusive em outro mês.
            (1, 2, 1, 10, datetime(2026, 10, 15), 78, 1,
             Decimal('1.000'), Decimal('10.00'), Decimal('4.0000'), 10001),
        ])
        self.base.iniciar_catalogo('banco', 2, self.origem - timedelta(seconds=2))
        self.base.gravar_saldos(self.base.estado_catalogo(), [
            (1, 10, 'Produto X', 'M1', 10001, Decimal('10.000'), Decimal('10.0000'), 1,
             'Marca', 'Grupo', 'Filial', 1),
            (1, 11, 'Produto Y', 'M2', 10001, Decimal('0.000'), Decimal('0.0000'), 1,
             'Outra', 'Grupo', 'Filial', 1),
        ])
        self.base.gravar_saldos(self.base.estado_catalogo(), [])
        self.base.aplicar(self.base.estado(), self.origem - timedelta(seconds=1), 3, set(), set(), [], [],
                          catalogo=self.base.estado_catalogo(), marcas={}, filiais={1: 'Filial'},
                          operacoes_venda={61, 62}, linhas_ultimas=[])

    def test_resumo_reproduz_valores_datas_e_devolucao(self):
        resultado = consultar_visao_geral(self.base, 3, agora=self.agora, instante=self.origem)
        dados, resumo = resultado['dados'], resultado['dados']['summary']
        self.assertEqual((resumo['totalProducts'], resumo['withStock'], resumo['out']), (2, 1, 1))
        self.assertEqual((resumo['totalValue'], resumo['sales'], resumo['movements']), (100.0, 4.0, 4.0))
        self.assertEqual(resumo['months'][1]['vendas'], 0)
        self.assertEqual((resumo['months'][2]['vendas'], resumo['months'][2]['valor']), (4.0, 70.0))
        self.assertEqual(resumo['averageCoverage'], 7.5)
        self.assertEqual(dados['options'], {'brands': ['Marca', 'Outra'], 'groups': ['Grupo'], 'branches': ['Filial']})
        self.assertEqual(dados['topValue'][0]['produto'], 'Produto X')
        self.assertEqual(dados['topValue'][0]['dias_sem_venda'], 10)
        self.assertEqual(dados['topRisk'][0]['produto'], 'Produto Y')
        self.assertEqual(dados['topExcess'][0]['produto'], 'Produto X')

    def test_historico_de_uma_filial_preserva_o_mes_da_venda_e_da_devolucao(self):
        dados = consultar_visao_geral(self.base, 0, cod_filial=1, agora=self.agora, instante=self.origem)['dados']
        self.assertEqual(dados['cod_empresas'], [1])
        self.assertEqual(dados['anos'], [2026])
        self.assertEqual([m['vendas'] for m in dados['summary']['months']], [-1, 5])
        self.assertEqual(dados['summary']['sales'], dados['summary']['movements'])
        for filial in (None, 2):
            with self.assertRaises(ValueError):
                consultar_visao_geral(self.base, 0, cod_filial=filial)

    def test_filtra_sem_alterar_opcoes_e_falha_se_fonte_vencer(self):
        resultado = consultar_visao_geral(self.base, 3, marca='Outra', agora=self.agora, instante=self.origem)
        self.assertEqual(resultado['dados']['summary']['totalProducts'], 1)
        self.assertEqual(resultado['dados']['options']['brands'], ['Marca', 'Outra'])
        with self.assertRaises(RelatorioVencido):
            consultar_visao_geral(self.base, 3, agora=self.agora, instante=self.origem + timedelta(seconds=60))


if __name__ == '__main__':
    unittest.main()
