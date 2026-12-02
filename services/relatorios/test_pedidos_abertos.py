from contextlib import closing, contextmanager
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from carregar_pedidos_abertos import carregar, sincronizar
from consulta_pedidos_abertos import pagina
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
            lote(cursor, '10041', 2, 100, 5101)
        primeiro = pedido(110)
        cursor.fetchall.return_value = [(109, None), (110, *primeiro)]
        self.assertEqual(alteracoes(cursor, '10041', 2, 20, 21), ([109], [primeiro]))
        self.assertIn('DataFaturamento IS NULL', cursor.execute.call_args.args[0])
        self.assertEqual(cursor.execute.call_args.args[1], (20, 21, 2))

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
                patch('carregar_pedidos_abertos.referencias', side_effect=lambda _, tabela, ids: {
                    k: v for k, v in cadastros[tabela].items() if k in ids
                }),
                patch('builtins.print'),
            ):
                carregar(db, '10041', 2, Mock(), max_lotes=1)
                carregar(db, '10041', 2, Mock(), max_lotes=1)
                self.assertEqual([c.args[-2:] for c in ler_lote.call_args_list], [(1, 5001), (5001, 5021)])
                inicio, fim = date(2026, 11, 28), date(2026, 11, 29)
                with self.assertRaises(ValueError):
                    pagina(arquivo, '10041', 2, inicio, fim, agora=agora)
                with patch('carregar_pedidos_abertos.alteracoes', return_value=([], [])):
                    sincronizar(db, '10041', 2, Mock())
                dados, _ = pagina(arquivo, '10041', 2, inicio, fim, numero=2, tamanho=1, agora=agora)
                self.assertEqual([(r['cod_pedido'], r['cod_regiao'], r['valor_total_pedido']) for r in dados],
                                 [(5020, 0, Decimal('189.37'))])
                self.assertEqual(dados[0]['vendedor_interno'], 'Interno')
                self.assertEqual(dados[0]['cliente'], 'Nome Cliente')
                with self.assertRaises(ValueError):
                    pagina(arquivo, '10041', 3, inicio, fim, agora=agora)
                with self.assertRaises(ValueError):
                    pagina(arquivo, '10041', 2, inicio, fim, agora=agora + timedelta(seconds=60))
                versao = 101
                cadastros['Vendedores'][11] = ('Novo vendedor',)
                with (
                    patch('carregar_pedidos_abertos.alteracoes', return_value=([5020], [])),
                    patch('carregar_pedidos_abertos.referencias_alteradas',
                          side_effect=lambda _, tab, *_args: {11} if tab == 'Vendedores' else set()),
                ):
                    sincronizar(db, '10041', 2, Mock())
                dados, _ = pagina(arquivo, '10041', 2, inicio, fim, agora=agora)
                self.assertEqual([(r['cod_pedido'], r['vendedor_interno']) for r in dados], [(11, 'Novo vendedor')])
