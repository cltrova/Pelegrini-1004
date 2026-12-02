from contextlib import closing, contextmanager
from datetime import datetime, timezone
from decimal import Decimal
import sqlite3
import unittest
from unittest.mock import Mock, patch

from carregar_duplicatas import carregar, sincronizar
from duplicatas_rsys import CAMPOS_TITULO


def titulo(codigo, valor):
    campos = {'CodDuplicata': codigo, 'Empresa': Decimal(2), 'TipoDuplicata': Decimal(2),
              'ValorDuplicata': Decimal(valor), 'DataDocumento': datetime(2026, 12, 1)}
    return tuple(campos.get(campo) for campo in CAMPOS_TITULO)


class CarregarDuplicatasTest(unittest.TestCase):
    def test_retoma_carga_e_fecha_alteracoes_na_mesma_transacao(self):
        cursor = Mock()
        versao = 161
        origem = datetime(2026, 12, 2, tzinfo=timezone.utc)

        @contextmanager
        def ler(_conectar, _empresa, estado):
            if estado:
                self.assertLessEqual(estado['watermark'], versao)
            yield cursor, ('id-origem', versao, origem)

        conexao = Mock()
        a, b = titulo('A', '10.70'), titulo('B', '23.16')
        cursor.fetchall.side_effect = [[a], [b], [], []]
        with closing(sqlite3.connect(':memory:')) as db, patch('carregar_duplicatas._leitura', ler):
            with patch('carregar_duplicatas.sleep'), patch('builtins.print'):
                carregar(db, '10041', conexao, tamanho=1, max_lotes=1)
                with self.assertRaises(ValueError):
                    sincronizar(db, '10041', conexao)
                carregar(db, '10041', conexao, tamanho=1)
            self.assertEqual(db.execute('SELECT CodDuplicata,ValorDuplicata FROM Duplicatas').fetchall(),
                             [('A', 1070), ('B', 2316)])
            self.assertIn('CodDuplicata>', cursor.execute.call_args_list[1].args[0])
            self.assertEqual(cursor.execute.call_args_list[1].args[1][-1], 'A')
            versao = 167
            mudancas = {'Duplicatas': ([a[:3]], [titulo('B', '12.34')]), 'MovDuplicata': ([], [])}
            with (
                patch('carregar_duplicatas.alteracoes', return_value=mudancas) as ler_alteracoes,
                patch('carregar_duplicatas.referencias_fluxo', return_value=({}, set())),
            ):
                self.assertEqual(sincronizar(db, '10041', conexao)['Duplicatas'], (1, 1))
                ler_alteracoes.assert_called_once_with(cursor, '10041', 161, 167)
            self.assertEqual(db.execute('SELECT CodDuplicata,ValorDuplicata FROM Duplicatas').fetchall(),
                             [('B', 1234)])
            self.assertEqual(db.execute('SELECT watermark,reconciliada FROM replica').fetchone(), (167, 1))
