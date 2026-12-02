from datetime import datetime, timedelta
from decimal import Decimal as D
import sqlite3
import unittest

from carregar_estoque_retroativo import ESQUEMA, gravar_lote
from estoque_retroativo import EstoqueAtual, MovimentoCusto, MovimentoSaldo, Regras, calcular


DATA = datetime(2026, 11, 30)
AMANHA = DATA + timedelta(days=1)


class EstoqueRetroativoTest(unittest.TestCase):
    def test_reverte_movimentos_e_separa_as_fontes_de_custo(self):
        atual = EstoqueAtual(D('10.234'), None, None)
        movimentos = [
            MovimentoSaldo(DATA, 2, 1, D('25'), 0, 0),
            MovimentoSaldo(AMANHA, 2, 1, D('2'), 0, 0),
            MovimentoSaldo(AMANHA, 1, 1, D('1'), 0, 0),
            MovimentoSaldo(AMANHA, 2, 0, D('100'), 0, 0),
        ]
        custos = [
            MovimentoCusto(DATA, 12, 1, 0, 0, D('3.45675'), D(99), D(99), D(99), D(1), D(1), D(1), D(1)),
            MovimentoCusto(DATA, 11, 1, 0, 1, D(5), D('4.12875'), D(4), D(5), D('0.75'), D(0), D(0), D(1)),
            MovimentoCusto(AMANHA, 13, 1, 1, 1, D(99), D(99), D(99), D(99), D(1), D(1), D(1), D(99)),
        ]
        self.assertEqual(calcular(atual, movimentos, custos, DATA), {
            'saldo_estoque': D('11.23'), 'valor_unitario': D('3.4568'),
            'valor_custo_for_total': D('38.8199'), 'valor_custo_medio_total': D('46.3664'),
            'valor_ultimo_custo_total': D('33.6900'), 'valor_ultimo_custo_real_total': D('42.1125'),
        })

    def test_regras_de_pedidos_reservas_e_origem_da_filial(self):
        atual = EstoqueAtual(D(10), D(4), D(2))
        movimentos = [
            MovimentoSaldo(DATA, 1, 1, D(7), 0, None),
            MovimentoSaldo(DATA, 2, 1, D(3), 7, 0),
            MovimentoSaldo(DATA, 1, 1, D(9), None, 0),
            MovimentoSaldo(AMANHA, 1, 0, D(1), 0, None),
        ]
        regras = Regras(devolver_pedidos=True, incluir_entrada_reservada=True, incluir_saida_reservada=True)
        self.assertEqual(calcular(atual, movimentos, [], DATA, regras)['saldo_estoque'], D('14.00'))
        regras = Regras(devolver_pedidos=True, somente_empresa=True)
        self.assertEqual(calcular(atual, movimentos, [], DATA, regras)['saldo_estoque'], D('7.00'))

    def test_saldo_zero_original_e_saldo_zerado_por_arredondamento(self):
        self.assertTrue(all(valor is None for valor in calcular(EstoqueAtual(D(0), None, None), [], [], DATA).values()))
        self.assertTrue(all(valor is None for valor in calcular(EstoqueAtual(None, None, None), [], [], DATA).values()))
        calculado = calcular(EstoqueAtual(D('0.004'), None, None), [], [], DATA)
        self.assertEqual(calculado['saldo_estoque'], D('0.00'))
        self.assertEqual(calculado['valor_custo_for_total'], D('0.0000'))
        self.assertIsNone(calculado['valor_unitario'])

    def test_falha_no_lote_nao_avanca_marcador_e_preserva_as_duas_chaves_de_produto(self):
        destino = sqlite3.connect(':memory:')
        self.addCleanup(destino.close)
        destino.executescript(ESQUEMA)
        destino.execute("INSERT INTO captura VALUES (1,'10041','origem',5,'2026-12-01',0,20)")
        destino.commit()
        movimento = (2, 5, 3, 107, 108, DATA, 1, 1, D('2.175'), 0, 0, 1,
                     D('0.689123'), None, None, None, D('0.98765'), None, None, None)
        with self.assertRaises(sqlite3.IntegrityError):
            gravar_lote(destino, 0, 10, [movimento, movimento])
        self.assertEqual(destino.execute('SELECT proximo FROM captura').fetchone(), (0,))
        self.assertEqual(destino.execute('SELECT COUNT(*) FROM movimentos').fetchone(), (0,))
        gravar_lote(destino, 0, 10, [movimento, (3, *movimento[1:])])
        self.assertEqual(destino.execute('SELECT proximo FROM captura').fetchone(), (10,))
        self.assertEqual(destino.execute('SELECT SUM(empresa),produto_movimento,produto_custo,custo_fornecedor,fator '
                                         'FROM movimentos GROUP BY 2,3,4,5').fetchone(),
                         (5, 107, 108, '0.689123', '0.98765'))
