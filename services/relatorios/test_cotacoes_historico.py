from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from io import BytesIO
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from cotacoes_conciliar import dimensoes_pendentes, gravar_parametros
from cotacoes_historico import gravar_periodo


class CotacoesPorPeriodo(unittest.TestCase):
    def setUp(self):
        pasta = tempfile.TemporaryDirectory()
        self.addCleanup(pasta.cleanup)
        self.arquivo = Path(pasta.name) / 'cotacoes.sqlite'
        self.agora = datetime(2026, 12, 2, tzinfo=timezone.utc)
        with closing(sqlite3.connect(self.arquivo)) as db, db:
            db.executescript('''
                CREATE TABLE estado(empresa,filial,versao,origem);
                CREATE TABLE progresso(proximo,ultimo);
                INSERT INTO progresso VALUES (20,19);
                CREATE TABLE conciliacao(versao);
                INSERT INTO conciliacao VALUES (10);
                CREATE TABLE cotacoes(pedido,data,cliente,nome_cliente,vendedor_interno,
                    vendedor_externo,nome_interno,nome_externo,valor,margem,telefone1,telefone2,email);
                INSERT INTO cotacoes VALUES
                    (1,'2026-10-01 00:00:00','A1','Cliente 1',5,8,'Interno','Externo','19.99','0.2',NULL,NULL,NULL),
                    (2,'2026-12-01 00:00:00','a1  ','Cliente 1',0,8,NULL,'Externo','20.01','0.3',NULL,NULL,NULL),
                    (3,'2026-12-01 02:00:00','B2','Cliente 2',8,9,NULL,'Externo','33','0.1',NULL,NULL,NULL);
            ''')
            db.execute('INSERT INTO estado VALUES (?, ?, ?, ?)', ('10041', 2, 10, self.agora.isoformat()))

    def test_parametros_preservam_a_validacao_de_bases_antigas_e_alteracoes_reais(self):
        parametros = '["2026", "0", "1"]'
        controle = ('dbo.ParamControle',)
        outra = ('dbo.Vendedores',)
        with closing(sqlite3.connect(self.arquivo)) as db:
            self.assertEqual(dimensoes_pendentes(db, [controle], parametros), [controle])
            with db:
                gravar_parametros(db, parametros)
            self.assertEqual(dimensoes_pendentes(db, [controle, outra], parametros), [outra])
            self.assertEqual(dimensoes_pendentes(db, [controle], '["2026", "1", "1"]'), [controle])

    def consultar(self, vendedor=None, cliente='', *, empresa='10041', agora=None):
        corpo = BytesIO()
        gravar_periodo(self.arquivo, empresa, date(2026, 10, 1), date(2026, 12, 1),
                       vendedor, cliente, corpo, agora=agora or self.agora)
        return json.loads(corpo.getvalue())

    def test_periodo_mantem_o_corte_do_rsys_e_a_projecao(self):
        linhas = self.consultar()
        self.assertEqual(['1', '2'], [linha['CodCotacao'] for linha in linhas])
        self.assertEqual(('19.99', '0.2', 5, 'Interno'),
                         tuple(linhas[0][chave] for chave in ('ValorTotal', 'Margem', 'CodVendedor', 'NomeVendedor')))
        self.assertEqual(['2'], [linha['CodCotacao'] for linha in self.consultar(8, 'A1')])

    def test_rejeita_outra_filial_ou_captura_vencida(self):
        with self.assertRaises(ValueError):
            self.consultar(empresa='1004')
        with self.assertRaises(ValueError):
            self.consultar(agora=self.agora + timedelta(seconds=60))
