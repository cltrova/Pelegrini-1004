from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import duckdb

from distribuidores_movimentos import (
    EPOCA, _compras, _parcelas, _preparar, _receitas, _tipos_estoque, _transferencias_saida,
    preparar_com_conexao,
)


class DistribuidoresMovimentosTest(unittest.TestCase):
    def test_mantem_venda_sem_operacao_e_receita_liquida_da_devolucao(self):
        with duckdb.connect(':memory:') as db:
            db.execute('''CREATE TABLE produtos(tipo INTEGER, dia DATE, codigo VARCHAR, marca VARCHAR, grupo VARCHAR,
                movimento INTEGER, venda DECIMAL(10,4), devolucao DECIMAL(10,4), liquido DECIMAL(10,4),
                custo DECIMAL(10,4), documento INTEGER)''')
            db.execute("INSERT INTO produtos VALUES (2,'2026-11-01','1','MWM','Eaton',17,10,0,9,4,17),"
                       "(1,'2026-11-01','1','MWM','Eaton',18,0,3,-2,1,18),"
                       "(2,'2026-11-01','3','Outra','Outro',19,400,0,400,500,19)")
            db.execute("CREATE TABLE itens AS SELECT 1 produto,'EATON' marca,'E' cod_grupo,'Eaton' grupo")
            db.execute("CREATE TABLE operacoes AS SELECT 18 lancamento,1 produto,7 operacao")
            db.execute("CREATE TABLE parcelas AS SELECT 2 tipo,17 controle,1000 valor,? dias_valor",
                       [1000 * (date(2026, 12, 1) - EPOCA).days])
            dados = _receitas(db).fetchall()
        self.assertEqual(dados, [
            ('2026-11-01', 'EATON', 'E', 'Eaton', -1, 0, 10, 0, 4, 0, 10, 300, 0, 0),
            ('2026-11-01', 'EATON', 'E', 'Eaton', 7, 0, 0, 2, -1, 0, 0, 0, 0, 0),
        ])

    def test_classifica_compra_e_transferencia_e_soma_valores_sem_float(self):
        with sqlite3.connect(':memory:') as db:
            db.execute('CREATE TABLE dimensoes(tabela,registros)')
            db.execute("INSERT INTO dimensoes VALUES ('tipos_operacoes','[[7,0],[8,3],[9,1]]')")
            db.execute('''CREATE TABLE movimentos(data,produto_custo,operacao,valor_total,tipo,afeta_estoque,
                controle,empresa,empresa_estoque,quantidade)''')
            db.execute("""INSERT INTO movimentos VALUES
                ('2026-11-01',1,7,'2.1234',1,1,1,1,1,1),
                ('2026-11-01',1,8,'1.0000',1,1,1,1,1,1),
                ('2026-11-01',1,9,'100',1,1,1,1,1,1),
                ('2026-11-01',1,7,'100',1,1,1,2,1,1)""")
            itens = {1: ('EATON', 'E', 'Eaton')}
            compras = list(_compras(db, itens, {1: Decimal((date(2026, 11, 11) - EPOCA).days)}, _tipos_estoque(db)))
            self.assertEqual([(ln[4], ln[5], ln[9], ln[-1]) for ln in compras],
                             [(7, 0, Decimal('2.1234'), Decimal('21.234')), (8, 1, Decimal(1), 0)])
            venda = (*compras[0][:6], 10008, 0, 6520, 0, 0, 0, 0, 0)
            compra = (*compras[0][:6], 0, 0, 0, 21234, 0, 0, 21234, 212340)
            _preparar(db, [venda, compra])
            self.assertEqual(db.execute('SELECT venda_x10000,compra_x10000,compra_prazo_dias_x10000 '
                                        'FROM movimento_diario').fetchall(), [(10008, 21234, 212340)])

    def test_transferencia_de_saida_tem_classificacao_independente_da_compra(self):
        with sqlite3.connect(':memory:') as db:
            db.execute('''CREATE TABLE movimentos(data,produto_movimento,operacao,valor_total,quantidade,
                custo_fornecedor,tipo,afeta_estoque,empresa,empresa_estoque)''')
            db.execute("""INSERT INTO movimentos VALUES
                ('2026-11-01',1,8,'90',-2,'25.1234',2,1,1,1),
                ('2026-11-01',1,8,'200',2,'25.1234',1,1,1,1),
                ('2026-11-01',1,9,'300',-2,'25.1234',2,1,1,1)""")
            self.assertEqual(list(_transferencias_saida(db, {1: ('EATON', 'E', 'Eaton')}, {8: 3, 9: 1})), [
                ('2026-11-01','EATON','E','Eaton',8,2,90,0,Decimal('50.2468'),0,0,0,0,0),
            ])

    def test_parcelas_ponderam_vencimento_e_excluem_devolucoes_e_outra_filial(self):
        with sqlite3.connect(':memory:') as db:
            db.execute('''CREATE TABLE Duplicatas (Empresa, TipoDuplicata, TipoControle, CodControle,
                ValorDuplicata, DataVencimento, FlagDevolucao)''')
            db.executemany('INSERT INTO Duplicatas VALUES (?,?,?,?,?,?,?)', [
                (1, 2, 2, 7, 10, '1970-01-01', 0),
                (1, 2, 2, 7, 30, '1970-01-11', 0),
                (1, 2, 2, 7, 100, '1970-01-01', 1),
                (2, 2, 2, 7, 100, '1970-01-01', 0),
            ])
            self.assertEqual(_parcelas(db).fetchall(), [(2, 7, 4000, 30000)])

    def test_renova_origem_sem_recarregar_fatos_na_mesma_versao(self):
        instante = datetime(2026, 12, 3, 12, tzinfo=timezone.utc)
        with TemporaryDirectory() as temp, closing(duckdb.connect(':memory:')) as vendas:
            pasta = Path(temp)
            central, retroativo, financeiro, saida = (pasta / n for n in ('central', 'retroativo', 'titulos', 'saida'))
            with closing(sqlite3.connect(central)) as db, db:
                db.execute('CREATE TABLE estado(empresa,identidade)')
                db.execute("INSERT INTO estado VALUES ('1004','central')")
            with closing(sqlite3.connect(retroativo)):
                pass
            with closing(sqlite3.connect(financeiro)) as db, db:
                db.execute('CREATE TABLE replica(empresa,identidade,watermark,origem,reconciliada)')
                db.execute("INSERT INTO replica VALUES ('1004','identidade',7,?,1)", (instante.isoformat(),))
            with closing(sqlite3.connect(saida)) as db, db:
                db.execute('CREATE TABLE origem_movimentos(origem,versao)')
                db.execute('CREATE TABLE movimento_diario(dado)')
                db.execute("INSERT INTO movimento_diario VALUES ('preservado')")
                db.execute("INSERT INTO origem_movimentos VALUES (?,'v2:central:3:estoque:vendas:identidade:7')",
                           ((instante - timedelta(seconds=20)).isoformat(),))
            vendas.execute('CREATE TABLE produtos_revisao(versao VARCHAR, origem TIMESTAMP, confirmado BOOL, proximo_lote DATE)')
            vendas.execute("INSERT INTO produtos_revisao VALUES ('vendas',?,true,NULL)", [instante.replace(tzinfo=None)])
            with (patch('distribuidores_movimentos.estado_catalogo', return_value=(3, instante)),
                  patch('distribuidores_movimentos.estado_retroativo', return_value=(instante, 'estoque')),
                  patch('distribuidores_movimentos._catalogo') as reconstruir):
                self.assertEqual(preparar_com_conexao(central, retroativo, vendas, financeiro, saida, instante=instante), 1)
                reconstruir.assert_not_called()
            with closing(sqlite3.connect(saida)) as db:
                self.assertEqual(db.execute('SELECT origem FROM origem_movimentos').fetchone(), (instante.isoformat(),))
                self.assertEqual(db.execute('SELECT dado FROM movimento_diario').fetchone(), ('preservado',))
