from contextlib import closing
from datetime import date, datetime
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from distribuidores_movimentos import _preparar
from distribuidores_relatorio import consultar
from servidor import ROTA_DISTRIBUIDORES, servidor


class DistribuidoresRelatorioTest(unittest.TestCase):
    def test_filtros_de_movimento_e_estoque_sem_saldo_ou_sem_cobertura(self):
        with TemporaryDirectory() as pasta:
            estoque = Path(pasta) / 'estoque.sqlite'
            movimento = Path(pasta) / 'movimento.sqlite'
            with closing(sqlite3.connect(estoque)) as db, db:
                db.executescript("""
                    CREATE TABLE origem_estoque(origem,versao);
                    INSERT INTO origem_estoque VALUES ('2026-12-03T04:50:00+00:00','estoque-1');
                    CREATE TABLE estoque_mensal(mes,marca,cod_grupo,grupo,custo_x10000,custo_sem_pedidos_x10000);
                    INSERT INTO estoque_mensal VALUES
                        ('2026-11','ZF','1','Pesado',2000000,2250000),
                        ('2026-10','ZF','2','Leve',1000000,1000000),
                        ('2026-11','MWM','4','Motor',500000,500000),
                        ('2026-09','MWM','4','Motor',500000,500000);
                """)
            with closing(sqlite3.connect(movimento)) as db, db:
                db.executescript("""
                    CREATE TABLE origem_movimentos(origem,versao);
                    INSERT INTO origem_movimentos VALUES ('2026-12-03T04:49:59+00:00','movimento-1');
                """)
                _preparar(db, [
                    ('2026-11-01','ZF','1','Pesado',7,0,1000000,100000,500000,200000,1000000,30000000,0,0),
                    ('2026-11-01','ZF','1','Pesado',8,1,0,0,0,150000,0,0,0,0),
                    ('2026-11-01','ZF','1','Pesado',8,2,200000,0,100000,0,0,0,0,0),
                    ('2026-11-01','ZF','2','Leve',-1,0,500000,0,100000,0,0,0,0,0),
                    ('2026-11-01','ZF','3','Antigo',7,0,0,0,0,200000,0,0,200000,3000000),
                    ('2026-09-01','ZF','2','Leve',7,0,500000,0,100000,0,0,0,0,0),
                ])

            inicio, fim = date(2026, 11, 1), date(2026, 11, 30)
            inteiro = consultar(estoque, movimento, inicio, fim, marcas=('ZF',))
            self.assertEqual(inteiro['versao'], 'estoque-1:movimento-1')
            self.assertEqual(inteiro['origem'].second, 59)
            pesado, leve, antigo = inteiro['dados']
            self.assertEqual((pesado['valor_estoque'], leve['valor_estoque'], antigo['valor_estoque']), (200, 0, None))
            self.assertEqual((pesado['valor_compras'], pesado['prazo_medio_venda'], antigo['prazo_medio_compra']),
                             (20, 30, 15))
            self.assertEqual((pesado['duracao_estoque'], leve['percentual_acumulado_vendas']), (120, 100))

            filtro = consultar(estoque, movimento, inicio, fim, marcas=('ZF',), operacao_de=7, operacao_ate=8,
                               transferencias=True)['dados']
            self.assertEqual([(i['grupo'], i['valor_compras']) for i in filtro], [('Pesado', 35), ('Antigo', 20)])
            sem_pedidos = consultar(estoque, movimento, inicio, fim, marcas=('ZF',), pedidos_abertos=False,
                                    imputar_transferencia_venda=True)['dados'][0]
            self.assertEqual((sem_pedidos['valor_estoque'], sem_pedidos['valor_vendas'], sem_pedidos['valor_compras']),
                             (225, 120, 20))
            setembro = consultar(estoque, movimento, date(2026, 9, 1), date(2026, 9, 30), marcas=('ZF',))
            self.assertEqual(setembro['dados'][0]['valor_estoque'], 0)

            with self.assertRaises(ValueError):
                consultar(estoque, movimento, inicio, date(2026, 11, 20))
            dia = date(2026, 11, 20)
            with patch('distribuidores_relatorio.posicao_no_dia', return_value=[
                ('2026-11', 'ZF', '1', 'Pesado', 1_450_000, 1_550_000),
            ]) as calcular:
                parcial = consultar(estoque, movimento, inicio, dia, marcas=('ZF',),
                                    pedidos_abertos=False, fontes_estoque=(estoque, movimento))
            self.assertEqual(calcular.call_args.args[:4], (estoque, movimento, dia, 'estoque-1'))
            self.assertEqual(parcial['dados'][0]['valor_estoque'], 155)
            self.assertEqual(parcial['dados'][0]['valor_vendas'], 100)

            self._validar_http(estoque, movimento)

    def _validar_http(self, estoque, movimento):
        token = 'x' * 36
        agora = datetime.fromisoformat('2026-12-03T04:50:10+00:00')
        with servidor({}, token, 0, distribuidores=(estoque, movimento)) as api:
            tarefa = Thread(target=api.serve_forever, daemon=True)
            tarefa.start()
            base = f'http://127.0.0.1:{api.server_port}{ROTA_DISTRIBUIDORES}'

            def consultar_http(query, codigo, *, autorizado=True):
                headers = {'Authorization': f'Bearer {token}'} if autorizado else {}
                pedido = Request(f'{base}?{query}', headers=headers)
                if codigo != 200:
                    with self.assertRaises(HTTPError) as erro:
                        urlopen(pedido, timeout=3)
                    with erro.exception as resposta:
                        self.assertEqual(resposta.code, codigo)
                    return
                with urlopen(pedido, timeout=3) as resposta:
                    self.assertEqual(resposta.headers['X-Data-Version'], 'estoque-1:movimento-1')
                    self.assertIn('local;dur=', resposta.headers['Server-Timing'])
                    return json.load(resposta)

            query = 'inicio=2026-11-01&fim=2026-11-30&marcas=ZF'
            try:
                with patch('servidor.datetime') as relogio:
                    relogio.now.return_value = agora
                    consultar_http(f'cod_empresa_bi=1004&{query}', 401, autorizado=False)
                    consultar_http(f'cod_empresa_bi=10041&{query}', 403)
                    consultar_http(f'cod_empresa_bi=1004&{query}&transferencias=sim', 422)
                    consultar_http(f'cod_empresa_bi=1004&{query}&versao=antiga', 409)
                    dados = consultar_http(f'cod_empresa_bi=1004&{query}', 200)
                    self.assertEqual([l['grupo'] for l in dados], ['Pesado', 'Leve', 'Antigo'])
                    compacto = consultar_http(f'cod_empresa_bi=1004&{query}&formato=compacto', 200)
                    self.assertEqual([dict(zip(compacto['colunas'], linha)) for linha in compacto['linhas']], dados)
                    filtrados = consultar_http(f'cod_empresa_bi=1004&{query}&pedidos_abertos=false', 200)
                    self.assertEqual(filtrados[0]['valor_estoque'], 225)
                    relogio.now.return_value = agora.replace(minute=52)
                    consultar_http(f'cod_empresa_bi=1004&{query}', 503)
            finally:
                api.shutdown()
                tarefa.join(timeout=3)
