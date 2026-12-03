from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from carregar_financeiro import ESQUEMA, estado_atual, garantir_saldos, gravar_lote, resumir_livro
from carregar_livros_financeiros import CARGAS_EM_CURSO, aguardar_outras_cargas, atualizar_livros
from financeiro_rsys import iniciar_snapshot
from sincronizar_financeiro import aplicar


class CapturaFinanceiroTest(unittest.TestCase):
    def test_atualizacao_programada_pula_os_livros_que_ainda_estao_na_carga_inicial(self):
        diretorio = Path(self.enterContext(TemporaryDirectory()))
        for periodo, carregado, reconciliado in [('2013', 0, 0), ('2014', 1, 1), ('2015', 1, 0)]:
            with closing(sqlite3.connect(diretorio / f'livro-1004-1-{periodo}.sqlite')) as db, db:
                db.executescript(ESQUEMA)
                db.execute('INSERT INTO estado VALUES (1,?,?,?,?,?,?,?,?,?)',
                           ('1004', 1, periodo, 'banco:fork', 1, '2026-12-02', None, carregado, reconciliado))
        with patch('carregar_livros_financeiros.sincronizar', side_effect=lambda db,*_: estado_atual(db)[3]) as sync:
            self.assertEqual(list(atualizar_livros(diretorio, '1004', Mock())), ['2014'])
        self.assertEqual(sync.call_count, 1)

    def test_aguarda_terminar_as_duas_cargas_antes_de_ler_o_sql(self):
        with (patch('carregar_livros_financeiros.check_output',
                    side_effect=['activating', 'active', 'inactive', 'active', 'inactive', 'inactive']) as estado,
              patch('carregar_livros_financeiros.sleep') as aguardar):
            aguardar_outras_cargas()
        self.assertEqual([chamada.args[0][-1] for chamada in estado.call_args_list],
                         list(CARGAS_EM_CURSO) * 3)
        self.assertEqual(aguardar.call_count, 2)

    def test_marcador_e_lancamentos_gravados_na_mesma_transacao(self):
        fonte = ('banco:fork', 2, datetime(2026, 12, 2, tzinfo=timezone.utc))
        escopo = ('10041', 2, '2015')
        plano = [(602, '3.1.2', 3, 'Conta de teste')]
        debito = (1, 7, 1, 'D', 602, 3, '2024-03-02T09:10:00', 0, 12345)
        credito = (1, 7, 1, 'C', 602, 3, '2024-03-02T09:10:00', 0, 8001)
        with closing(sqlite3.connect(':memory:')) as db:
            db.executescript(ESQUEMA)
            gravar_lote(db, None, escopo, fonte, plano, [credito])
            estado = estado_atual(db)
            with self.assertRaises(sqlite3.IntegrityError):
                gravar_lote(db, estado, escopo, fonte, [], [debito, credito])
            self.assertEqual(estado_atual(db), estado)
            self.assertEqual(resumir_livro(db), [('2024-03', 602, '3.1.2', 'C', 0, 1, 1, 8001)])
            gravar_lote(db, estado, escopo, fonte, [], [debito])
            gravar_lote(db, estado_atual(db), escopo, fonte, [], [])
            self.assertEqual(estado_atual(db)[8:], (1, 0))
            self.assertEqual([r[-1] for r in resumir_livro(db)], [8001, 12345])
            aplicar(db, estado_atual(db), 3, fonte[2], [credito[:6]], [(*debito[:-1], 999)],
                    [(602, '6.1.2', 3, 'Conta atualizada')])
            self.assertEqual(estado_atual(db)[8:], (1, 1))
            self.assertEqual(resumir_livro(db), [('2024-03', 602, '6.1.2', 'D', 0, 1, 1, 999)])
            db.execute('DROP TABLE saldos')
            garantir_saldos(db)
            self.assertEqual(resumir_livro(db), [('2024-03', 602, '6.1.2', 'D', 0, 1, 1, 999)])

    def test_captura_retomavel_depende_do_rastreamento_das_tres_tabelas(self):
        cursor = Mock()
        dados = ('RSYS2003_CT', datetime(2026, 12, 2), 17, 'servidor', 'versao')
        cursor.fetchone.side_effect = [dados, (4, 8, None), dados, (4, 8, 7), dados]
        with self.assertRaisesRegex(ValueError, 'Change Tracking'):
            iniciar_snapshot(cursor, '1004')
        with self.assertRaisesRegex(ValueError, 'vencida'):
            iniciar_snapshot(cursor, '1004', watermark=6)
        self.assertEqual(iniciar_snapshot(cursor, '1004', amostra=True)[:2], ('servidor:versao', None))
