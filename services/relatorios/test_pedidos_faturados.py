from datetime import datetime
from decimal import Decimal
import unittest

from pedidos_faturados import Linha, _margem, apurar


class PedidosFaturadosTest(unittest.TestCase):
    def test_margem_respeita_o_arredondamento_de_custo_e_a_divisao_do_rsys(self):
        self.assertEqual(_margem(Decimal('52.02'), Decimal('20.495')), Decimal('60.592000'))
        self.assertEqual(_margem(Decimal('173.00'), Decimal('311.009')), Decimal('-79.774500'))

    def test_preserva_nulos_descontos_meta_e_grupos_de_devolucao(self):
        dia = datetime(2026, 11, 27, 15, 14)
        linha = Linha(2,'Chevrolet',2,1,dia,10,7,'Cliente',None,None,None,11,'Vendedora',
                      1,Decimal(100),Decimal(2),Decimal('50'),None,Decimal(1),Decimal(2),
                      Decimal('5.1235'),Decimal(1),Decimal(2))
        venda = linha._replace(documento=2, data=dia.replace(day=28), numero_nf=2, substituicao=Decimal(5))
        retorno = linha._replace(tipo_nota=1, data=dia.replace(day=29))
        metas = {(2026,11): [(2,1,11,Decimal(20)), (2,2,12,Decimal(30))]}
        a, b, devolucao = apurar('10041', [linha, venda, retorno], metas)
        self.assertEqual({a['MetaVendedor'],b['MetaVendedor']}, {0,20})
        self.assertEqual(a['cod_empresa'], 2)
        self.assertEqual(a['data_pedido'], dia)
        self.assertEqual(a['data_faturamento'], venda.data)
        self.assertEqual(a['num_nf'], 2)
        self.assertEqual(a['valor_bruto'], 55)
        self.assertEqual(a['valor_desconto'], 6)
        self.assertEqual(a['valor_liquido'], 52)
        self.assertEqual(a['ValorVenda'], 105)
        self.assertEqual(a['ValorLiquidoFinal'], 99)
        self.assertEqual(a['valor_custo'], Decimal('20.496'))
        self.assertEqual(a['margem'], Decimal('60.576900'))
        self.assertEqual(devolucao['ValorDevolucao'], 47)
        self.assertEqual(devolucao['Valor_Real'], -47)
        self.assertEqual(devolucao['valor_liquido'], 0)

    def test_sem_movimento_preserva_o_registro_sem_valor(self):
        dia = datetime(2026, 11, 27)
        linha = Linha(1,'Transmissão',2,1,dia,None,7,None,None,None,None,None,None,
                      None,None,None,None,None,None,None,None,None,None)
        dados, = apurar('1004', [linha], {})
        self.assertIsNone(dados['valor_liquido'])
        self.assertIsNone(dados['ValorLiquidoFinal'])
        self.assertEqual(dados['valor_desconto'], 0)
