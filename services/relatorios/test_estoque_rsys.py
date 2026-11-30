import unittest

from estoque_rsys import movimentos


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


if __name__ == '__main__':
    unittest.main()
