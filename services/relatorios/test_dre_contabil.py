from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from carregar_financeiro import ESQUEMA, gravar_lote
from dre_contabil import CONTA_AJUSTES_ANTERIORES, apurar_livro, consultar, consultar_livro, consultar_patrimonio, grupo_contabil
from historico import RelatorioVencido


class DreContabilTest(unittest.TestCase):
    def test_patrimonio_conserva_conta_filial_debitos_creditos_e_saldos_sem_valor(self):
        diretorio = Path(self.enterContext(TemporaryDirectory()))
        origem = datetime(2026, 1, 1, tzinfo=timezone.utc)
        plano = [(1, '1.1.1.01', 4, 'Caixa'), (2, '2.1.1.01', 4, 'Fornecedores'),
                 (3, '3.1.1.01', 4, 'Receitas')]
        for f in (2, 3):
            data = '2025-12-31T00:00:00'
            linhas = [(150, 1, 1, 'C', 2, 1, data, 1, 100*f),
                      (1, 1, 2, 'D', 1, 2, data, 0, 100*f),
                      (1, 1, 3, 'D', 1, 2, data, None, None),
                      (1, 1, 4, 'C', 3, 1, data, 0, 500*f),
                      (1, 1, 5, 'C', 2, 1, '2025-11-30', 0, 500*f)]
            arquivo = diretorio / f'livro-10041-{f}-2015.sqlite'
            with closing(sqlite3.connect(arquivo)) as db:
                db.executescript(ESQUEMA)
                gravar_lote(db, None, ('10041', f, '2015'), ('origem', 1, origem), plano, linhas)
                with db:
                    db.execute('UPDATE estado SET carregado=1,reconciliado=1')
        dados = consultar_patrimonio(diretorio, '10041', 2, inicio=date(2025, 12, 1), instante=origem)['dados']
        self.assertEqual([(d['filial'],d['codigo'],d['tipo'],d['gravacao'],d['centavos'],d['quantidade'],d['com_valor'])
                          for d in dados], [(2,'1.1.1.01','D',None,None,1,0), (2,'1.1.1.01','D',0,200,1,1),
                                           (2,'2.1.1.01','C',1,200,1,1)])
        with self.assertRaises(RelatorioVencido):
            consultar_patrimonio(diretorio, '10041', 2, instante=origem+timedelta(seconds=60))

    def test_classifica_o_mesmo_prefixo_pelos_planos_de_cada_casa(self):
        codigo = '3.1.1.01.03.00100'
        self.assertEqual(grupo_contabil('1004', codigo, 'Venda de veículos'), 'Receitas')
        self.assertEqual(grupo_contabil('10041', codigo, 'Juros recebidos'), 'Receitas Financeiros')
        self.assertEqual(grupo_contabil('1004', '3.1.1.01.01.00242', '(-) Devoluções de vendas'), 'Devoluções')
        self.assertEqual(grupo_contabil('1004', '3.1.2.01.01.00402', 'Custo de serviços'), 'Custos de Vendas de Serviços')

    def test_aceita_somente_livro_reconciliado_atual_e_encerramento_anual(self):
        arquivo = Path(self.enterContext(TemporaryDirectory())) / 'livro.sqlite'
        origem = datetime(2026, 1, 1, tzinfo=timezone.utc)
        with closing(sqlite3.connect(arquivo)) as db, db:
            db.executescript(ESQUEMA)
            db.execute('INSERT INTO estado VALUES (1,?,?,?,?,?,?,?,?,?)',
                       ('1004',1,'2014','origem',10,origem.isoformat(),None,1,0))
        with self.assertRaises(RelatorioVencido):
            consultar_livro(arquivo,'1004',1,instante=origem)
        with closing(sqlite3.connect(arquivo)) as db, db:
            db.execute('UPDATE estado SET reconciliado=1')
        self.assertEqual(consultar_livro(arquivo,'1004',1,instante=origem)['dados'], [])
        with self.assertRaises(RelatorioVencido):
            consultar_livro(arquivo,'1004',1,instante=origem + timedelta(seconds=60))
        with closing(sqlite3.connect(arquivo)) as db, db:
            db.execute("INSERT INTO livro VALUES(150,7,1,'D',3,2,'2025-12-01',0,1000)")
        with self.assertRaisesRegex(RelatorioVencido, 'lote de encerramento'):
            consultar_livro(arquivo,'1004',1,instante=origem)

    def test_resultado_preserva_o_plano_antigo_e_separa_encerramentos_pela_chave(self):
        data = '2025-12-31T00:00:00'
        contas = [(3, '3.0.0.01', 6, 'Receita'), (6, '6.1.1.03', 4, 'Despesas diversas'),
                  (1, '1.0.0.00', 6, 'Caixa'), (9, CONTA_AJUSTES_ANTERIORES, 6, 'Ajustes de Exercícios Anteriores')]
        linhas = [(1, 1, 1, 'C', 3, 1, data, 1, 10000),
                  (1, 1, 1, 'D', 1, 3, data, 0, 10000),
                  (1, 2, 1, 'D', 6, 1, data, 0, 1234),
                  (150, 7, 1, 'D', 3, 1, data, 0, 10000),
                  (150, 7, 2, 'C', 6, 1, data, 0, 1234),
                  (150, 8, 1, 'C', 3, 1, data, 0, 24), (1, 9, 1, 'D', 9, 1, data, 0, 149)]
        diretorio = Path(self.enterContext(TemporaryDirectory()))
        with closing(sqlite3.connect(diretorio / 'livro-1004-1-historico.sqlite')) as db:
            db.executescript(ESQUEMA)
            fonte = ('origem', 10, datetime(2026, 1, 1, tzinfo=timezone.utc))
            gravar_lote(db, None, ('1004', 1, '2014'), fonte, contas, linhas)
            self.assertEqual(apurar_livro(db, [(150, 7), (150, 7)]),
                             [('2025-12', '3.0.0.01', 6, 'Receita', 10024, 2),
                              ('2025-12', '6.1.1.03', 4, 'Despesas diversas', -1234, 1),
                              ('2025-12', CONTA_AJUSTES_ANTERIORES, 6, 'Ajustes de Exercícios Anteriores', -149, 1)])
            self.assertEqual(apurar_livro(db, [(150, 7)], fim=date(2025, 11, 30)), [])
            with db:
                db.execute('DELETE FROM livro WHERE lote=150 AND numero=8')
                db.execute('UPDATE saldos SET centavos=centavos-24 WHERE conta=3 AND tipo=\'C\' AND gravacao=0')
                db.execute('UPDATE estado SET carregado=1,reconciliado=1')
        resultado = consultar(diretorio, '1004', 1, instante=fonte[2], somente_resultado=True)
        self.assertEqual(resultado['dados'], [dict(cod_empresa_bi='1004', filial=1, ano_mes='2025-12', centavos=8617)])
