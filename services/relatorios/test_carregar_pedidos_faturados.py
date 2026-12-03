from contextlib import closing, contextmanager
import json
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from unittest import TestCase
from unittest.mock import Mock, patch

from pymssql import OperationalError

from carregar_pedidos_faturados import (_ajustar_janela, _atualizar_fatos, _gravar_pagina, carregar, estado_atual, ler_fatos,
                                        ler_linhas, ler_metas_locais, preparar, revisao_conteudo, sincronizar,
                                        sincronizar_com_reabertura)
from conferir_carga_comissoes import pronta
from consulta_pedidos_faturados import consultar
from historico import RelatorioVencido, VersaoTrocada
from pedidos_faturados import apurar, apurar_fatos
from pedidos_faturados_rsys import CHAVES, ler_paginas
from servidor import ROTA_PEDIDOS_FATURADOS, servidor


DIA = date(2026, 12, 2)
FIM = DIA + timedelta(days=1)
ORIGEM = datetime(2026, 12, 2, tzinfo=timezone.utc)
META = (Decimal(2), Decimal(1), Decimal(11), Decimal('1200.00'))


def movimento(codigo):
    return (Decimal(2), 'Chevrolet', Decimal(2), Decimal(31), datetime(2026,12,2,8), Decimal(40), '001',
            'Cliente', None, None, None, Decimal(11), 'Vendedora', '00109', Decimal('10.05'), None,
            Decimal('10.05'), Decimal('0.00'), None, None, Decimal('6.1225'), Decimal('1.00000000'), Decimal('1.000'), codigo)


@contextmanager
def fonte(*_):
    yield object(), ('origem:pedidos-faturados-v1', 2, ORIGEM)


class CarregarFaturadosTest(TestCase):
    def test_reusa_sessao_e_retoma_o_lote_depois_de_queda_no_tunel(self):
        ultimo = date(2027, 1, 2)
        primeira = movimento(7)
        segunda = (*primeira[:3], 32, datetime.combine(ultimo, datetime.min.time()), *primeira[5:-1], 8)
        conexoes = [Mock(), Mock(), Mock()]
        conectar = Mock(side_effect=conexoes)
        chamadas = []

        def proximo(_cur, _empresa, _filial, desde=None, *, descendente=False):
            return ultimo if descendente or (desde is not None and desde > DIA) else DIA

        def paginas(cur, _empresa, _filial, inicio, _fim):
            chamadas.append((cur, inicio))
            yield [primeira if inicio == DIA else segunda]
            if len(chamadas) == 2:
                raise OperationalError((20017, 'Conexão interrompida'))

        with (closing(sqlite3.connect(':memory:')) as db,
              patch('carregar_pedidos_faturados.iniciar_leitura', return_value=('origem', 2, ORIGEM)),
              patch('carregar_pedidos_faturados.tem_notas', return_value=True),
              patch('carregar_pedidos_faturados.proximo_dia', side_effect=proximo),
              patch('carregar_pedidos_faturados.ler_paginas', side_effect=paginas),
              patch('carregar_pedidos_faturados.ler_metas', return_value=[META]) as metas,
              patch('carregar_pedidos_faturados.sleep') as pausas):
            carregar(db, '10041', 2, conectar)
            self.assertIsNone(estado_atual(db)['proximo'])
            self.assertEqual([linha[3] for linha in ler_linhas(db, DIA, ultimo+timedelta(days=1))], [31, 32])
            self.assertEqual(db.execute('SELECT COUNT(*) FROM fatos').fetchone()[0], 2)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM metas').fetchone()[0], 2)
        self.assertEqual(conectar.call_count, 3)
        self.assertEqual(chamadas, [(conexoes[1].cursor.return_value, DIA),
                                   (conexoes[1].cursor.return_value, ultimo),
                                   (conexoes[2].cursor.return_value, ultimo)])
        self.assertEqual(metas.call_count, 3)
        self.assertEqual([args for args, _ in pausas.call_args_list], [(8,), (8,)])
        for conexao in conexoes:
            conexao.close.assert_called_once()
            conexao.cursor.return_value.execute.assert_called_once_with('ROLLBACK TRANSACTION')

    def test_ajusta_janela_e_preserva_fatos_e_metas_na_virada_do_mes(self):
        primeiro = date(2026, 11, 1)
        ultimo = date(2026, 12, 30)
        dias = [primeiro, date(2026, 11, 15), date(2026, 11, 30), date(2026, 12, 1), ultimo]
        brutos = []
        for numero, dia in enumerate(dias, 1):
            linha = list(movimento(numero))
            linha[3], linha[4] = numero, datetime.combine(dia, datetime.min.time())
            brutos.append(tuple(linha))

        def proximo(_cursor, _empresa, _filial, desde=None, *, descendente=False):
            return (ultimo if descendente else
                    next((dia for dia in dias if desde is None or dia >= desde), None))

        def paginas(_cursor, _empresa, _filial, inicio, fim):
            yield [linha for linha in brutos if inicio <= linha[4].date() < fim]

        with (closing(sqlite3.connect(':memory:')) as db,
              patch('carregar_pedidos_faturados._leitura', fonte),
              patch('carregar_pedidos_faturados.tem_notas', return_value=True),
              patch('carregar_pedidos_faturados.proximo_dia', side_effect=proximo),
              patch('carregar_pedidos_faturados.ler_metas', return_value=[META]) as metas,
              patch('carregar_pedidos_faturados.ler_paginas', side_effect=paginas) as ler,
              patch('carregar_pedidos_faturados.sleep') as pausas):
            carregar(db, '10041', 2, None)
            self.assertEqual([(args[-2], args[-1]) for args, _ in ler.call_args_list], [
                (primeiro, date(2026, 11, 16)),
                (date(2026, 11, 30), date(2026, 12, 1)),
                (date(2026, 12, 1), date(2026, 12, 16)),
                (ultimo, ultimo + timedelta(days=1)),
            ])
            self.assertEqual(metas.call_count, 2)
            self.assertEqual([args for args, _ in pausas.call_args_list], [(8,), (8,), (8,)])
            self.assertEqual(list(ler_linhas(db, primeiro, ultimo + timedelta(days=1))),
                             [list(linha[:-1]) for linha in brutos])
            self.assertIsNone(estado_atual(db)['proximo'])
        self.assertEqual(_ajustar_janela(14, 5600), 10)

    def test_consulta_paginada_conserva_o_recorte_total_e_recusa_filial_invalida(self):
        with TemporaryDirectory() as pasta:
            diretorio = Path(pasta)
            agora = datetime.now(timezone.utc)
            venda = movimento(7)
            venda2 = (*venda[:3], Decimal(32), venda[4]+timedelta(days=1), *venda[5:-1], 8)
            devolucao = (*venda[:2], Decimal(1), *venda[3:-1], 10)
            with closing(sqlite3.connect(diretorio/'faturados-10041-2.sqlite')) as db:
                preparar(db)
                with db:
                    db.execute('INSERT INTO estado VALUES (1,?,?,?,?,?,NULL,NULL,1)', ('10041',2,'origem',2,agora.isoformat()))
                    db.execute('INSERT INTO metas VALUES (?,?)', ('2026-12','[[2,1,11,"1200.00"],[2,2,101,"200.00"]]'))
                    _gravar_pagina(db, [venda,venda2,devolucao])
                    _atualizar_fatos(db, [(2,31),(2,32),(1,31)])
                esperado = apurar('10041',ler_linhas(db,DIA,FIM+timedelta(days=1)),ler_metas_locais(db,'2026-12','2026-12'))
            primeira = consultar(diretorio,'10041',2,limite=2,agora=agora)
            segunda = consultar(diretorio,'10041',2,limite=2,offset=2,versao=primeira['versao'],agora=agora)
            self.assertCountEqual(primeira['dados']['itens']+segunda['dados']['itens'], esperado)
            self.assertEqual((primeira['dados']['total'],primeira['dados']['pedidos']), (3,2))
            self.assertEqual(primeira['dados']['vendas'], Decimal('40.20'))
            self.assertEqual(primeira['dados']['devolucoes'], Decimal('10.05'))
            self.assertEqual(consultar(diretorio,'10041',2,fim=DIA,agora=agora)['dados']['vendas'], Decimal('20.10'))
            dashboard = consultar(diretorio,'10041',2,visao='dashboard',agora=agora)['dados']
            self.assertEqual(dashboard, dict(empresa='10041', filial=2, registros=3, clientes=1,
                movimentos_venda=2, pedidos_distintos=1, vendedores=[
                    dict(codigo='11', nome='MARCIO', meta=Decimal('1200.00'), movimentos=2,
                         faturado=Decimal('40.20'), devolucoes=Decimal('10.05')),
                ]))
            metas = consultar(diretorio, '10041', 2, visao='metas', agora=agora)['dados']
            self.assertEqual(metas['periodoDisponivel'], dict(inicio=DIA.isoformat(), fim=FIM.isoformat(),
                                                            ultimoAno='2026', ultimoMes='12'))
            self.assertEqual(metas['vendedores'], [dict(codigo='11', nome='MARCIO', meta=Decimal('1200'),
                faturado=sum((item['Valor_Real'] for item in esperado), Decimal(0)))])
            minhas_metas = consultar(diretorio, '10041', 2, visao='metas', vendedores=['99'], agora=agora)['dados']
            self.assertEqual(minhas_metas['vendedores'], [])
            self.assertEqual(minhas_metas['vendedoresDisponiveis'], [{'codigo': '11', 'nome': 'MARCIO'}])
            self.assertEqual(minhas_metas['periodoDisponivel'], metas['periodoDisponivel'])
            carteira = consultar(diretorio, '10041', 2, visao='clientes', agora=agora)['dados']
            cliente, = carteira['clientes']
            devolvido = sum(abs(item['ValorDevolucao']) for item in esperado if item['tipo'] == 'DEVOLUCAO')
            receita_vendas = sum(abs(item['ValorVenda']) for item in esperado if item['tipo'] == 'PEDIDO')
            self.assertEqual(cliente['codigo'], '001')
            self.assertEqual(cliente['faturamentoLiquido'], receita_vendas - devolvido)
            self.assertEqual(cliente['totalDevolucoes'], devolvido)
            self.assertEqual(cliente['totalPedidos'], 2)
            self.assertEqual(cliente['ticketMedio'], float(receita_vendas / 2))
            self.assertEqual(cliente['participacao'], 100.0)
            self.assertIsInstance(cliente['participacao'], float)
            self.assertEqual(cliente['primeiraCompra'], DIA.isoformat())
            self.assertEqual(carteira['evolucaoTop5'], [{
                'mes': '2026-12', 'total': receita_vendas-devolvido, '001': receita_vendas-devolvido,
            }])
            self.assertEqual(carteira['vendedoresDisponiveis'], [{'codigo': '11', 'nome': 'MARCIO'}])
            geo = consultar(diretorio, '10041', 2, inicio=DIA, fim=FIM, visao='geografia', agora=agora)['dados']
            total_centavos = int((receita_vendas - devolvido) * 100)
            self.assertEqual(geo['primeiroDia'], DIA.isoformat())
            self.assertEqual(geo['meses'], [('2026-12', None, None, total_centavos, 0)])
            self.assertEqual(geo['clientes'], [('001', None, None, 'Cliente', None, FIM.isoformat(), total_centavos,
                                                DIA.isoformat(), DIA.isoformat(), 2, total_centavos*10000)])
            geo_filtrada = consultar(diretorio, '10041', 2, inicio=DIA, fim=FIM, vendedores=['99'],
                                    visao='geografia', agora=agora)['dados']
            self.assertEqual(geo_filtrada['clientes'], [])
            self.assertEqual(geo_filtrada['meses'], [])
            self.assertEqual(geo_filtrada['vendedoresDisponiveis'], [{'codigo': '11', 'nome': 'MARCIO'}])
            posterior = consultar(diretorio,'10041',2,inicio=FIM,visao='clientes',agora=agora)['dados']['clientes'][0]
            posteriores = consultar(diretorio,'10041',2,inicio=FIM,agora=agora)['dados']['pedidos']
            self.assertEqual(posterior['totalPedidos'], posteriores)
            self.assertEqual(posterior['primeiraCompra'], DIA.isoformat())
            geo_posterior = consultar(diretorio,'10041',2,inicio=FIM,fim=FIM,visao='geografia',agora=agora)['dados']
            compra_atual, = geo_posterior['clientes']
            self.assertEqual(compra_atual[7:], (FIM.isoformat(), FIM.isoformat(), posterior['totalPedidos'],
                                                int(posterior['faturamentoLiquido'] * 1_000_000)))

            filtrada = consultar(diretorio,'10041',2,visao='clientes',vendedores=['99'],agora=agora)['dados']
            self.assertEqual(filtrada['clientes'], [])
            self.assertEqual(filtrada['vendedoresDisponiveis'], carteira['vendedoresDisponiveis'])
            so_devolucoes = consultar(diretorio,'10041',2,visao='dashboard',vendedores=['11'],
                                     movimento=1,agora=agora)['dados']
            self.assertEqual((so_devolucoes['registros'],so_devolucoes['movimentos_venda']), (1,0))
            self.assertEqual(so_devolucoes['vendedores'][0]['meta'], 0)
            sem_vendas = consultar(diretorio,'10041',2,visao='dashboard',vendedores=['99'],agora=agora)['dados']
            self.assertEqual((sem_vendas['registros'],sem_vendas['vendedores']), (0,[]))
            with self.assertRaises(RelatorioVencido):
                consultar(diretorio,'10041',2,agora=agora+timedelta(seconds=60))
            with self.assertRaises(VersaoTrocada):
                consultar(diretorio,'10041',2,versao='anterior',agora=agora)
            api = servidor({},'x'*48,0,pedidos_faturados=diretorio)
            Thread(target=api.serve_forever,daemon=True).start()
            self.addCleanup(api.server_close)
            self.addCleanup(api.shutdown)
            url = f'http://127.0.0.1:{api.server_port}{ROTA_PEDIDOS_FATURADOS}?cod_empresa_bi=10041&cod_empresa='
            auth = {'Authorization':'Bearer '+'x'*48}
            with self.assertRaises(HTTPError) as anonimo:
                urlopen(url+'2',timeout=2)
            self.assertEqual(anonimo.exception.code,401)
            with self.assertRaises(HTTPError) as filial_invalida:
                urlopen(Request(url+'1',headers=auth),timeout=2)
            self.assertEqual(filial_invalida.exception.code,422)
            with urlopen(Request(url+'2&limit=1',headers=auth),timeout=2) as resposta:
                self.assertEqual(resposta.headers['X-Data-Version'], primeira['versao'])
            with urlopen(Request(url+'2&visao=dashboard&movimento=2',headers=auth),timeout=2) as resposta:
                self.assertEqual(resposta.headers['X-Data-Version'], primeira['versao'])
                self.assertEqual(json.load(resposta)['movimentos_venda'], 2)
            with urlopen(Request(url+'2&visao=clientes',headers=auth),timeout=2) as resposta:
                self.assertEqual(resposta.headers['X-Data-Version'], primeira['versao'])
                self.assertEqual(len(json.load(resposta)['clientes']), 1)
            with self.assertRaises(HTTPError) as filtro_invalido:
                urlopen(Request(url+'2&visao=lista&movimento=2',headers=auth),timeout=2)
            self.assertEqual(filtro_invalido.exception.code,422)

            from preparar_carteira_historica import FUSO, INICIO, obter, preparar as preparar_carteira
            fim_carteira = agora.astimezone(FUSO).date()
            with closing(sqlite3.connect(diretorio/'faturados-10041-2.sqlite')) as db, db:
                db.execute('CREATE TABLE versao_fatos (id INTEGER PRIMARY KEY, revisao TEXT)')
                db.execute("INSERT INTO versao_fatos VALUES (1, 'versao-inicial')")
            preparar_carteira(diretorio, '10041', 2, fim_carteira)
            for visao in ('dashboard', 'clientes', 'geografia', 'metas'):
                salvo = obter(diretorio, '10041', 2, fim_carteira, 'origem', agora, visao)
                resposta_cache = consultar(diretorio, '10041', 2, visao=visao,
                                           inicio=INICIO, fim=fim_carteira, agora=agora)
                self.assertIsNotNone(salvo)
                self.assertEqual(salvo, resposta_cache)
                self.assertIsNone(obter(diretorio, '10041', 2, fim_carteira, 'outra-origem', agora, visao))
                self.assertIsNone(obter(diretorio, '10041', 2, fim_carteira, 'origem', agora + timedelta(seconds=61), visao))
            somente_devolucoes = consultar(diretorio, '10041', 2, visao='dashboard', inicio=INICIO,
                                          fim=fim_carteira, movimento=1, agora=agora)['dados']
            self.assertEqual(somente_devolucoes['movimentos_venda'], 0)
            somente_equipe = consultar(diretorio, '10041', 2, visao='dashboard', inicio=INICIO,
                                      fim=fim_carteira, vendedores=['99'], agora=agora)['dados']
            self.assertEqual(somente_equipe['vendedores'], [])
            for visao in ('clientes', 'geografia'):
                for vendedores in (['11'], ['99']):
                    recorte = dict(visao=visao, inicio=INICIO, fim=fim_carteira, vendedores=vendedores, agora=agora)
                    esperado = consultar(diretorio, '10041', 2, **recorte, usar_preparada=False)
                    self.assertEqual(consultar(diretorio, '10041', 2, **recorte), esperado)
            metas_salvas = consultar(diretorio, '10041', 2, visao='metas', inicio=INICIO,
                                     fim=fim_carteira, vendedores=['99'], agora=agora)['dados']
            metas_totais = obter(diretorio, '10041', 2, fim_carteira, 'origem', agora, 'metas')['dados']
            self.assertEqual(metas_salvas['vendedores'], [])
            self.assertEqual(metas_salvas['vendedoresDisponiveis'], metas_totais['vendedoresDisponiveis'])
            with closing(sqlite3.connect(diretorio/'faturados-10041-2.sqlite')) as db, db:
                db.execute('UPDATE estado SET watermark=3')
            with patch('consulta_pedidos_faturados.consultar', side_effect=AssertionError):
                preparar_carteira(diretorio, '10041', 2, fim_carteira)
            atualizado = obter(diretorio, '10041', 2, fim_carteira, 'origem', agora, 'clientes')
            self.assertTrue(atualizado['versao'].startswith('origem:3@'))
            leitura_recente = agora + timedelta(seconds=61)
            with closing(sqlite3.connect(diretorio/'faturados-10041-2.sqlite')) as db, db:
                db.execute('UPDATE estado SET origem=?, watermark=4', (leitura_recente.isoformat(),))
            with patch('consulta_pedidos_faturados._clientes', side_effect=AssertionError):
                resposta = consultar(diretorio, '10041', 2, visao='clientes', inicio=INICIO,
                                     fim=fim_carteira, agora=leitura_recente)
            self.assertEqual(resposta['dados'], atualizado['dados'])
            self.assertEqual(resposta['origem'], leitura_recente)
            self.assertTrue(resposta['versao'].startswith('origem:4@'))
            with closing(sqlite3.connect(diretorio/'faturados-10041-2.sqlite')) as db, db:
                db.execute("UPDATE versao_fatos SET revisao='versao-nova'")
            recorte = dict(visao='clientes', inicio=INICIO, fim=fim_carteira)
            with patch('consulta_pedidos_faturados._clientes', side_effect=AssertionError):
                anterior = consultar(diretorio, '10041', 2, agora=leitura_recente, **recorte)
                self.assertEqual(anterior['origem'], agora)
                self.assertEqual(anterior['dados'], {**atualizado['dados'], 'atualizando': True})
                limite = agora + timedelta(minutes=5)
                with closing(sqlite3.connect(diretorio/'faturados-10041-2.sqlite')) as db, db:
                    db.execute('UPDATE estado SET origem=?', (limite.isoformat(),))
                with self.assertRaisesRegex(RelatorioVencido, 'histórica em preparação'):
                    consultar(diretorio, '10041', 2, agora=limite, **recorte)
                arquivo_cache = diretorio / 'carteira-historica-10041-2.json'
                cache = json.loads(arquivo_cache.read_text())
                cache['origem'] = (agora - timedelta(seconds=75)).isoformat()
                arquivo_cache.write_text(json.dumps(cache, ensure_ascii=False))
                with closing(sqlite3.connect(diretorio/'faturados-10041-2.sqlite')) as db, db:
                    db.execute('UPDATE estado SET origem=?', (agora.isoformat(),))
                historico = f'2&visao=clientes&inicio={INICIO}&fim={fim_carteira}'
                with urlopen(Request(url+historico, headers=auth), timeout=2) as resposta_http:
                    self.assertTrue(json.load(resposta_http)['atualizando'])
                    self.assertEqual(resposta_http.headers['X-Data-As-Of'], cache['origem'])

    def test_apura_por_nota_sem_mudar_datas_metas_ou_arredondamento(self):
        venda = movimento(7)
        nova_nota = (*venda[:3], Decimal(32), venda[4]+timedelta(days=1), *venda[5:-1], 9)
        devolucao = (*venda[:2], Decimal(1), *venda[3:-1], 10)
        brutos = [venda, movimento(8), nova_nota, devolucao]
        metas = {(2026,12): [META]}
        ultimo = FIM+timedelta(days=1)
        with closing(sqlite3.connect(':memory:')) as db:
            preparar(db)
            with db:
                _gravar_pagina(db, brutos)
                _atualizar_fatos(db, [(2,31),(2,32),(1,31)])
            self.assertEqual(len(list(ler_fatos(db,DIA,ultimo))), 3)
            for inicio, fim in ((DIA,FIM),(DIA,ultimo),(FIM,ultimo)):
                original = apurar('10041',ler_linhas(db,inicio,fim),metas)
                preparado = apurar_fatos('10041',ler_fatos(db,inicio,fim),metas)
                self.assertCountEqual(original, preparado)
            with db:
                db.execute('DROP TABLE fatos')
                db.execute('PRAGMA user_version=0')
            preparar(db)
            self.assertEqual(len(list(ler_fatos(db,DIA,ultimo))), 3)

    def test_dashboard_soma_a_maior_meta_de_cada_mes_com_venda(self):
        with TemporaryDirectory() as pasta:
            diretorio = Path(pasta)
            venda = movimento(7)
            janeiro = (*venda[:3], 32, venda[4] + timedelta(days=31), *venda[5:-1], 8)
            with closing(sqlite3.connect(diretorio/'faturados-10041-2.sqlite')) as db:
                preparar(db)
                with db:
                    db.execute('INSERT INTO estado VALUES (1,?,?,?,?,?,NULL,NULL,1)',
                               ('10041',2,'origem',2,ORIGEM.isoformat()))
                    db.executemany('INSERT INTO metas VALUES (?,?)', [
                        ('2026-12','[[2,1,11,"1200.00"],[2,2,11,"1000.00"]]'),
                        ('2027-01','[[2,1,11,"2000.00"]]'),
                        ('2027-02','[[2,1,11,"4000.00"]]'),
                    ])
                    _gravar_pagina(db, [venda, janeiro])
                    _atualizar_fatos(db, [(2,31),(2,32)])
                itens = apurar('10041',ler_linhas(db,DIA,date(2027,3,1)),ler_metas_locais(db,'2026-12','2027-02'))
            esperado = {}
            for item in itens:
                mes = item['data_faturamento'].strftime('%Y-%m')
                esperado[mes] = max(esperado.get(mes,0),item['MetaVendedor'])
            totais = consultar(diretorio,'10041',2,visao='dashboard',agora=ORIGEM)['dados']
            self.assertEqual(totais['movimentos_venda'],len(itens))
            self.assertEqual(totais['vendedores'][0]['meta'],sum(esperado.values()))
            self.assertEqual(totais['vendedores'][0]['meta'],Decimal('3200.00'))

    def test_dashboard_transmissao_ignora_forca_p_venda_sem_pedido_e_nota_zerada(self):
        with TemporaryDirectory() as pasta:
            diretorio = Path(pasta)
            casos = [
                (31, 40, 'Fabio', Decimal('10.05')),
                (32, None, 'Fabio', Decimal('10.05')),
                (33, 42, 'Thiago Thomás', Decimal('10.05')),
                (34, 43, 'Fabio', Decimal('0')),
            ]
            linhas = []
            for documento, pedido, nome, valor in casos:
                linha = list(movimento(documento))
                linha[0], linha[3], linha[5], linha[11], linha[12], linha[16] = 1, documento, pedido, 63, nome, valor
                linhas.append(linha)
            with closing(sqlite3.connect(diretorio/'faturados-1004-1.sqlite')) as db:
                preparar(db)
                with db:
                    db.execute('INSERT INTO estado VALUES (1,?,?,?,?,?,NULL,NULL,1)',
                               ('1004',1,'origem',2,ORIGEM.isoformat()))
                    _gravar_pagina(db, linhas)
                    _atualizar_fatos(db, [(2,documento) for documento, *_ in casos])
            totais = consultar(diretorio,'1004',1,visao='dashboard',vendedores=['63'],agora=ORIGEM)['dados']
            self.assertEqual((totais['registros'],totais['pedidos_distintos']), (1,1))
            self.assertEqual(totais['vendedores'][0]['faturado'],Decimal('10.05'))

    def test_dashboard_chevrolet_conta_alias_no_ranking_e_vincula_meta_pelo_codigo_original(self):
        with TemporaryDirectory() as pasta:
            diretorio = Path(pasta)
            linhas = []
            for documento, codigo, nome in [(31,47,'Rafael'), (32,85,'Rafael CCH'), (33,9,'Marcelo'), (34,250,'Dayvid')]:
                linha = list(movimento(documento))
                linha[3], linha[11], linha[12] = documento, codigo, nome
                linhas.append(linha)
            with closing(sqlite3.connect(diretorio/'faturados-10041-2.sqlite')) as db:
                preparar(db)
                with db:
                    db.execute('INSERT INTO estado VALUES (1,?,?,?,?,?,NULL,NULL,1)',
                               ('10041',2,'origem',2,ORIGEM.isoformat()))
                    db.execute('INSERT INTO metas VALUES (?,?)', ('2026-12','[[2,1,47,"1600.00"],[2,1,85,"600.00"]]'))
                    _gravar_pagina(db, linhas)
                    _atualizar_fatos(db, [(2,n) for n in range(31,35)])
            resumo = consultar(diretorio,'10041',2,visao='dashboard',agora=ORIGEM)['dados']
            filtrado = consultar(diretorio,'10041',2,visao='dashboard',vendedores=['47'],agora=ORIGEM)['dados']
            self.assertEqual(filtrado,resumo)
            self.assertEqual((resumo['registros'],resumo['clientes'],resumo['movimentos_venda'],
                              resumo['pedidos_distintos']), (2,1,2,1))
            self.assertEqual(resumo['vendedores'], [
                dict(codigo='47', nome='RAFAEL', meta=Decimal('1600.00'), movimentos=2,
                     faturado=Decimal('10.05'), devolucoes=Decimal('0')),
            ])
            with closing(sqlite3.connect(diretorio/'faturados-10041-2.sqlite')) as db:
                with db:
                    db.execute('DROP TABLE fatos_dashboard')
                    db.execute('PRAGMA user_version=2')
                self.assertEqual(consultar(diretorio,'10041',2,visao='dashboard',agora=ORIGEM)['dados'],resumo)
                preparar(db)
                self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0],3)
                self.assertEqual(db.execute('SELECT count(*) FROM fatos_dashboard').fetchone()[0],4)
            depois = consultar(diretorio,'10041',2,visao='dashboard',vendedores=['47'],agora=ORIGEM)['dados']
            self.assertEqual(depois,resumo)

    def test_reconcilia_movimento_transferido_e_remocao_da_meta_junto_com_marcador(self):
        velha = movimento(7)
        nova = (*velha[:3], Decimal(32), velha[4]+timedelta(days=1), *velha[5:])
        alteracoes = dict.fromkeys(CHAVES, ())
        alteracoes.update(MovEstoque=[(2,7)], MetaVendedor=[(1,2)])
        with (closing(sqlite3.connect(':memory:')) as db, patch('carregar_pedidos_faturados._leitura', fonte),
              patch('carregar_pedidos_faturados.mudancas', return_value=alteracoes),
              patch('carregar_pedidos_faturados.documentos_atuais', return_value={(2,32)}),
              patch('carregar_pedidos_faturados.meses_das_metas', return_value=[]),
              patch('carregar_pedidos_faturados.reler_documentos', return_value=[[nova]]),
              patch('carregar_pedidos_faturados.ler_metas', side_effect=RuntimeError('Falha ao reler a meta')) as ler_meta):
            preparar(db)
            with db:
                db.execute('INSERT INTO estado VALUES (1,?,?,?,?,?,NULL,NULL,0)',
                           ('10041',2,'origem:pedidos-faturados-v1',1,ORIGEM.isoformat()))
                db.execute('INSERT INTO metas VALUES (?,?)', ('2026-12','[[2,1,11,"1200.00"]]'))
                _gravar_pagina(db, [velha])
            with db:
                _atualizar_fatos(db, [(2,31)])
            with self.assertRaises(RuntimeError):
                sincronizar(db, '10041', 2, None)
            self.assertEqual(estado_atual(db)['watermark'], 1)
            self.assertIsNone(revisao_conteudo(db))
            self.assertEqual(list(ler_linhas(db,DIA,FIM))[0][3], 31)
            self.assertEqual(db.execute('SELECT documento FROM fatos_dashboard').fetchall(),[(31,)])
            ler_meta.side_effect = None
            ler_meta.return_value = []
            self.assertEqual(sincronizar(db,'10041',2,None)[:3], (2,1,1))
            self.assertEqual(estado_atual(db)['watermark'], 2)
            self.assertEqual(estado_atual(db)['reconciliada'], 1)
            revisao = revisao_conteudo(db)
            with (patch('carregar_pedidos_faturados.mudancas', return_value=dict.fromkeys(CHAVES, ())),
                  patch('carregar_pedidos_faturados.documentos_atuais', return_value=set()),
                  patch('carregar_pedidos_faturados.reler_documentos', return_value=[])):
                self.assertEqual(sincronizar(db, '10041', 2, None)[:3], (0, 0, 0))
            self.assertEqual(revisao_conteudo(db), revisao)
            self.assertEqual(list(ler_linhas(db,DIA,FIM)), [])
            self.assertEqual(list(ler_fatos(db,DIA,FIM)), [])
            self.assertEqual(list(ler_linhas(db,FIM,FIM+timedelta(days=1)))[0][3], 32)
            self.assertEqual(len(list(ler_fatos(db,FIM,FIM+timedelta(days=1)))), 1)
            self.assertEqual(db.execute('SELECT documento FROM fatos_dashboard').fetchall(),[(32,)])
            self.assertEqual(ler_metas_locais(db,'2026-12','2026-12'), {(2026,12): []})

    def test_reabre_a_conexao_uma_vez_na_atualizacao(self):
        resultado = 1, 3, 0, ORIGEM.isoformat()
        falha = OperationalError((20017, b'conexao interrompida'))
        with (patch('carregar_pedidos_faturados.sincronizar', side_effect=[falha, resultado]) as sync,
              patch('carregar_pedidos_faturados.sleep') as pausa):
            self.assertEqual(sincronizar_com_reabertura(None, '1004', 1, None), resultado)
            self.assertEqual(sync.call_count, 2)
            pausa.assert_called_once_with(1)

    def test_fila_aguarda_as_tres_filiais_de_comissoes_conciliadas(self):
        with TemporaryDirectory() as pasta:
            diretorio = Path(pasta)
            self.assertFalse(pronta(diretorio))
            for empresa, filiais in (('1004', (1,)), ('10041', (2,3))):
                with closing(sqlite3.connect(diretorio / f'comissoes-{empresa}.sqlite')) as db, db:
                    db.executescript('CREATE TABLE estado(id,empresa,reconciliado); CREATE TABLE progresso(filial,proximo);')
                    db.execute('INSERT INTO estado VALUES (1,?,1)', (empresa,))
                    db.executemany('INSERT INTO progresso VALUES (?,NULL)', ((f,) for f in filiais))
            self.assertTrue(pronta(diretorio))
            with closing(sqlite3.connect(diretorio / 'comissoes-10041.sqlite')) as db, db:
                db.execute("UPDATE progresso SET proximo='2026-12-02' WHERE filial=3")
            self.assertFalse(pronta(diretorio))

    def test_pagina_os_movimentos_da_mesma_nota_pela_chave_completa(self):
        cursor = Mock()
        cursor.fetchall.side_effect = [[movimento(7), movimento(8)], [movimento(9)]]
        self.assertEqual(list(ler_paginas(cursor, '10041', 2, DIA, FIM, lote=2)),
                         [[movimento(7), movimento(8)], [movimento(9)]])
        self.assertEqual(cursor.execute.call_args.args[1][-3:], (31,31,8))

        cursor.fetchall.side_effect = [[movimento(7), movimento(8)], [movimento(8)]]
        with self.assertRaisesRegex(ValueError, 'repetiu uma chave'):
            list(ler_paginas(cursor, '10041', 2, DIA, FIM, lote=2))

    def test_falha_em_uma_pagina_reverte_o_intervalo_e_a_meta(self):
        def interromper(*_):
            yield [movimento(7)]
            raise RuntimeError('Conexão encerrada')

        with (closing(sqlite3.connect(':memory:')) as db,
              patch('carregar_pedidos_faturados._leitura', fonte),
              patch('carregar_pedidos_faturados.tem_notas', return_value=True),
              patch('carregar_pedidos_faturados.proximo_dia', return_value=DIA),
              patch('carregar_pedidos_faturados.ler_metas', return_value=[META]),
              patch('carregar_pedidos_faturados.ler_paginas', side_effect=interromper) as paginas):
            with self.assertRaises(RuntimeError):
                carregar(db, '10041', 2, None)
            self.assertEqual(estado_atual(db)['proximo'], DIA.isoformat())
            self.assertFalse(list(ler_linhas(db, DIA, FIM)))
            self.assertFalse(ler_metas_locais(db, '2026-12', '2026-12'))

            paginas.side_effect = None
            paginas.return_value = [[movimento(7)],[movimento(8)]]
            carregar(db, '10041', 2, None)
            estado = estado_atual(db)
            self.assertIsNone(estado['proximo'])
            self.assertEqual(estado['reconciliada'], 0)
            locais = apurar('10041', ler_linhas(db, DIA, FIM), ler_metas_locais(db, '2026-12', '2026-12'))
            self.assertEqual(locais, apurar('10041', [movimento(7)[:-1], movimento(8)[:-1]], {(2026,12): [META]}))
