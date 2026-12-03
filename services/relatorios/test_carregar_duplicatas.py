from contextlib import closing, contextmanager
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from pymssql import OperationalError

from carregar_duplicatas import _abrir_fonte, _gravar, carregar, main, preparar, sincronizar
from duplicatas_rsys import CAMPOS_TITULO


def titulo(codigo, valor, controle=None, cliente=None):
    campos = {'CodDuplicata': codigo, 'Empresa': Decimal(2), 'TipoDuplicata': Decimal(2),
              'ValorDuplicata': Decimal(valor), 'DataDocumento': datetime(2026, 12, 1), 'CodEntidade': cliente}
    if controle:
        campos.update(TipoControle=2, CodControle=controle)
    return tuple(campos.get(campo) for campo in CAMPOS_TITULO)


class CarregarDuplicatasTest(unittest.TestCase):
    def test_concilia_titulos_sem_exigir_ou_marcar_as_baixas_como_concluidas(self):
        origem = datetime(2026, 12, 2, tzinfo=timezone.utc)
        cursor = Mock()

        @contextmanager
        def ler(_conectar, _empresa, _estado, *, somente_titulos):
            self.assertTrue(somente_titulos)
            yield cursor, ('id-origem', 167, origem)

        antigo = titulo('A', '10')
        novo = titulo('A', '20')
        with (
            closing(sqlite3.connect(':memory:')) as db,
            patch('carregar_duplicatas._leitura', ler),
            patch('carregar_duplicatas.alteracoes', return_value={'Duplicatas': ([], [novo])}) as alteracoes,
            patch('carregar_duplicatas.documentos_alterados', return_value=set()),
            patch('carregar_duplicatas.referencias_alteradas', return_value=set()),
            patch('carregar_duplicatas.referencias_fluxo', return_value=({}, set())),
        ):
            preparar(db)
            with db:
                db.execute('INSERT INTO replica VALUES (1,?,?,?,?,0)', ('10041', 'id-origem', 161, origem.isoformat()))
                db.executemany('INSERT INTO carga(tabela,concluida) VALUES (?,?)', [('Duplicatas', 1), ('MovDuplicata', 0)])
                _gravar(db, 'Duplicatas', CAMPOS_TITULO, [antigo])
            carregar(db, '10041', Mock(), somente_titulos=True)
            sincronizar(db, '10041', Mock(), somente_titulos=True)
            alteracoes.assert_called_once_with(cursor, '10041', 161, 167, somente_titulos=True)
            self.assertEqual(db.execute('SELECT ValorDuplicata FROM Duplicatas').fetchone(), (2000,))
            self.assertEqual(db.execute('SELECT watermark,reconciliada FROM replica').fetchone(), (167, 1))
            self.assertEqual(db.execute("SELECT concluida FROM carga WHERE tabela='MovDuplicata'").fetchone(), (0,))
            with self.assertRaisesRegex(ValueError, 'captura independente'):
                carregar(db, '10041', Mock())

    def test_reabre_a_conexao_depois_de_falha_transitoria(self):
        conexao = Mock()
        abrir = Mock(side_effect=[OperationalError(20017, 'túnel'), conexao])
        with patch('carregar_duplicatas.sleep') as espera:
            self.assertIs(_abrir_fonte(abrir), conexao)
        self.assertEqual(abrir.call_count, 2)
        espera.assert_called_once_with(2)

    def test_reduz_o_lote_grande_sem_avancar_o_marcador_em_falha_transitoria(self):
        origem = datetime(2026, 12, 2, tzinfo=timezone.utc)
        with (
            closing(sqlite3.connect(':memory:')) as db,
            patch('carregar_duplicatas._ler_lote', side_effect=[
                OperationalError(20003, 'túnel'), ([titulo('B', '20')], set(), {}, set(), {})
            ]) as ler,
            patch('carregar_duplicatas.sleep') as esperar,
        ):
            preparar(db)
            with db:
                db.execute('INSERT INTO replica VALUES (1,?,?,?,?,0)', ('10041', 'origem', 161, origem.isoformat()))
                db.execute('INSERT INTO carga(tabela,ultima) VALUES (?,?)', ('Duplicatas', '["A",2,2]'))
            carregar(db, '10041', Mock(), somente_titulos=True, tamanho=5000, max_lotes=1)
            self.assertEqual([c.args[-2:] for c in ler.call_args_list], [(('A', 2, 2), 5000), (('A', 2, 2), 2000)])
            self.assertEqual(db.execute('SELECT ultima FROM carga').fetchone(), ('["B", 2, 2]',))
            esperar.assert_called_once_with(8)

    def test_reutiliza_sessao_e_repete_lote_interrompido(self):
        primeira, segunda = Mock(), Mock()
        abrir = Mock(side_effect=[primeira, segunda])
        cursor_1, cursor_2 = primeira.cursor.return_value, segunda.cursor.return_value
        cursor_1.fetchall.side_effect = [[titulo('A', '10')], OperationalError(20017, 'túnel')]
        cursor_2.fetchall.return_value = [titulo('B', '20')]
        origem = datetime(2026, 12, 2, tzinfo=timezone.utc)

        with (
            closing(sqlite3.connect(':memory:')) as db,
            patch('carregar_duplicatas.iniciar_leitura', return_value=('id-origem', 161, origem)),
            patch('carregar_duplicatas.sleep') as esperar,
            patch('builtins.print'),
        ):
            preparar(db)
            with db:
                db.execute('INSERT INTO replica VALUES (1,?,?,?,?,0)', ('10041', 'id-origem', 161, origem.isoformat()))
                db.executemany('INSERT INTO carga(tabela) VALUES (?)', [('Duplicatas',), ('MovDuplicata',)])
            carregar(db, '10041', abrir, tamanho=1, max_lotes=2)
            self.assertEqual(db.execute('SELECT CodDuplicata FROM Duplicatas ORDER BY 1').fetchall(), [('A',), ('B',)])

        self.assertEqual(abrir.call_count, 2)
        self.assertEqual(cursor_1.fetchall.call_count, 2)
        self.assertEqual(cursor_1.execute.call_args_list[2].args[1][-1], 'A')
        self.assertEqual(cursor_2.execute.call_args_list[0].args[1][-1], 'A')
        primeira.close.assert_called_once()
        segunda.close.assert_called_once()
        self.assertEqual([chamada.args[0] for chamada in esperar.call_args_list], [8, 2])

    def test_atualizacao_agendada_aguarda_a_primeira_conciliacao(self):
        with TemporaryDirectory() as diretorio:
            arquivo = Path(diretorio) / 'duplicatas.sqlite'
            argumentos = ['carregar_duplicatas.py', '1004', str(arquivo), '--sql', 'sql.json',
                          '--tunel', '15007', '--se-pronta']
            with (
                patch('sys.argv', argumentos),
                patch('carregar_duplicatas.sincronizar') as atualizar,
                patch('builtins.print'),
            ):
                main()
                self.assertFalse(arquivo.exists())
                with closing(sqlite3.connect(arquivo)) as db:
                    main()
                    preparar(db)
                    with db:
                        db.execute("INSERT INTO replica VALUES(1,'1004','origem',1,'2026-12-02',0)")
                    main()
                    atualizar.assert_not_called()
                    with db:
                        db.execute('UPDATE replica SET reconciliada=1')
                main()
                atualizar.assert_called_once()

    def test_carga_retomada_pula_a_conciliacao_que_ja_foi_concluida(self):
        with TemporaryDirectory() as diretorio:
            arquivo = Path(diretorio) / 'duplicatas.sqlite'
            with closing(sqlite3.connect(arquivo)) as db, db:
                preparar(db)
                db.execute("INSERT INTO replica VALUES(1,'1004','origem',1,'2026-12-02',1)")
            argumentos = ['carregar_duplicatas.py', '1004', str(arquivo), '--sql', 'sql.json',
                          '--tunel', '15007', '--carga']
            with patch('sys.argv', argumentos), patch('carregar_duplicatas.sincronizar') as atualizar:
                main()
            atualizar.assert_not_called()

    def test_retoma_carga_e_fecha_alteracoes_na_mesma_transacao(self):
        cursor = Mock()
        versao = 161
        origem = datetime(2026, 12, 2, tzinfo=timezone.utc)

        @contextmanager
        def ler(_conectar, _empresa, estado, *, sessao=None):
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
                patch('carregar_duplicatas.documentos_alterados', return_value=set()),
                patch('carregar_duplicatas.referencias_alteradas', return_value=set()),
                patch('carregar_duplicatas.referencias_fluxo', return_value=({}, set())),
            ):
                self.assertEqual(sincronizar(db, '10041', conexao)['Duplicatas'], (1, 1))
                ler_alteracoes.assert_called_once_with(cursor, '10041', 161, 167)
            self.assertEqual(db.execute('SELECT CodDuplicata,ValorDuplicata FROM Duplicatas').fetchall(),
                             [('B', 1234)])
            self.assertEqual(db.execute('SELECT watermark,reconciliada FROM replica').fetchone(), (167, 1))

    def test_reconcilia_vinculo_existente_e_nota_excluida_sem_alterar_o_titulo(self):
        cursor = Mock()
        origem = datetime(2026, 12, 2, tzinfo=timezone.utc)

        @contextmanager
        def ler(*_):
            yield cursor, ('id-origem', 165, origem)

        with closing(sqlite3.connect(':memory:')) as db:
            preparar(db)
            with db:
                db.execute('INSERT INTO replica VALUES (1,?,?,?,?,0)', ('10041', 'id-origem', 161, origem.isoformat()))
                db.executemany('INSERT INTO carga(tabela,concluida) VALUES (?,1)', [('Duplicatas',), ('MovDuplicata',)])
                _gravar(db, 'Duplicatas', CAMPOS_TITULO, [titulo('A', '100', 98, '00001  ')])
            alteracoes = {'Duplicatas': ([], []), 'MovDuplicata': ([], [])}
            chave = (2, 2, 98)
            with (
                patch('carregar_duplicatas._leitura', ler),
                patch('carregar_duplicatas.alteracoes', return_value=alteracoes),
                patch('carregar_duplicatas.documentos_alterados', return_value={chave, (3, 2, 1)}),
                patch('carregar_duplicatas.referencias_alteradas', return_value={'00001  ', '00002  '}),
                patch('carregar_duplicatas.referencias', side_effect=[
                    {'00001  ': ('Razão anterior', None, 1)}, {'00001': (' ', 'Nome atualizado', 1)},
                ]) as contatos,
                patch('carregar_duplicatas.documentos_vinculados', side_effect=[{chave: (841, 12)}, {}]) as notas,
                patch('carregar_duplicatas.referencias_fluxo', return_value=({}, set())),
            ):
                sincronizar(db, '10041', Mock())
                self.assertEqual(notas.call_args_list[0].args[2], [chave])
                self.assertEqual(notas.call_args_list[1].args[2], {chave})
                self.assertEqual([chamada.args[2] for chamada in contatos.call_args_list], [{'00001'}, {'00001'}])
            self.assertEqual(db.execute('SELECT * FROM notas_duplicatas').fetchall(), [(*chave, None, None)])
            self.assertEqual(db.execute('SELECT * FROM clientes_duplicatas').fetchall(), [('00001', 'Nome atualizado')])
            self.assertEqual(db.execute('SELECT CodDuplicata,ValorDuplicata FROM Duplicatas').fetchall(), [('A', 10000)])
            self.assertEqual(db.execute('SELECT watermark,reconciliada FROM replica').fetchone(), (165, 1))
