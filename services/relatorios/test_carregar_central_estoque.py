from contextlib import closing
import json
import sqlite3
import unittest

from carregar_central_estoque import gravar_lote


class CapturaCentralTest(unittest.TestCase):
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
