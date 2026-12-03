from contextlib import closing
from datetime import date, datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import MagicMock, patch

from central_estoque import consultar_catalogo, consultar_central, ler_filtros
from historico import RelatorioVencido


HOJE = date(2026, 12, 2)


def inserir(db, produto, filial, descricao, quantidade, custo, local, ultima=None, grupo='Motor'):
    registro = dict(cod_empresa_bi='10041', cod_empresa=str(filial), cod_produto=str(produto), empresa=f'Casa {filial}',
                    produto=descricao, grupo=grupo, marca='Marca', linha='Linha', localizacao_produto=local,
                    quantidade_estoque=str(quantidade), custo_medio=str(custo), valor_estoque=str(quantidade * custo),
                    custo_fornecedor='0', custo_ultima_compra='0', data_ultima_venda=ultima)
    db.execute('INSERT INTO itens VALUES (?,?,1,?)', (produto, filial, json.dumps(registro)))


class PaginaCentralTest(unittest.TestCase):
    def setUp(self):
        self.db = self.enterContext(closing(sqlite3.connect(':memory:')))
        self.db.execute('CREATE TABLE itens(produto,filial,ordinal,registro)')
        inserir(self.db, 7, 2, 'Árvore', 1, 10, 'A', '2026-12-01')
        inserir(self.db, 7, 3, 'Árvore', 6, 20, 'B', '2026-11-24')
        inserir(self.db, 8, 2, 'Bomba', 0, 10, 'A')
        inserir(self.db, 8, 3, 'Bomba', 0, 10, None, grupo='Motor')
        self.consumos = {(2, 7): (1, date(2026, 11, 27)), (3, 7): (1, date(2026, 10, 1))}

    def pagina(self, modo, **extra):
        params = {'modo': [modo], 'formato': ['pagina'], **extra}
        return consultar_catalogo(self.db, '10041', ler_filtros(params, '10041'), self.consumos, HOJE)

    def test_reaproveita_projecao_sem_reaproveitar_origem_ou_versao_vencida(self):
        instante = datetime(2026, 12, 2, 15, tzinfo=timezone.utc)
        with TemporaryDirectory() as temp:
            pasta = Path(temp)
            caminho = pasta / 'central-10041.sqlite'
            self.db.commit()
            with closing(sqlite3.connect(caminho)) as destino, destino:
                self.db.backup(destino)
                destino.execute('CREATE TABLE estado(empresa,identidade,watermark,origem,carregado,reconciliado)')
                destino.execute("INSERT INTO estado VALUES ('10041','catalogo',2,?,1,1)", (instante.isoformat(),))
            base = MagicMock()
            base.empresa = '10041'
            base._db.cursor.return_value.execute.return_value.fetchone.return_value = ('movimentos',)
            filtros = ler_filtros({'modo': ['consolidado'], 'formato': ['pagina']}, '10041')
            origem = instante
            with (patch('central_estoque.origem_reconciliada', side_effect=lambda *_: (origem, '3')),
                  patch('central_estoque.consumo_recente', return_value=self.consumos) as consumo):
                primeira = consultar_central(base, pasta, filtros, instante=instante)
                origem = instante + timedelta(seconds=8)
                with closing(sqlite3.connect(caminho)) as destino, destino:
                    destino.execute('UPDATE estado SET origem=?', (origem.isoformat(),))
                segunda = consultar_central(base, pasta, filtros, instante=origem)
                self.assertEqual(primeira['dados']['itens'], segunda['dados']['itens'])
                self.assertEqual(segunda['dados']['origem_dados'], origem.isoformat())
                consumo.assert_called_once()
                with closing(sqlite3.connect(caminho)) as destino, destino:
                    destino.execute('UPDATE estado SET watermark=4')
                terceira = consultar_central(base, pasta, filtros, instante=origem)
                self.assertEqual(terceira['versao'], '4:3')
                self.assertEqual(consumo.call_count, 2)
                with self.assertRaises(RelatorioVencido):
                    consultar_central(base, pasta, filtros, instante=origem + timedelta(seconds=60))

    def test_consolidado_pagina_produto_e_retorna_as_filiais_da_pagina(self):
        pagina = self.pagina('consolidado', tamanho_pagina=['1'])
        self.assertEqual((pagina['total_registros'], pagina['total_itens'], pagina['total_paginas']), (4, 2, 2))
        self.assertEqual([x['cod_empresa'] for x in pagina['itens']], [2, 3])
        self.assertEqual([x['cod_empresa_bi'] for x in pagina['itens']], [10041, 10041])
        self.assertEqual([x['quantidade_consolidada'] for x in pagina['itens']], [7, 7])
        self.assertEqual(pagina['itens'][0]['custo_medio_consolidado'], 130 / 7)
        self.assertEqual(pagina['opcoes']['localizacoes'], ['A', 'B'])
        self.assertEqual(self.pagina('consolidado', tamanho_pagina=['1'], pagina=['2'])['itens'][0]['situacao'], 'out')

    def test_filtros_sao_aplicados_ao_grupo_de_linhas_e_filial_antes_de_pagina(self):
        consolidado = self.pagina('consolidado', quantidade_min=['7'], ultima_venda_ini=['2026-11-30'])
        self.assertEqual(consolidado['totais']['valor_estoque'], 130)
        detalhado = self.pagina('detalhado', quantidade_min=['7'])
        self.assertEqual(detalhado['total_itens'], 0)
        detalhado = self.pagina('detalhado', filial=['2'], localizacao=['A', 'B'], situacao=['critical'])
        self.assertEqual([(r['cod_empresa'], r['situacao']) for r in detalhado['itens']], [(2, 'critical')])
        sem_data = self.pagina('detalhado', ultima_venda_sem_data=['true'])
        self.assertEqual(sem_data['total_itens'], 2)
        self.assertEqual(self.pagina('consolidado', grupo=['motor'], produto=['ÁRV'])['total_itens'], 1)

    def test_filtros_fora_do_escopo_nao_viram_consulta_aberta(self):
        for extra in ({'filial': ['1']}, {'pagina': ['1','2']}, {'tamanho_pagina': ['10000']},
                      {'custo_medio_min': ['NaN']}, {'ultima_compra_ini': ['2026-12-40']}):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                self.pagina('detalhado', **extra)
