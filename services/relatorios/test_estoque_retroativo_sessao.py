from contextlib import closing
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from pymssql import OperationalError

from carregar_estoque_retroativo import (ESQUEMA, ESQUEMA_CATALOGO, PROJECAO, PROJECAO_CATALOGO,
                                         SessaoLeitura, _ler_origem, carregar, carregar_catalogo)
from conferir_carga_retroativa import pronta
from sincronizar_estoque_retroativo import abrir_com_retentativa


class EstoqueRetroativoSessaoTest(TestCase):
    def test_atualizacao_repete_abertura_transitoria_uma_vez(self):
        conexao = Mock()
        abrir = Mock(side_effect=[OperationalError((20002, 'túnel')), conexao])
        with patch('sincronizar_estoque_retroativo.sleep') as esperar:
            self.assertIs(abrir_com_retentativa(abrir), conexao)
        esperar.assert_called_once_with(2)
        self.assertEqual(abrir.call_count, 2)

        abrir = Mock(side_effect=OperationalError(18456, 'credencial'))
        with self.assertRaises(OperationalError):
            abrir_com_retentativa(abrir)
        abrir.assert_called_once()

    def test_tempo_limite_do_lote_maior_reduz_a_faixa_sem_perder_chaves(self):
        fonte = Mock(side_effect=[Mock(), Mock()])
        ler = Mock(side_effect=[OperationalError((20003, b'timeout')), [], []])
        with closing(sqlite3.connect(':memory:')) as db:
            db.executescript(ESQUEMA)
            with db:
                db.execute('INSERT INTO captura VALUES(1,?,?,?,?,?,?)',
                           ('10041', f'banco:{PROJECAO}', 10, '2026-12-02', 230001, 245001))
            with (
                patch('carregar_estoque_retroativo.iniciar_leitura', return_value='origem'),
                patch('carregar_estoque_retroativo.movimentos', ler),
                patch('carregar_estoque_retroativo.sleep') as pausa, patch('builtins.print'),
            ):
                carregar(db, '10041', fonte, lote=10000, max_lotes=2)
            self.assertEqual([call.args[2:] for call in ler.call_args_list],
                             [(230001,240001), (230001,235001), (235001,240001)])
            self.assertEqual(db.execute('SELECT proximo FROM captura').fetchone(), (240001,))
            self.assertEqual(pausa.call_count, 2)

    def test_reutiliza_conexao_reabre_apos_falha_e_fecha_cada_snapshot(self):
        primeira, segunda = Mock(), Mock()
        fonte = Mock(side_effect=[primeira, segunda])
        ler = Mock(side_effect=[[1], OperationalError((20017, b'EOF')), [2], [3]])
        with (
            closing(SessaoLeitura(fonte)) as sessao,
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

    def test_renova_transporte_lento_depois_de_confirmar_o_lote(self):
        primeira, segunda = Mock(), Mock()
        fonte = Mock(side_effect=[primeira, segunda])
        ler = Mock(return_value=[])
        with closing(sqlite3.connect(':memory:')) as db:
            db.executescript(ESQUEMA)
            with db:
                db.execute('INSERT INTO captura VALUES(1,?,?,?,?,?,?)',
                           ('10041', f'banco:{PROJECAO}', 10, '2026-12-02', 10001, 30001))
            with (
                patch('carregar_estoque_retroativo.iniciar_leitura', return_value='origem'),
                patch('carregar_estoque_retroativo.movimentos', ler),
                patch('carregar_estoque_retroativo.perf_counter', side_effect=[0, 141, 142, 150, 153, 154]),
                patch('carregar_estoque_retroativo.sleep'), patch('builtins.print'),
            ):
                carregar(db, '10041', fonte, lote=10000)
            self.assertEqual([call.args[2:] for call in ler.call_args_list], [(10001, 20001), (20001, 30001)])
            self.assertEqual(db.execute('SELECT proximo FROM captura').fetchone(), (30001,))
        self.assertEqual(fonte.call_count, 2)
        primeira.close.assert_called_once()
        segunda.close.assert_called_once()

    def test_catalogo_reaproveita_a_conexao_e_avanca_sem_perder_o_marcador(self):
        fonte = Mock()
        lidos = []

        def ler(_, __, *, depois):
            lidos.append(depois)
            return ([(depois + 1, 'Produto', None, None, None, None, None, None, None)], [], [])

        identidade = f'origem:{PROJECAO_CATALOGO}'
        with closing(sqlite3.connect(':memory:')) as db:
            db.executescript(ESQUEMA_CATALOGO)
            with db:
                db.execute('INSERT INTO captura_catalogo VALUES(1,?,?,?,?,?,0)', ('1004', identidade, 10, '2026-12-02', 5))
            with (
                patch('carregar_estoque_retroativo.iniciar_leitura', return_value='origem'),
                patch('carregar_estoque_retroativo.cadastro', ler), patch('carregar_estoque_retroativo.sleep'),
            ):
                carregar_catalogo(db, '1004', fonte, max_lotes=2)
            self.assertEqual(lidos, [5, 6])
            self.assertEqual(db.execute('SELECT ultimo FROM captura_catalogo').fetchone(), (7,))
            fonte.assert_called_once()
            self.assertEqual(fonte.return_value.cursor.return_value.execute.call_count, 2)
            fonte.return_value.close.assert_called_once()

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
