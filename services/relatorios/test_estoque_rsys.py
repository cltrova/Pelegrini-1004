import unittest

from estoque_rsys import alteracoes, movimentos, movimentos_alterados, movimentos_dos_produtos, produtos_permitidos_dos_grupos


class Cursor:
    def execute(self, sql, params):
        self.sql, self.params = sql, params

    def fetchall(self):
        return [(2, 123, 2, 77)]


class EstoqueRsysTest(unittest.TestCase):
    def test_lote_e_limitado_a_empresa_filial_e_grupo_autorizados(self):
        cursor = Cursor()
        self.assertEqual(movimentos(cursor, '10041', 2, inicio=100, fim=1100), [(2, 123, 2, 77)])
        self.assertEqual(cursor.params, (2, 100, 1100))
        self.assertIn('M.EmpresaEstoque IN (2,3)', cursor.sql)
        self.assertIn('M.NumLancamento >= %s AND M.NumLancamento < %s', cursor.sql)
        self.assertIn("LIKE '%%FORCA P%%'", cursor.sql)
        self.assertIn("LIKE '%% FP'", cursor.sql)
        self.assertIn('INDEX(PK_MovEstoque)', cursor.sql)

    def test_recusa_forca_p_e_parametros_invalidos(self):
        for empresa, filial, inicio, fim in (('1004', 80, 0, 100),
                                              ('10041', 1, 0, 100),
                                              ('outra', 2, 0, 100),
                                              ('1004', 1, '1 OR 1=1', 100),
                                              ('1004', 1, 0, 50001)):
            with self.subTest(empresa=empresa, filial=filial), self.assertRaises(ValueError):
                movimentos(Cursor(), empresa, filial, inicio=inicio, fim=fim)

    def test_releitura_de_chaves_e_produtos_exclui_forca_p_e_respeita_limites(self):
        cursor = Cursor()
        movimentos_alterados(cursor, '10041', [(2, 123), (3, 456)])
        self.assertEqual(cursor.params, (2, 123, 3, 456))
        self.assertIn('M.Empresa IN (2,3)', cursor.sql)
        self.assertIn("LIKE '%%FORCA P%%'", cursor.sql)
        movimentos_dos_produtos(cursor, '1004', [77])
        self.assertEqual(cursor.params, (77,))
        self.assertIn('INDEX(MovEstoque1)', cursor.sql)
        with self.assertRaises(ValueError):
            movimentos_alterados(cursor, '10041', [(80, 1)])
        with self.assertRaises(ValueError):
            movimentos_dos_produtos(cursor, '1004', list(range(101)))

    def test_alteracoes_e_grupos_sao_consultados_por_chave(self):
        class Changes(Cursor):
            def fetchall(self):
                return [(2, 123)] if '[MovEstoque]' in self.sql else [(77,)]
        cursor = Changes()
        mudancas = alteracoes(cursor, '10041', 10, 20)
        self.assertEqual(mudancas['MovEstoque'], [(2, 123)])
        self.assertEqual(mudancas['Produtos'], [(77,)])
        self.assertEqual(mudancas['Grupos'], [(77,)])
        self.assertEqual(produtos_permitidos_dos_grupos(cursor, '10041', [77]), [77])
        self.assertIn("LIKE '%%FORCA P%%'", cursor.sql)
        with self.assertRaises(ValueError):
            alteracoes(cursor, '10041', 21, 20)


if __name__ == '__main__':
    unittest.main()
