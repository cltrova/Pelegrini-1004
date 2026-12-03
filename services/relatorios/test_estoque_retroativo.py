from contextlib import closing
from datetime import datetime, timedelta, timezone
from decimal import Decimal as D
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from carregar_estoque_retroativo import ESQUEMA, ESQUEMA_CATALOGO, gravar_catalogo, gravar_dimensoes, gravar_lote
from estoque_retroativo import EstoqueAtual, MovimentoCusto, MovimentoSaldo, Regras, calcular, preco_venda
from estoque_retroativo_consulta import consultar
from estoque_retroativo_custos import preparar_custos
from estoque_retroativo_saldos import preparar_saldos, saldo_posterior
from giro_compras import consultar_compras, preparar_compras
from historico import RelatorioVencido
from sincronizar_estoque_retroativo import Catalogo, aplicar


DATA = datetime(2026, 11, 30)
AMANHA = DATA + timedelta(days=1)


class EstoqueRetroativoTest(unittest.TestCase):
    def test_compras_respeitam_a_operacao_filial_e_limites_de_data(self):
        diretorio = Path(self.enterContext(TemporaryDirectory()))
        db = self.enterContext(closing(sqlite3.connect(diretorio / 'movimentos-10041.sqlite')))
        db.executescript(ESQUEMA + ESQUEMA_CATALOGO)
        instante = DATA.replace(tzinfo=timezone.utc)
        with db:
            db.execute('INSERT INTO captura VALUES (1,?,?,?,?,?,?)', ('10041', 'movimento', 4, instante.isoformat(), 1, 12))
            db.execute('INSERT INTO captura_catalogo VALUES (1,?,?,?,?,?,1)', ('10041', 'catalogo', 4, instante.isoformat(), 107))
            db.execute('CREATE TABLE conciliacao(id INTEGER PRIMARY KEY,watermark INTEGER)')
            db.execute('INSERT INTO conciliacao VALUES(1,4)')
            gravar_dimensoes(db, {'tipos_operacoes': [(45, 0), (46, 3)]})

        def entrada(lancamento, filial, produto, operacao, data, quantidade):
            return (filial, lancamento, filial, produto, produto, data, 1, 1, D(quantidade),
                    0, 1, operacao, *([None] * 8))

        gravar_lote(db, 1, 12, [
            entrada(1, 2, 107, 45, DATA, '2.25'),
            entrada(2, 2, 107, 45, AMANHA, '70'),
            entrada(3, 2, 107, 46, DATA, '70'),
            entrada(4, 3, 107, 45, DATA, '70'),
        ])
        preparar_compras(db)
        preparar_compras(db)
        resultado, origem = consultar_compras(diretorio, '10041', [(2,107)], DATA, AMANHA, instante)
        self.assertEqual(origem, instante)
        self.assertEqual(resultado, [{'mes': '2026-11', 'compras': 2.25}])
        with db:
            db.execute('DELETE FROM movimentos WHERE lancamento=1')
        resultado, _ = consultar_compras(diretorio, '10041', [(2,107)], DATA, AMANHA, instante)
        self.assertEqual(resultado, [])

    def test_preco_da_lista_respeita_margem_moeda_e_regra_da_empresa(self):
        self.assertEqual(preco_venda(D(10), D('0.6'), 0, 1, D(9), D(10), 3, 'PELEGRINI'), D('18.3330'))
        self.assertEqual(preco_venda(D(12), D('1.25'), 1, 2, D('4.05'), D(5), 2, 'PELEGRINI'), D('63.7900'))
        self.assertEqual(preco_venda(D(12), D('1.25'), 1, 2, D('4.05'), D(5), 2, 'Ideal '), D('64.0000'))
        self.assertIsNone(preco_venda(D(12), D('1.25'), 1, 2, D('4.05'), D(5), None, 'PELEGRINI'))
        self.assertEqual(preco_venda(D(10), D('0.6'), 0, 0, D(0), None, 2, 'PELEGRINI'), D('0.0000'))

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

    def test_delta_substitui_e_exclui_pela_chave_completa_e_avanca_marcador_junto(self):
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.executescript(ESQUEMA)
        momento = DATA.replace(tzinfo=timezone.utc)
        estado = ('10041', 'origem', 5, momento.isoformat(), 20, 20)
        db.execute('INSERT INTO captura VALUES (1,?,?,?,?,?,?)', estado)
        db.commit()
        inicial = (2, 5, 3, 107, 108, DATA, 1, 1, D('2.175'), 0, 0, 1,
                   D('0.689123'), None, None, None, D('0.98765'), None, None, None)
        db.execute('UPDATE captura SET proximo=0')
        gravar_lote(db, 0, 20, [inicial, (3, *inicial[1:])])
        novo = (*inicial[:2], 2, 207, 208, *inicial[5:])
        lote = [(5, 2, *novo), (5, 3, *([None] * 20))]

        def incompleto():
            yield lote
            raise RuntimeError('Transporte interrompido')

        with self.assertRaises(RuntimeError):
            aplicar(db, estado, incompleto(), 6, momento)
        self.assertEqual(db.execute('SELECT watermark FROM captura').fetchone(), (5,))
        self.assertEqual(db.execute('SELECT empresa,produto_movimento FROM movimentos ORDER BY empresa').fetchall(),
                         [(2, 107), (3, 107)])
        self.assertEqual(aplicar(db, estado, [lote], 6, momento), (2, 1))
        self.assertEqual(db.execute('SELECT empresa,empresa_estoque,produto_movimento,produto_custo FROM movimentos').fetchall(),
                         [(2, 2, 207, 208)])
        self.assertEqual(db.execute('SELECT c.watermark,k.watermark FROM captura c JOIN conciliacao k ON c.id=k.id').fetchone(),
                         (6, 6))

    def test_catalogo_e_movimentos_confirmam_o_mesmo_snapshot(self):
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.executescript(ESQUEMA + ESQUEMA_CATALOGO)
        momento = DATA.replace(tzinfo=timezone.utc)
        movimentos = ('10041', 'movimentos', 6, momento.isoformat(), 10, 10)
        anterior = (1, '10041', 'catalogo', 5, momento.isoformat(), 2, 1)
        with db:
            db.execute('INSERT INTO captura VALUES (1,?,?,?,?,?,?)', movimentos)
            db.execute('INSERT INTO captura_catalogo VALUES (?,?,?,?,?,?,?)', anterior)
            gravar_catalogo(db, [(1, 'Item', None, None, None, None, 20, 0, 0)],
                            [(1, 2, D(3), None, None)], [(1, 2, 1, None, D(9), D(1))])
            gravar_dimensoes(db, {'operacoes': [(4, 0)]})
        pagina = ([(2, 'Novo', None, None, None, None, 25, 0, 0)],
                  [(2, 3, D(4), None, None)], [(2, 3, 1, None, D('3.25'), D(1))])
        catalogo = Catalogo(anterior, {'operacoes': [(4, 1)]}, [([1, 2], pagina)])

        def interrompido():
            yield []
            raise RuntimeError('Movimentos incompletos')

        with self.assertRaises(RuntimeError):
            aplicar(db, movimentos, interrompido(), 7, momento + timedelta(seconds=1), catalogo=catalogo)
        self.assertEqual(db.execute('SELECT watermark FROM captura_catalogo').fetchone(), (5,))
        self.assertEqual(db.execute('SELECT produto,filial,custo FROM precos').fetchall(), [(1, 2, '9')])
        self.assertEqual(db.execute('SELECT registros FROM dimensoes').fetchone(), ('[[4, 0]]',))
        aplicar(db, movimentos, [], 7, momento + timedelta(seconds=1), catalogo=catalogo)
        self.assertEqual(db.execute('SELECT produto,filial,custo FROM precos').fetchall(), [(2, 3, '3.25')])
        self.assertEqual(db.execute('SELECT registros FROM dimensoes').fetchone(), ('[[4, 1]]',))
        self.assertEqual(db.execute('''SELECT M.watermark,M.origem,C.watermark,C.origem
            FROM captura M JOIN captura_catalogo C ON C.id=M.id''').fetchone(),
                         (7, '2026-11-30T00:00:01+00:00', 7, '2026-11-30T00:00:01+00:00'))

    def test_acumulados_mensais_respeitam_a_meia_noite_e_corrigem_movimento_transferido(self):
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.executescript(ESQUEMA)
        instante = DATA.replace(tzinfo=timezone.utc)
        anterior = ('10041', 'origem', 5, instante.isoformat(), 20, 20)
        with db:
            db.execute('INSERT INTO captura VALUES (1,?,?,?,?,?,?)', (*anterior[:4], 0, anterior[5]))

        def movimento(id, filial, data, tipo, flag, quantidade):
            return (2, id, filial, 107, 200, data, tipo, flag, D(quantidade), 0, 0, 1,
                    *([None] * 8))

        gravar_lote(db, 0, 20, [movimento(1, 2, DATA, 1, 1, '1.002'),
                              movimento(2, 2, DATA + timedelta(seconds=1), 2, 1, '2.004'),
                              movimento(3, 2, AMANHA, 1, 1, '3.006'),
                              movimento(4, 2, AMANHA, 1, 0, '99.999')])
        preparar_saldos(db)
        preparar_saldos(db)
        self.assertEqual(saldo_posterior(db, 2, DATA), {107: D('1.002')})
        self.assertEqual(saldo_posterior(db, 2, AMANHA), {107: D(0)})
        self.assertEqual(saldo_posterior(db, 3, DATA), {})
        transferido = movimento(3, 3, AMANHA + timedelta(days=31), 1, 1, '3.006')
        apagar = (1, 2, *([None] * 20))
        aplicar(db, anterior, [[(3, 2, *transferido), apagar]], 6, instante)
        self.assertEqual(saldo_posterior(db, 2, DATA), {107: D('-2.004')})
        self.assertEqual(saldo_posterior(db, 2, AMANHA), {107: D(0)})
        self.assertEqual(saldo_posterior(db, 3, DATA), {107: D('3.006')})

    def test_consulta_so_usa_snapshot_conjunto_e_apura_custos_distintos(self):
        pasta = self.enterContext(TemporaryDirectory())
        diretorio = Path(pasta)
        db = sqlite3.connect(diretorio / 'movimentos-1004.sqlite')
        self.addCleanup(db.close)
        db.executescript(ESQUEMA + ESQUEMA_CATALOGO)
        origem = DATA.replace(tzinfo=timezone.utc)
        with db:
            db.execute('INSERT INTO captura VALUES (1,?,?,?,?,?,?)', ('1004', 'estoque', 7, origem.isoformat(), 0, 20))
            db.execute('INSERT INTO captura_catalogo VALUES (1,?,?,?,?,?,1)', ('1004', 'catalogo', 6, origem.isoformat(), 107))
            db.execute('CREATE TABLE conciliacao(id INTEGER PRIMARY KEY,watermark INTEGER)')
            db.execute('INSERT INTO conciliacao VALUES(1,7)')
            gravar_catalogo(db, [(107, 'Produto', '', '', 'AB', 'UN', 0, 0, 0)], [(107, 1, D(10), D(0), D(0))],
                            [(107, 1, 10, '', D(12), D('0.5'))])
            gravar_dimensoes(db, {'empresas': [(1, 'PELEGRINI', ' Casa ', 1, 1)], 'marcas': [('AB ', 'Marca', 0)],
                                 'moedas': [], 'operacoes': [(3, 1), (4, 0)], 'parametros': [(1, 0, 3)],
                                 'empresas_custo_medio': []})
        gravar_lote(db, 0, 20, [
            (1, 1, 1, 200, 107, DATA, 1, 0, D(2), 0, 0, 3, D(6), D(3), D(4), D(5), D('0.5'), D(0), D(0), D(1)),
            (1, 2, 1, 200, 107, DATA, 1, 1, D(3), 0, 0, 4, D(7), D(10), D(10), D(10), D(1), D(8), D(5), D(1)),
            (1, 3, 1, 107, 200, AMANHA, 2, 1, D(2), 0, 0, 4, *([None] * 8)),
        ])
        preparar_saldos(db)
        preparar_custos(db)
        with self.assertRaises(RelatorioVencido):
            consultar(diretorio, '1004', DATA.date(), 1, instante=origem)
        with db:
            db.execute('UPDATE captura_catalogo SET watermark=7')
        item, = consultar(diretorio, '1004', DATA.date(), 1, instante=origem)['dados']
        self.assertEqual((item['saldo_estoque'],item['valor_unitario'],item['valor_custo_medio_total'],
                          item['valor_ultimo_custo_total'],item['valor_ultimo_custo_real_total'],item['preco_venda_unitario']),
                         (D(12),D(7),D(36),D(24),D(30),D(24)))
        with db:
            gravar_dimensoes(db, {'operacoes': [(3, 0), (4, 1)]})
        item, = consultar(diretorio, '1004', DATA.date(), 1, instante=origem)['dados']
        self.assertEqual((item['valor_unitario'], item['valor_custo_medio_total']), (D(7), D(120)))
        with self.assertRaises(RelatorioVencido):
            consultar(diretorio, '1004', DATA.date(), 1, instante=origem + timedelta(seconds=60))
        with self.assertRaises(ValueError):
            consultar(diretorio, '1004', DATA.date(), 2, instante=origem)
