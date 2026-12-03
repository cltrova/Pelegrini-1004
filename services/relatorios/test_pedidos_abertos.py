from contextlib import closing, contextmanager
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from carregar_pedidos_abertos import _gravar, carregar, configurar_diario, preparar, sincronizar
from consulta_pedidos_abertos import pagina, totais_por_vendedor
from historico import RelatorioVencido
from pedidos_abertos import em_aberto
from pedidos_abertos_rsys import CAMPOS, alteracoes, lote


def pedido(codigo, **campos):
    valores = dict(Empresa=2, CodPedido=codigo, DataMovimento=datetime(2026, 11, 28, 15),
                   StatusNota=0, TipoPedido=0, CodOperacao=61, CodEntidade='ABCD32 ',
                   ValorTotalPedido=Decimal('189.37'), CodVendInterno=11, CodVendExterno=13)
    valores.update(campos)
    return tuple(valores.get(campo) for campo in CAMPOS)


class PedidosAbertosTest(unittest.TestCase):
    def test_predicados_preservam_nulos_e_limites_do_rsys(self):
        self.assertTrue(em_aberto(pedido(1, CodOperacao=62)))
        self.assertTrue(em_aberto(pedido(1, StatusNota=-1, ValorTotalPedido=Decimal('0.01'))))
        self.assertFalse(em_aberto(pedido(1, CodOperacao=63)))
        self.assertFalse(em_aberto(pedido(1, StatusNota=2)))
        self.assertFalse(em_aberto(pedido(1, StatusNota=-1, ValorTotalPedido=None)))
        self.assertFalse(em_aberto(pedido(1, StatusNota=-1, ValorTotalPedido=0)))
        self.assertFalse(em_aberto(pedido(1, DataFaturamento=datetime(1900, 1, 1))))
        self.assertTrue(em_aberto(pedido(1, StatusNota=0, ValorTotalPedido=None)))

    def test_leitura_fixa_filial_e_separa_exclusoes_de_atualizacoes(self):
        cursor = Mock()
        with self.assertRaises(ValueError):
            lote(cursor, '10041', 1, 100, 500)
        with self.assertRaises(ValueError):
            lote(cursor, '10041', 2, 100, 100)
        primeiro = pedido(110)
        cursor.fetchall.return_value = [(109, None), (110, *primeiro)]
        self.assertEqual(alteracoes(cursor, '10041', 2, 20, 21), ([109], [primeiro]))
        self.assertIn('DataFaturamento IS NULL', cursor.execute.call_args.args[0])
        self.assertEqual(cursor.execute.call_args.args[1], (20, 21, 2))
        cursor.fetchall.return_value = [primeiro]
        self.assertEqual(lote(cursor, '10041', 2, 100, 500_000), [primeiro])
        self.assertIn('INDEX(Pedidos2)', cursor.execute.call_args.args[0])
        self.assertIn('TOP (500)', cursor.execute.call_args.args[0])
        cursor.fetchall.return_value = [pedido(111), primeiro]
        with self.assertRaises(ValueError):
            lote(cursor, '10041', 2, 100, 500_000)

    def test_retoma_lotes_atualiza_cadastro_e_so_le_replica_vigente(self):
        cursor = Mock()
        agora = datetime(2026, 12, 2, 19, tzinfo=timezone.utc)
        versao = 100

        @contextmanager
        def ler(_fonte, _empresa, _estado):
            yield cursor, ('id-origem', versao, agora)

        primeiro, segundo = pedido(11), pedido(5020)
        cadastros = {'Entidades': {'ABCD32 ': ('Nome Cliente', 'Fantasia', 10)},
                     'Cidades': {10: ('Cidade', 'SP', None)},
                     'Vendedores': {11: ('Interno',), 13: ('Externo',)}}
        with TemporaryDirectory() as tmp:
            arquivo = Path(tmp) / 'filial.sqlite'
            with (
                closing(sqlite3.connect(arquivo)) as db,
                patch('carregar_pedidos_abertos._leitura', ler),
                patch('carregar_pedidos_abertos.limites', return_value=(1, 5020)),
                patch('carregar_pedidos_abertos.lote', side_effect=[[primeiro], [segundo]]) as ler_lote,
                patch('carregar_pedidos_abertos.LOTE_PENDENTES', 1),
                patch('carregar_pedidos_abertos.referencias', side_effect=lambda _, tabela, ids: {
                    k: v for k, v in cadastros[tabela].items() if k in ids
                }),
                patch('builtins.print'),
            ):
                configurar_diario(db)
                carregar(db, '10041', 2, Mock(), max_lotes=1)
                carregar(db, '10041', 2, Mock(), max_lotes=1)
                self.assertEqual([c.args[-2:] for c in ler_lote.call_args_list], [(1, 5021), (12, 5021)])
                inicio, fim = date(2026, 11, 28), date(2026, 11, 29)
                with self.assertRaises(RelatorioVencido):
                    pagina(arquivo, '10041', 2, inicio, fim, agora=agora)
                with patch('carregar_pedidos_abertos.alteracoes', return_value=([], [])):
                    sincronizar(db, '10041', 2, Mock())
                dados, _ = pagina(arquivo, '10041', 2, inicio, fim, numero=2, tamanho=1, agora=agora)
                self.assertEqual([(r['cod_pedido'], r['cod_regiao'], r['valor_total_pedido']) for r in dados],
                                 [(5020, 0, Decimal('189.37'))])
                self.assertEqual(dados[0]['vendedor_interno'], 'Interno')
                self.assertEqual(dados[0]['cliente'], 'Nome Cliente')
                with self.assertRaises(RelatorioVencido):
                    pagina(arquivo, '10041', 3, inicio, fim, agora=agora)
                with self.assertRaises(RelatorioVencido):
                    pagina(arquivo, '10041', 2, inicio, fim, agora=agora + timedelta(seconds=60))
                versao = 101
                cadastros['Vendedores'][11] = ('Novo vendedor',)
                with (
                    patch('carregar_pedidos_abertos.alteracoes', return_value=([5020], [])),
                    patch('carregar_pedidos_abertos.referencias_alteradas',
                          side_effect=lambda _, tab, *_args: {11} if tab == 'Vendedores' else set()),
                ):
                    with closing(sqlite3.connect(arquivo.as_uri() + '?mode=ro', uri=True)) as leitor:
                        leitor.execute('BEGIN')
                        self.assertEqual(leitor.execute('SELECT watermark FROM estado').fetchone(), (100,))
                        sincronizar(db, '10041', 2, Mock())
                        self.assertEqual(leitor.execute('SELECT watermark FROM estado').fetchone(), (100,))
                        leitor.rollback()
                        self.assertEqual(leitor.execute('SELECT watermark FROM estado').fetchone(), (101,))
                dados, _ = pagina(arquivo, '10041', 2, inicio, fim, agora=agora)
                self.assertEqual([(r['cod_pedido'], r['vendedor_interno']) for r in dados], [(11, 'Novo vendedor')])

    def test_totaliza_o_ultimo_dia_e_mantem_pedidos_de_filiais_distintas(self):
        agora = datetime(2026, 12, 2, 19, tzinfo=timezone.utc)
        dia = date(2026, 11, 28)
        with TemporaryDirectory() as tmp:
            diretorio = Path(tmp)
            origens = {2: agora - timedelta(seconds=8), 3: agora - timedelta(seconds=14)}
            for filial, origem in origens.items():
                with closing(sqlite3.connect(diretorio / f'pedidos-10041-{filial}.sqlite')) as db:
                    preparar(db)
                    with db:
                        db.execute('INSERT INTO estado VALUES (1,?,?,?,?,?,NULL,NULL,1)',
                                   ('10041', filial, 'origem', 100 + filial, origem.isoformat()))
                        _gravar(db, (
                            pedido(11, Empresa=filial, ValorTotalPedido=Decimal('1.05')),
                            pedido(12, Empresa=filial, CodOperacao=59, ValorTotalPedido=Decimal('0.01')),
                            pedido(13, Empresa=filial, ValorTotalPedido=None),
                            pedido(14, Empresa=filial, DataMovimento=datetime(2026, 11, 29)),
                        ))
            resultado = totais_por_vendedor(diretorio, '10041', None, dia, dia, operacao_de=60, agora=agora)
            self.assertEqual(resultado, {'dados': {'total_pedidos': 2, 'por_vendedor': {'11': '2.10'}},
                                         'origem': origens[3], 'versao': '2:102,3:103'})
            unico = totais_por_vendedor(diretorio, '10041', 3, dia, dia, agora=agora)
            self.assertEqual(unico['dados'], {'total_pedidos': 2, 'por_vendedor': {'11': '1.06'}})
            with self.assertRaises(RelatorioVencido):
                totais_por_vendedor(diretorio, '10041', None, dia, dia, agora=agora + timedelta(seconds=46))
