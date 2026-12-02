from contextlib import closing
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from pymssql import OperationalError

from carregar_estoque_retroativo import SessaoMovimentos, _ler_origem
from conferir_carga_retroativa import pronta


class EstoqueRetroativoSessaoTest(TestCase):
    def test_reutiliza_conexao_reabre_apos_falha_e_fecha_cada_snapshot(self):
        primeira, segunda = Mock(), Mock()
        fonte = Mock(side_effect=[primeira, segunda])
        ler = Mock(side_effect=[[1], OperationalError(20017, 'EOF'), [2], [3]])
        with (
            closing(SessaoMovimentos(fonte)) as sessao,
            patch('carregar_estoque_retroativo.iniciar_leitura', return_value='origem'),
            patch('carregar_estoque_retroativo.sleep'),
            patch('builtins.print'),
        ):
            for esperado in (1, 2, 3):
                self.assertEqual(_ler_origem(fonte, '1004', None, ler, sessao=sessao), ('origem', [esperado]))
            primeira.close.assert_called_once()
            assert fonte.call_count == 2
            self.assertEqual(primeira.cursor.return_value.execute.call_count, 1)
            self.assertEqual(segunda.cursor.return_value.execute.call_count, 2)
        segunda.close.assert_called_once()

    def test_fila_espera_as_duas_bases_completas(self):
        with TemporaryDirectory() as pasta:
            diretorio = Path(pasta)
            self.assertFalse(pronta(diretorio))
            for empresa in ('1004', '10041'):
                with closing(sqlite3.connect(diretorio / f'movimentos-{empresa}.sqlite')) as base:
                    base.executescript("""
                        CREATE TABLE captura(id,empresa,proximo,fim);
                        CREATE TABLE captura_catalogo(id,empresa,concluido);
                        CREATE TABLE saldo_mensal(id);
                        CREATE TABLE saldo_total(id);
                        CREATE TABLE custos_medios(id);
                    """)
                    with base:
                        base.execute('INSERT INTO captura VALUES(1,?,10,10)', (empresa,))
                        base.execute('INSERT INTO captura_catalogo VALUES(1,?,1)', (empresa,))
                self.assertEqual(pronta(diretorio), empresa == '10041')
            with closing(sqlite3.connect(diretorio / 'movimentos-1004.sqlite')) as base, base:
                base.execute('UPDATE captura SET proximo=5')
            self.assertFalse(pronta(diretorio))
