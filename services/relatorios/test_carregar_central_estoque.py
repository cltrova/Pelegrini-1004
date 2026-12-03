from contextlib import closing
from datetime import datetime, timezone
from decimal import Decimal
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import MagicMock, patch

from pymssql import OperationalError

from central_custo_fornecedor import _valor_custo
from carregar_central_estoque import aplicar_reconciliacao, carregar, gravar_lote
from sincronizar_central_estoque import produtos_afetados


class CapturaCentralTest(unittest.TestCase):
    def test_atualiza_apenas_o_custo_do_fornecedor_e_preserva_a_transacao(self):
        self.assertEqual(_valor_custo('1.235', 1, '5', 2), Decimal('1.24'))
        self.assertEqual(_valor_custo('-1.235', 2, '2.50', 3), Decimal('-3.088'))
        self.assertEqual(_valor_custo('12.34567', None, None, 4), Decimal('12.3457'))
        self.assertEqual(_valor_custo('100', None, None, None), Decimal(0))
        with closing(sqlite3.connect(':memory:')) as db:
            db.executescript('''
                CREATE TABLE estado(empresa,identidade,watermark,ultimo,origem,carregado,reconciliado);
                INSERT INTO estado VALUES ('1004','origem',1,NULL,'instante',1,1);
                CREATE TABLE itens(produto,filial,ordinal,registro);
                INSERT INTO itens VALUES (11,1,1,'{"custo_fornecedor":"1","custo_medio":"2"}');
                CREATE TABLE movimentos_referencia(filial,lancamento,produto);
            ''')
            estado = db.execute('SELECT * FROM estado').fetchone()
            origem = datetime(2026, 12, 2, 15, 0, tzinfo=timezone.utc)
            with self.assertRaisesRegex(ValueError, 'número de preços'):
                aplicar_reconciliacao(db, '1004', estado, set(), [], 2, origem, {},
                                      custos=({1:2}, {(1,11):[Decimal(2),Decimal(3)]}))
            self.assertEqual(db.execute('SELECT watermark FROM estado').fetchone(), (1,))
            self.assertEqual(json.loads(db.execute('SELECT registro FROM itens').fetchone()[0]),
                             {'custo_fornecedor':'1','custo_medio':'2'})
            aplicar_reconciliacao(db, '1004', estado, set(), [], 2, origem, {},
                                  custos=({1:2}, {(1,11):[Decimal('1.25')]}))
            self.assertEqual(db.execute('SELECT watermark FROM estado').fetchone(), (2,))
            self.assertEqual(json.loads(db.execute('SELECT registro FROM itens').fetchone()[0]),
                             {'custo_fornecedor':'1.25','custo_medio':'2'})

    def test_repete_lote_depois_de_perder_o_tunel_e_ignora_base_reconciliada(self):
        origem = datetime(2026, 12, 2, 15, 0, tzinfo=timezone.utc)
        conn = MagicMock()
        produto = dict(cod_empresa_bi=1004, cod_empresa=1, cod_produto=11,
                       ref_movimentacao=None, ref_venda=None, ref_compra=None, ref_transferencia=None)
        with TemporaryDirectory() as diretorio:
            arquivo = Path(diretorio) / 'central.sqlite'
            with (patch('carregar_central_estoque.conectar',
                        side_effect=[OperationalError(20002, 'túnel'), conn, conn]) as conectar,
                  patch('carregar_central_estoque.iniciar_leitura', return_value=('origem', 1, origem)),
                  patch('carregar_central_estoque.validar_view_custos'),
                  patch('carregar_central_estoque.catalogo_central', side_effect=[[produto], []]) as ler,
                  patch('carregar_central_estoque.sleep') as esperar):
                carregar(arquivo, '1004', None, 15007, pausa=8)
                self.assertEqual(conectar.call_count, 3)
                self.assertEqual([call.kwargs['depois'] for call in ler.call_args_list], [None, 11])
                self.assertEqual([call.args for call in esperar.call_args_list], [(8,), (8,)])
            with closing(sqlite3.connect(arquivo)) as db, db:
                self.assertEqual(db.execute('SELECT produto,filial FROM itens').fetchall(), [(11, 1)])
                db.execute('UPDATE estado SET reconciliado=1')
            with patch('carregar_central_estoque.conectar') as conectar:
                carregar(arquivo, '1004', None, 15007)
                conectar.assert_not_called()

    def test_preserva_as_filiais_e_referencia_para_reprocessar_um_movimento(self):
        with closing(sqlite3.connect(':memory:')) as db:
            db.executescript('''
                CREATE TABLE estado(empresa,identidade,watermark,ultimo,origem,carregado,reconciliado);
                INSERT INTO estado VALUES ('10041','origem',1,NULL,'instante',0,0);
                CREATE TABLE itens(produto,filial,ordinal,registro);
                CREATE TABLE movimentos_referencia(filial,lancamento,produto);
            ''')
            estado = db.execute('SELECT * FROM estado').fetchone()
            primeiro = dict(cod_empresa_bi=10041, cod_empresa=2, cod_produto=11,
                           ref_movimentacao='2026-11-30 01:02:03.004|2|100',
                           ref_venda=None, ref_compra=None, ref_transferencia=None)
            segundo = primeiro | {'cod_empresa': 3, 'ref_movimentacao': None}
            with self.assertRaises(ValueError):
                gravar_lote(db, '10041', estado, [primeiro])
            self.assertEqual(db.execute('SELECT count(*) FROM itens').fetchone(), (0,))
            self.assertEqual(gravar_lote(db, '10041', estado, [primeiro, segundo]), (1, 2))
            self.assertEqual(db.execute('SELECT * FROM movimentos_referencia').fetchall(), [(2, 100, 11)])
            registros = [json.loads(valor) for valor, in db.execute('SELECT registro FROM itens ORDER BY filial')]
            self.assertEqual([r['cod_empresa'] for r in registros], [2, 3])
            self.assertNotIn('ref_movimentacao', registros[0])
            with self.assertRaises(ValueError):
                gravar_lote(db, '10041', estado, [primeiro, segundo])
            self.assertEqual(db.execute('SELECT count(*) FROM itens').fetchone(), (2,))

            mudancas = dict.fromkeys(('Produtos', 'EstoqueProduto', 'ItemListaPreco', 'Grupos', 'Marcas',
                                      'Linhas', 'Moedas', 'Operacoes', 'ParamControle'), ())
            mudancas['MovEstoque'] = [(2, 100)]
            with patch('sincronizar_central_estoque.produtos_de_movimentos', return_value={12}):
                afetados = produtos_afetados(db, None, '10041', mudancas)
            self.assertEqual(afetados, {11, 12})

            estado = db.execute('SELECT * FROM estado').fetchone()
            gravar_lote(db, '10041', estado, [])
            estado = db.execute('SELECT * FROM estado').fetchone()
            novos = [linha | {'cod_produto': 12, 'ref_movimentacao': None} for linha in (primeiro, segundo)]
            origem = datetime(2026, 12, 2, 15, 0, tzinfo=timezone.utc)
            with self.assertRaises(ValueError):
                aplicar_reconciliacao(db, '10041', estado, afetados, novos[:1], 2, origem, {})
            self.assertEqual(db.execute('SELECT produto FROM itens').fetchall(), [(11,), (11,)])
            self.assertEqual(aplicar_reconciliacao(db, '10041', estado, afetados, novos, 2, origem,
                                                 {2: 'Filial atualizada'}), (1, 2))
            self.assertEqual(db.execute('SELECT produto FROM itens').fetchall(), [(12,), (12,)])
            self.assertEqual(db.execute('SELECT count(*) FROM movimentos_referencia').fetchone(), (0,))
            self.assertEqual(db.execute('SELECT json_extract(registro,\'$.empresa\') FROM itens WHERE filial=2')
                             .fetchone(), ('Filial atualizada',))
            self.assertEqual(db.execute('SELECT watermark,origem,reconciliado FROM estado').fetchone(),
                             (2, origem.isoformat(), 1))
