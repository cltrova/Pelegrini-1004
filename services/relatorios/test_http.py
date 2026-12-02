from datetime import date, datetime, timedelta, timezone
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
import gzip
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
from time import sleep
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import unittest
from unittest.mock import Mock, patch

from historico import Historico, Registro
from exportacoes_receita import ExportacoesReceita
from servidor import servidor


class ComissoesHttpTest(unittest.TestCase):
    def test_exige_sessao_interna_e_combina_as_duas_fontes(self):
        pasta = TemporaryDirectory()
        self.addCleanup(pasta.cleanup)
        base = Path(pasta.name)
        agora = datetime.now(timezone.utc)
        origem_pedidos = agora - timedelta(seconds=12)
        api = servidor({}, 't' * 48, 0, comissoes=(base, base))
        Thread(target=api.serve_forever, daemon=True).start()
        self.addCleanup(api.server_close)
        self.addCleanup(api.shutdown)
        url = (f'http://127.0.0.1:{api.server_port}/interno/relatorios/comissoes'
               '?cod_empresa_bi=10041&cod_empresa=2&inicio=2026-12-01&fim=2026-12-02'
               '&calcula_st=true&operacao_de=10')
        with self.assertRaises(HTTPError) as anonima:
            urlopen(url, timeout=2)
        self.assertEqual(anonima.exception.code, 401)
        req = Request(url, headers={'Authorization': 'Bearer ' + 't' * 48})
        with self.assertRaises(HTTPError) as incompleta:
            urlopen(req, timeout=2)
        self.assertEqual(incompleta.exception.code, 503)
        with (
            patch('comissoes_replica.consultar', return_value={
                'dados': [{'Vendedor': 10}, {'Vendedor': 11}], 'origem': agora, 'versao': '19'
            }) as apuracao,
            patch('consulta_pedidos_abertos.totais_por_vendedor', return_value={
                'dados': {'por_vendedor': {'10': '90.12'}}, 'origem': origem_pedidos, 'versao': '2:9'
            }) as pedidos,
            urlopen(req, timeout=2) as resposta,
        ):
            self.assertEqual(resposta.headers['X-Data-As-Of'], origem_pedidos.isoformat())
            self.assertEqual(resposta.headers['X-Data-Version'], '19|2:9')
            self.assertEqual(json.load(resposta), [
                {'Vendedor': 10, 'PedidosEmAberto': '90.12'}, {'Vendedor': 11, 'PedidosEmAberto': '0.00'},
            ])
        self.assertEqual(apuracao.call_args.kwargs['filial'], 2)
        self.assertTrue(apuracao.call_args.kwargs['calcula_st'])
        self.assertEqual(pedidos.call_args.kwargs['operacao_de'], 10)


class RelatoriosHttpTest(unittest.TestCase):
    def setUp(self):
        self.files = TemporaryDirectory()
        self.db = Historico(Path(self.files.name), '10041', 2)
        self.server = servidor({'10041': self.db}, 't' * 48, 0)
        thread = Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(self.files.cleanup)
        self.addCleanup(self.db.close)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f'http://127.0.0.1:{self.server.server_port}/interno/relatorios/vendas-perdidas'

    def get(self, query, token='t' * 48):
        return urlopen(Request(self.url + '?' + query, headers={
            'Authorization': 'Bearer ' + token, 'Accept-Encoding': 'gzip',
        }), timeout=2)

    def test_recusa_requisicao_anonima_e_escopo_indisponivel(self):
        with self.assertRaises(HTTPError) as unauthorized:
            self.get('cod_empresa_bi=10041', token='indevido')
        self.assertEqual(unauthorized.exception.code, 401)
        with self.assertRaises(HTTPError) as forbidden:
            self.get('cod_empresa_bi=1004')
        self.assertEqual(forbidden.exception.code, 403)

    def test_sem_leitura_atual_tem_503_em_vez_de_sucesso_vazio(self):
        with self.assertRaises(HTTPError) as unavailable:
            self.get('cod_empresa_bi=10041')
        self.assertEqual(unavailable.exception.code, 503)
        self.assertEqual(json.load(unavailable.exception)['code'], 'DATA_UNAVAILABLE')

    def test_preserva_metadados_da_origem_e_comprime_pagina_grande(self):
        fonte = datetime.now(timezone.utc)
        versao = self.db.publicar(fonte, [
            Registro(2, date.today(), 'A', 1, Decimal('1.20'), {'descricao': 'teste ' * 500}),
        ])
        with self.get('cod_empresa_bi=10041&limit=1') as response:
            self.assertEqual(response.headers['X-Data-Version'], versao)
            self.assertEqual(response.headers['X-Data-As-Of'], fonte.isoformat())
            self.assertEqual(response.headers['Content-Encoding'], 'gzip')
            self.assertEqual(response.headers['Cache-Control'], 'private, no-store')
            self.assertEqual(json.loads(gzip.decompress(response.read()))['linhas'][0]['descricao'], 'teste ' * 500)


class EstoqueHttpTest(unittest.TestCase):
    def setUp(self):
        self.server = servidor({}, 't' * 48, 0, estoque={'1004': object()}, central=Path('/tmp'))
        Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f'http://127.0.0.1:{self.server.server_port}/interno/relatorios/estoque'

    def get(self, query, token='t' * 48):
        return urlopen(Request(self.url + '?' + query, headers={'Authorization': 'Bearer ' + token}), timeout=2)

    def test_consulta_autorizada_transmite_fonte_e_contrato(self):
        origem = datetime.now(timezone.utc)
        with patch('estoque_painel.consultar_visao_geral', return_value={
            'origem': origem, 'versao': '8', 'dados': {'summary': {'sales': 3}, 'options': {}}
        }) as consultar:
            with self.get('cod_empresa_bi=1004&periodo_meses=3&marca=ABC') as resposta:
                self.assertEqual(resposta.headers['X-Data-As-Of'], origem.isoformat())
                self.assertEqual(json.load(resposta)['summary']['sales'], 3)
            self.assertEqual(consultar.call_args.kwargs['marca'], 'ABC')
            self.assertEqual(consultar.call_args.args[1], 3)

    def test_recusa_token_filial_e_filtros_invalidos(self):
        for query, token, status in [
            ('cod_empresa_bi=1004', 'indevido', 401),
            ('cod_empresa_bi=10041', 't' * 48, 403),
            ('cod_empresa_bi=1004&periodo_meses=36', 't' * 48, 422),
            ('cod_empresa_bi=1004&empresa=80', 't' * 48, 422),
        ]:
            with self.subTest(query=query), self.assertRaises(HTTPError) as erro:
                self.get(query, token)
            self.assertEqual(erro.exception.code, status)

    def test_central_aceita_multisselecao_so_depois_de_autorizar_a_empresa(self):
        origem = datetime.now(timezone.utc)
        consulta = 'cod_empresa_bi=1004&painel=central&modo=detalhado&formato=pagina&marca=A&marca=B'
        with patch('central_estoque.consultar_central', return_value={
            'dados': {'origem_dados': origem.isoformat(), 'total_itens': 32}, 'origem': origem, 'versao': '8:9'
        }) as consultar:
            for query, token, status in [(consulta, 'indevido', 401),
                    (consulta.replace('1004','10041'), 't' * 48, 403), (consulta + '&filial=2', 't' * 48, 422)]:
                with self.subTest(query=query), self.assertRaises(HTTPError) as erro:
                    self.get(query, token)
                self.assertEqual(erro.exception.code, status)
            consultar.assert_not_called()
            with self.get(consulta) as resposta:
                self.assertEqual(resposta.headers['X-Data-As-Of'], origem.isoformat())
                self.assertEqual(json.load(resposta)['total_itens'], 32)
            self.assertEqual(consultar.call_args.args[2].listas['marca'], {'a','b'})

    def test_usuarios_simultaneos_compartilham_consulta_sem_misturar_filtros(self):
        origem = datetime.now(timezone.utc)
        def calcular(_base, _meses, **filtros):
            sleep(0.2)
            return {'origem': origem, 'versao': '8', 'dados': {'marca': filtros['marca']}}
        with patch('estoque_painel.consultar_visao_geral', side_effect=calcular) as consultar:
            def ler(marca):
                with self.get('cod_empresa_bi=1004&periodo_meses=3&marca=' + marca) as resposta:
                    return json.load(resposta)['marca']
            with ThreadPoolExecutor(max_workers=8) as pool:
                self.assertEqual(list(pool.map(ler, ['MWM'] * 8)), ['MWM'] * 8)
            self.assertEqual(consultar.call_count, 1)
            self.assertEqual(ler('ZF'), 'ZF')
            self.assertEqual(consultar.call_count, 2)


class ProdutosLinhasHttpTest(unittest.TestCase):
    def test_usa_replica_da_filial_e_nao_mistura_com_painel(self):
        origem = datetime.now(timezone.utc)
        base = Mock()
        base.consultar.return_value = {'origem': origem, 'versao': '1', 'total': 1, 'linhas': [{'movimento': 2}]}
        api = servidor({}, 't' * 48, 0, produtos={'10041': base})
        Thread(target=api.serve_forever, daemon=True).start()
        self.addCleanup(api.server_close)
        self.addCleanup(api.shutdown)
        url = f'http://127.0.0.1:{api.server_port}/interno/relatorios/produtos'
        headers = {'Authorization': 'Bearer ' + 't' * 48}
        query = '?cod_empresa_bi=10041&visao=linhas&limit=5000'
        with urlopen(Request(url + query, headers=headers), timeout=2) as resposta:
            self.assertEqual(json.load(resposta)['linhas'], [{'movimento': 2}])
            self.assertEqual(resposta.headers['X-Data-Version'], '1')
        base.consultar.assert_called_once_with(None, None, 0, 5000, versao=None, somente_linhas=True)
        with self.assertRaises(HTTPError) as erro:
            urlopen(Request(url + query + '&painel=marcas', headers=headers), timeout=2)
        self.assertEqual(erro.exception.code, 422)

    def test_exportacao_em_segundo_plano_so_abre_para_o_dono(self):
        pasta = self.enterContext(TemporaryDirectory())
        disponivel = Event()
        self.addCleanup(disponivel.set)
        base = Mock()

        def gerar(caminho, *_args, **_kwargs):
            if not disponivel.wait(4):
                raise TimeoutError()
            caminho.write_bytes(b'excel de teste')
            return {'total': 4}

        base.exportar_receita.side_effect = gerar
        api = servidor({}, 't' * 48, 0, produtos={'10041': base, '1004': base},
                      exportacoes_receita=ExportacoesReceita(pasta))
        Thread(target=api.serve_forever, daemon=True).start()
        self.addCleanup(api.server_close)
        self.addCleanup(api.shutdown)
        url = f'http://127.0.0.1:{api.server_port}/interno/relatorios/exportacoes-receita'
        headers = {'Authorization': 'Bearer ' + 't' * 48,
                   'X-Relatorio-Usuario': 'aaaaaaaa-0000-0000-0000-000000000001'}
        outro_usuario = headers | {'X-Relatorio-Usuario': 'bbbbbbbb-0000-0000-0000-000000000001'}
        criar = '?cod_empresa_bi=10041&exportacao=iniciar&painel=receita&versao=v1'

        def consultar(query, *, metodo='GET', cabecalho=headers):
            return urlopen(Request(url + query, headers=cabecalho, method=metodo), timeout=2)

        with consultar(criar, metodo='POST') as resposta:
            self.assertEqual(resposta.status, 202)
            tarefa = json.load(resposta)
        with consultar(criar, metodo='POST') as resposta:
            self.assertEqual(json.load(resposta), tarefa)
        consultar_id = '?cod_empresa_bi=10041&exportacao=' + tarefa['id']
        for query, cabecalho, metodo, codigo in (
            (consultar_id, {}, 'GET', 401), (consultar_id, outro_usuario, 'GET', 404),
            (consultar_id.replace('10041', '1004'), headers, 'GET', 404),
            (criar, outro_usuario, 'POST', 429), (consultar_id + '&baixar=1', headers, 'GET', 409),
        ):
            with self.assertRaises(HTTPError) as erro:
                consultar(query, metodo=metodo, cabecalho=cabecalho)
            self.assertEqual(erro.exception.code, codigo)
        disponivel.set()
        for _ in range(40):
            with consultar(consultar_id) as resposta:
                tarefa = json.load(resposta)
            if tarefa['estado'] != 'gerando':
                break
            sleep(0.05)
        self.assertEqual((tarefa['estado'], tarefa['total']), ('pronta', 4))
        with consultar(consultar_id + '&baixar=1') as resposta:
            self.assertEqual(resposta.read(), b'excel de teste')
            self.assertIn('attachment;', resposta.headers['Content-Disposition'])


if __name__ == '__main__':
    unittest.main()
