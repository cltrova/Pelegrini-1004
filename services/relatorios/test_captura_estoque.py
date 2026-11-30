from contextlib import closing
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from captura_estoque import CapturaEstoque
from carregar_estoque import DEPENDENCIAS, iniciar_leitura
from sincronizar_estoque_movimentos import sincronizar_movimentos


def movimento(numero, *, empresa=2, filial=2, produto=123, grupo=10001, operacao=61, tipo=2):
    return (empresa, numero, filial, produto, datetime(2026, 11, 1), operacao, tipo,
            Decimal('1.250'), Decimal('10.50'), Decimal('4.1250'), grupo)


def saldo(filial, produto):
    return (filial, produto, f'Produto {produto}', 'M1', 10001, Decimal('10.000'),
            Decimal('4.1250'), 1, 'Marca', 'Grupo', f'Filial {filial}', 1)


class CapturaEstoqueTest(unittest.TestCase):
    def setUp(self):
        self.temp = self.enterContext(TemporaryDirectory())
        self.base = self.enterContext(closing(CapturaEstoque(Path(self.temp), '10041')))
        self.origem = datetime.now(timezone.utc)
        self.base.iniciar('banco-revisao', 10, self.origem, {2: (1, 20), 3: (None, None)})

    def test_lotes_vazios_e_retoma_apos_reabertura(self):
        self.assertEqual(self.base.gravar_lote(2, 1, 11, [movimento(1), movimento(3)]), 2)
        self.assertEqual(self.base.gravar_lote(2, 11, 21, []), 0)
        estado = self.base.estado()
        self.assertEqual(estado['lotes'], [(2, 21, 21), (3, 0, 0)])
        self.assertEqual(estado['total'], 2)
        self.base.close()
        with closing(CapturaEstoque(Path(self.temp), '10041')) as aberta:
            self.assertEqual(aberta.estado(), estado)

    def test_lote_fora_do_escopo_ou_interrompido_nao_avanca(self):
        estado = self.base.estado()
        with self.assertRaises(ValueError):
            self.base.gravar_lote(2, 1, 11, [movimento(1), movimento(2, filial=80)])
        self.assertEqual(self.base.estado(), estado)

        def interrompido():
            yield movimento(1)
            raise RuntimeError('leitura interrompida')
        with self.assertRaises(RuntimeError):
            self.base.gravar_lote(2, 1, 11, interrompido())
        self.assertEqual(self.base.estado(), estado)

    def test_nao_permite_pular_lote_nem_substituir_ancora(self):
        with self.assertRaises(ValueError):
            self.base.gravar_lote(2, 11, 21, [movimento(12)])
        with self.assertRaises(ValueError):
            self.base.iniciar('outra', 11, self.origem, {2: (1, 20), 3: (None, None)})
        self.assertEqual(self.base.estado()['total'], 0)

    def test_reconciliacao_atomica_trata_alteracoes_exclusoes_e_grupos(self):
        self.base.gravar_lote(2, 1, 21, [movimento(1), movimento(2), movimento(3, produto=456, grupo=10002)])
        anterior = self.base.estado()
        self.assertFalse(anterior['reconciliada'])
        self.assertEqual(self.base.produtos_dos_grupos({10001}), {123})
        self.base.aplicar(anterior, self.origem + timedelta(seconds=1), 11, {123}, {(2, 3), (2, 4)},
                          [movimento(1), movimento(5)], [movimento(4, produto=456, grupo=10002)])
        atual = self.base.estado()
        self.assertTrue(atual['reconciliada'])
        self.assertEqual((atual['watermark'], atual['total']), (11, 3))
        self.assertEqual(self.base._db.execute('SELECT lancamento FROM movimentos ORDER BY lancamento').fetchall(),
                         [(1,), (4,), (5,)])
        with self.assertRaises(ValueError):
            self.base.aplicar(anterior, self.origem + timedelta(seconds=2), 12, set(), set(), [], [])
        self.assertEqual(self.base.estado(), atual)

    def test_reconciliacao_rejeita_forca_p_e_preserva_versao(self):
        self.base.gravar_lote(2, 1, 21, [movimento(1)])
        anterior = self.base.estado()
        with self.assertRaises(ValueError):
            self.base.aplicar(anterior, self.origem + timedelta(seconds=1), 11, {123}, set(),
                              [movimento(1, empresa=80)], [])
        self.assertEqual(self.base.estado(), anterior)

    def test_sincronizacao_remove_grupo_que_deixou_de_ser_permitido(self):
        self.base.gravar_lote(2, 1, 21, [movimento(1), movimento(3, produto=456, grupo=10002)])

        class Cursor:
            def execute(self, _sql): pass
            def close(self): pass
        class Conexao:
            def cursor(self): return Cursor()
            def close(self): pass

        alteradas = {'MovEstoque': [(2, 3), (2, 4)], 'Produtos': [], 'Grupos': [(10001,)]}
        with patch('sincronizar_estoque_movimentos.iniciar_leitura',
                   return_value=('banco-revisao', 11, self.origem + timedelta(seconds=1))), \
             patch('sincronizar_estoque_movimentos.alteracoes', return_value=alteradas), \
             patch('sincronizar_estoque_movimentos.produtos_permitidos_dos_grupos', return_value=[]), \
             patch('sincronizar_estoque_movimentos.movimentos_dos_produtos', return_value=[]) as reler_produtos, \
             patch('sincronizar_estoque_movimentos.movimentos_alterados',
                   return_value=[movimento(4, produto=456, grupo=10002)]):
            resultado = sincronizar_movimentos(self.base, Conexao)
        reler_produtos.assert_called_once()
        self.assertEqual(resultado['produtos'], 1)
        self.assertEqual(self.base._db.execute('SELECT lancamento FROM movimentos').fetchall(), [(4,)])
        self.assertEqual(self.base.estado()['watermark'], 11)

    def test_catalogo_retoma_por_produto_e_preserva_as_duas_filiais(self):
        self.base.gravar_lote(2, 1, 21, [movimento(1)])
        self.base.iniciar_catalogo('banco-revisao', 11, self.origem + timedelta(seconds=1))
        estado = self.base.estado_catalogo()
        self.base.gravar_saldos(estado, [saldo(2, 123), saldo(3, 123), saldo(2, 456), saldo(3, 456)])
        parcial = self.base.estado_catalogo()
        self.assertEqual(parcial['ultimo'], 456)
        self.assertFalse(parcial['concluido'])
        self.assertEqual(self.base._db.execute('SELECT COUNT(*) FROM estoque_saldos').fetchone()[0], 4)
        with self.assertRaises(ValueError):
            self.base.gravar_saldos(parcial, [saldo(2, 789)])
        self.assertEqual(self.base.estado_catalogo(), parcial)
        self.base.gravar_saldos(parcial, [])
        self.assertTrue(self.base.estado_catalogo()['concluido'])

    def test_catalogo_nao_inicia_antes_da_captura_de_movimentos(self):
        with self.assertRaises(ValueError):
            self.base.iniciar_catalogo('banco-revisao', 11, self.origem + timedelta(seconds=1))

    def test_saldos_e_movimentos_publicam_a_mesma_versao_na_transacao(self):
        self.base.gravar_lote(2, 1, 21, [movimento(1), movimento(3, produto=456, grupo=10002)])
        self.base.iniciar_catalogo('banco-revisao', 11, self.origem + timedelta(seconds=1))
        self.base.gravar_saldos(self.base.estado_catalogo(),
                                [saldo(2, 123), saldo(3, 123), saldo(2, 456), saldo(3, 456)])
        self.base.gravar_saldos(self.base.estado_catalogo(), [])
        anterior, catalogo = self.base.estado(), self.base.estado_catalogo()
        alterados = [saldo(2, 123), saldo(3, 123), saldo(2, 789), saldo(3, 789)]
        self.base.aplicar(anterior, self.origem + timedelta(seconds=2), 12, {456}, set(), [], [],
                          catalogo=catalogo, produtos_saldo={123, 456, 789}, linhas_saldo=alterados,
                          marcas={'M1': 'Marca Nova'}, filiais={2: 'Chevrolet', 3: 'Outra'},
                          operacoes_venda={61, 62}, linhas_ultimas=[])
        atual, cat_atual = self.base.estado(), self.base.estado_catalogo()
        self.assertEqual((atual['watermark'], cat_atual['watermark']), (12, 12))
        self.assertEqual(atual['origem'], cat_atual['origem'])
        self.assertEqual(self.base._db.execute('SELECT produto,marca FROM estoque_produtos ORDER BY produto').fetchall(),
                         [(123, 'Marca Nova'), (789, 'Marca Nova')])
        self.assertEqual(self.base._db.execute('SELECT lancamento FROM movimentos').fetchall(), [(1,)])
        self.assertEqual(self.base._db.execute('SELECT codigo FROM estoque_operacoes ORDER BY codigo').fetchall(),
                         [(61,), (62,)])
        with self.assertRaises(ValueError):
            self.base.aplicar(atual, self.origem + timedelta(seconds=3), 13, set(), set(), [], [],
                              catalogo=cat_atual, produtos_saldo={123}, linhas_saldo=[saldo(2, 123)],
                              marcas={}, filiais={2: 'Chevrolet', 3: 'Outra'}, operacoes_venda={61})
        self.assertEqual(self.base.estado(), atual)
        self.assertEqual(self.base._db.execute('SELECT codigo FROM estoque_operacoes ORDER BY codigo').fetchall(),
                         [(61,), (62,)])

    def test_sincronizacao_atualiza_saldo_marca_e_movimento_juntos(self):
        self.base.gravar_lote(2, 1, 21, [movimento(1), movimento(3, produto=456)])
        self.base.iniciar_catalogo('banco-revisao', 11, self.origem + timedelta(seconds=1))
        self.base.gravar_saldos(self.base.estado_catalogo(), [saldo(2, 123), saldo(3, 123)])
        self.base.gravar_saldos(self.base.estado_catalogo(), [])

        class Cursor:
            def execute(self, _sql): pass
            def close(self): pass
        class Conexao:
            def cursor(self): return Cursor()
            def close(self): pass
        changes = {'MovEstoque': [(2, 3)], 'Produtos': [], 'Grupos': [],
                   'EstoqueProduto': [(123, 2)], 'ItemListaPreco': [], 'Marcas': [('M1',)], 'Empresas': []}
        with patch('sincronizar_estoque_movimentos.iniciar_leitura',
                   return_value=('banco-revisao', 12, self.origem + timedelta(seconds=2))), \
             patch('sincronizar_estoque_movimentos.alteracoes', return_value=changes), \
             patch('sincronizar_estoque_movimentos.movimentos_alterados', return_value=[]), \
             patch('sincronizar_estoque_movimentos.validar_view_custos'), \
             patch('sincronizar_estoque_movimentos.filiais_confirmadas', return_value={2: 'CCH', 3: 'CCH 3'}), \
             patch('sincronizar_estoque_movimentos.operacoes_venda', return_value={61, 62}), \
             patch('sincronizar_estoque_movimentos.movimentos_ultimas_adicionais',
                   return_value=[movimento(7, operacao=14)]), \
             patch('sincronizar_estoque_movimentos.saldos_dos_produtos', return_value=[saldo(2, 123), saldo(3, 123)]), \
             patch('sincronizar_estoque_movimentos.nomes_marcas', return_value={'M1': 'Nova'}):
            sincronizar_movimentos(self.base, Conexao)
        self.assertEqual(self.base._db.execute('SELECT lancamento FROM movimentos ORDER BY lancamento').fetchall(), [(1,), (7,)])
        self.assertTrue(self.base.ultimas_vendas_completas())
        self.assertEqual(self.base._db.execute('SELECT marca FROM estoque_produtos').fetchone()[0], 'Nova')
        self.assertEqual(self.base._db.execute('SELECT codigo FROM estoque_operacoes ORDER BY codigo').fetchall(),
                         [(61,), (62,)])
        self.assertEqual(self.base.estado()['watermark'], self.base.estado_catalogo()['watermark'])


class CursorRsys:
    def __init__(self, banco='RSYS2003_CT', minimo=5):
        self.banco, self.minimo = banco, minimo
        self.sql = ''

    def execute(self, sql):
        self.sql = sql

    def fetchone(self):
        if 'database_recovery_status' in self.sql:
            return self.banco, datetime(2026, 11, 30), 20, 'guid', 'fork'
        return tuple(self.minimo for _ in DEPENDENCIAS)


class AncoraEstoqueTest(unittest.TestCase):
    def test_confirma_banco_versao_e_retencao_antes_de_continuar(self):
        identidade, versao, origem = iniciar_leitura(CursorRsys(), '1004')
        self.assertEqual(versao, 20)
        self.assertEqual(origem.tzinfo, timezone.utc)
        estado = {'identidade': identidade, 'watermark': 10}
        self.assertEqual(iniciar_leitura(CursorRsys(), '1004', estado)[1], 20)
        with self.assertRaises(ValueError):
            iniciar_leitura(CursorRsys(minimo=11), '1004', estado)
        with self.assertRaises(ValueError):
            iniciar_leitura(CursorRsys(banco='Outro'), '1004', estado)
        with self.assertRaises(ValueError):
            iniciar_leitura(CursorRsys(), '1004', estado | {'identidade': 'outro-banco'})


if __name__ == '__main__':
    unittest.main()
