import unittest

from estoque_rsys import (alteracoes, movimentos, movimentos_alterados, movimentos_dos_produtos,
                          filiais_confirmadas, nomes_marcas, operacoes_venda, movimentos_ultimas_adicionais,
                          produtos_permitidos_dos_grupos, saldos,
                          saldos_dos_produtos, validar_view_custos)


class Cursor:
    def execute(self, sql, params=None):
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
                if '[MovEstoque]' in self.sql: return [(2, 123)]
                if '[EstoqueProduto]' in self.sql or '[ItemListaPreco]' in self.sql: return [(77, 2)]
                if '[Marcas]' in self.sql: return [(' M1 ',)]
                return [(77,)]
        cursor = Changes()
        mudancas = alteracoes(cursor, '10041', 10, 20)
        self.assertEqual(mudancas['MovEstoque'], [(2, 123)])
        self.assertEqual(mudancas['Produtos'], [(77,)])
        self.assertEqual(mudancas['Grupos'], [(77,)])
        self.assertEqual(mudancas['EstoqueProduto'], [(77, 2)])
        self.assertEqual(mudancas['Marcas'], [('M1',)])
        self.assertEqual(produtos_permitidos_dos_grupos(cursor, '10041', [77]), [77])
        self.assertIn("LIKE '%%FORCA P%%'", cursor.sql)
        with self.assertRaises(ValueError):
            alteracoes(cursor, '10041', 21, 20)

    def test_filiais_e_nomes_de_marca_falham_fechados(self):
        class Filiais(Cursor):
            def fetchall(self): return [(2, 'CCH', 2, 2), (3, 'CCH 3', 3, 3)]
        self.assertEqual(set(filiais_confirmadas(Filiais(), '10041')), {2, 3})
        class VinculoAlterado(Cursor):
            def fetchall(self): return [(2, 'CCH', 2, 80), (3, 'CCH 3', 3, 3)]
        with self.assertRaises(ValueError):
            filiais_confirmadas(VinculoAlterado(), '10041')
        class Marca(Cursor):
            def fetchall(self): return [(' M1 ', 'Nome')]
        self.assertEqual(nomes_marcas(Marca(), '10041', ['M1', 'M2']), {'M1': 'Nome', 'M2': None})

    def test_saldos_sao_paginados_por_produto_e_excluem_grupos_bloqueados(self):
        cursor = Cursor()
        saldos(cursor, '10041', depois=123, limite=100)
        self.assertEqual(cursor.params, (123,))
        self.assertIn('SELECT TOP (100) P.Codigo', cursor.sql)
        self.assertIn('E.Codigo IN (2,3)', cursor.sql)
        self.assertIn('I.FlagPrincipal=1', cursor.sql)
        self.assertIn("LIKE '%%FORCA P%%'", cursor.sql)
        with self.assertRaises(ValueError):
            saldos(cursor, '10041', depois='1 OR 1=1')
        with self.assertRaises(ValueError):
            saldos(cursor, '10041', limite=1001)
        saldos_dos_produtos(cursor, '10041', [123, 456])
        self.assertEqual(cursor.params, (123, 456))
        self.assertIn('P.Codigo IN (%s,%s)', cursor.sql)
        self.assertIn("LIKE '%%FORCA P%%'", cursor.sql)

    def test_view_de_custos_desconhecida_interrompe_a_leitura(self):
        class View(Cursor):
            def fetchone(self): return ('view diferente',)
        with self.assertRaises(ValueError):
            validar_view_custos(View())

    def test_ultima_venda_usa_as_operacoes_da_api_original(self):
        class Operacoes(Cursor):
            def fetchall(self): return [(61,), (14,), (400,)]
        cursor = Operacoes()
        self.assertEqual(operacoes_venda(cursor, '10041'), {14, 61, 400})
        self.assertEqual(set(cursor.params), {14, 61, 62, 400})
        class SemExtras(Cursor):
            def fetchall(self): return []
        cursor = SemExtras()
        self.assertEqual(movimentos_ultimas_adicionais(cursor, '10041'), [])
        self.assertIn('M.EmpresaEstoque IN (2,3)', cursor.sql)
        self.assertIn("LIKE '%%FORCA P%%'", cursor.sql)
        self.assertIn('14,400', cursor.sql)


if __name__ == '__main__':
    unittest.main()
