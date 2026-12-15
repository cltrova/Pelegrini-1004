from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from http.client import HTTPConnection
from threading import Thread
from unittest import TestCase
import json

import duckdb

from grafo_carteira import GrafoCarteira, montar_grafo, periodo_carteira
from produtos_painel import FATOS
from servidor import ROTA_GRAFO, servidor


class GrafoCarteiraTest(TestCase):
    def test_devolucoes_dimensoes_e_clientes_distintos(self):
        inicio, fim = date(2025, 12, 16), date(2026, 12, 15)
        cadastro = {
            '41': ('Oficina A', 'A LTDA', 'Oficina', '', 'São Domingos', 'GO'),
            '55': ('', 'Empresa B', 'OFICINA', '', 'São Domingos', 'MG'),
        }
        dados = montar_grafo('10041', inicio, fim, [
            ('41', 'MAHLE', Decimal('150.00'), fim - timedelta(days=1), 'A'),
            ('41', 'MÁHLE', Decimal('-23.50'), None, None),
            ('41', 'SÓ DEVOLUÇÃO', Decimal('-5.00'), None, None),
            ('55', 'SEM MARCA', Decimal('12.00'), fim, 'B'),
            ('99', 'MAHLE', Decimal('-200.00'), None, None),
        ], cadastro)
        self.assertEqual([(c['codigo'], c['ultimaCompra'], c['faturamentoCentavos']) for c in dados['clientes']],
                         [('41', '2026-12-14', 12150), ('55', '2026-12-15', 1200)])
        self.assertEqual({g['id']: (g['quantidadeClientes'], g['faturamentoCentavos']) for g in dados['grupos']}, {
            'segmento:oficina': (2, 13350), 'cidade:sao domingos · go': (1, 12150),
            'cidade:sao domingos · mg': (1, 1200), 'marca:mahle': (1, 12650),
        })
        self.assertEqual(len(dados['conexoes']), 5)
        self.assertEqual(periodo_carteira(fim), (inicio, fim))
        self.assertEqual(periodo_carteira(date(2024, 2, 29))[0], date(2023, 3, 1))

    def test_consulta_preparada_e_roteamento_por_empresa(self):
        cache = GrafoCarteira()
        agora = datetime.now(timezone.utc)
        hoje = date(2026, 12, 15)

        class Base:
            def __init__(self, empresa, codigo):
                self.empresa = empresa
                self._db = duckdb.connect()
                self._db.execute(f'CREATE TABLE {FATOS} (cod_cliente VARCHAR, chave_marca VARCHAR, '
                                 'receita DECIMAL(14,2), dia DATE, tipo INT, cliente VARCHAR, elegivel BOOLEAN)')
                self._db.executemany(f'INSERT INTO {FATOS} VALUES (?, ?, ?, ?, ?, ?, ?)', [
                    (codigo, 'SKF', '45.20', hoje, 2, 'Cliente', True),
                    (codigo, 'SKF', '-10.00', hoje, 1, 'Cliente', True),
                    (codigo, 'SKF', '99.00', date(2025, 12, 15), 2, 'Anterior', True),
                    (codigo, 'SKF', '888.00', hoje, 2, 'Ignorado', False),
                ])

            def _validar_painel(self, _db, _versao):
                return 'produtos-1', agora

        for empresa, codigo in [('1004', '10'), ('10041', '20')]:
            base = Base(empresa, codigo)
            with base._db:
                cache.atualizar(base, {}, hoje)

        segredo = 'token-interno-de-teste-do-grafo-carteira'
        with servidor({}, segredo, 0, grafo=cache) as api:
            tarefa = Thread(target=api.serve_forever)
            tarefa.start()
            try:
                conexao = HTTPConnection('127.0.0.1', api.server_address[1], timeout=3)
                try:
                    for empresa, codigo in [('1004', '10'), ('10041', '20')]:
                        conexao.request('GET', f'{ROTA_GRAFO}?cod_empresa_bi={empresa}',
                                        headers={'Authorization': f'Bearer {segredo}'})
                        resposta = conexao.getresponse()
                        self.assertEqual(resposta.status, 200)
                        dados = json.loads(resposta.read())
                        self.assertEqual(dados['empresa'], empresa)
                        self.assertEqual([(c['codigo'], c['faturamentoCentavos']) for c in dados['clientes']], [(codigo, 3520)])
                    conexao.request('GET', f'{ROTA_GRAFO}?cod_empresa_bi=10041')
                    resposta = conexao.getresponse()
                    self.assertEqual(resposta.status, 401)
                    resposta.read()
                finally:
                    conexao.close()
            finally:
                api.shutdown()
                tarefa.join()
