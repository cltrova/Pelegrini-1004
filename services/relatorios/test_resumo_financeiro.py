from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
from unittest import TestCase
from unittest.mock import Mock
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import json

from carregar_duplicatas import _gravar as gravar_titulos, preparar as preparar_titulos
from carregar_pedidos_abertos import _gravar as gravar_pedidos, preparar as preparar_pedidos
from duplicatas_rsys import CAMPOS_TITULO
from historico import RelatorioVencido, VersaoTrocada
from pedidos_abertos_rsys import CAMPOS
from resumo_financeiro import BRASIL, _pedidos, _titulos, consultar
from resumo_vigente import DiagnosticosVigentes
from servidor import servidor
from titulos_preparados import atualizar as atualizar_totais_titulos


class ResumoFinanceiroTest(TestCase):
    def setUp(self):
        self.pasta = Path(self.enterContext(TemporaryDirectory()))
        self.agora = datetime(2026, 12, 2, 11, tzinfo=timezone.utc)
        self.arquivo = self.pasta / 'duplicatas-10041.sqlite'
        with closing(sqlite3.connect(self.arquivo)) as db:
            preparar_titulos(db)
            with db:
                db.execute('INSERT INTO replica VALUES(1,?,?,?,?,1)', ('10041','origem',5,self.agora.isoformat()))
                db.execute('PRAGMA user_version=2')
                gravar_titulos(db, 'Duplicatas', CAMPOS_TITULO, [
                    self.titulo('A', 2, controle=41, recebidos='15', desconto='4', juros='2'),
                    self.titulo('B', 2, pedido=12, pagamento=datetime(2026, 12, 1), recebidos='100'),
                    self.titulo('A', 3, controle=41, vencimento=datetime(1900, 1, 1)),
                    self.titulo('C', 2, pedido=13, tipo=1),
                    self.titulo('ANTIGO', 2, documento=datetime(2008, 1, 1), vencimento=datetime(2008, 1, 2)),
                ])
                db.execute('INSERT INTO notas_duplicatas VALUES(2,2,41,11,10)')
                db.execute('INSERT INTO notas_duplicatas VALUES(2,2,43,14,10)')
                db.execute("INSERT INTO clientes_duplicatas VALUES('002','Comércio Dois')")
        for f in (2, 3):
            with closing(sqlite3.connect(self.pasta / f'pedidos-10041-{f}.sqlite')) as db:
                preparar_pedidos(db)
                with db:
                    db.execute('INSERT INTO estado VALUES(1,?,?,?,?,?,?,?,1)',
                               ('10041',f,'origem',7,self.agora.isoformat(),None,14))
                    gravar_pedidos(db, [self.pedido(f, p) for p in ([11,12,13,14] if f == 2 else [11])])

    @staticmethod
    def titulo(codigo, f, *, controle=None, pedido=None, tipo=2, pagamento=None, recebidos='0',
               desconto='0', juros='0', vencimento=datetime(2026, 11, 30), documento=datetime(2026, 12, 1, 18)):
        campos = dict(CodDuplicata=codigo,Empresa=f,TipoDuplicata=tipo,TipoControle=2,CodControle=controle,
                      CodPedido=pedido,CodEntidade=f'00{f}',DataDocumento=documento,DataVencimento=vencimento,
                      DataPagamento=pagamento,ValorDuplicata=Decimal('100'),ValorRecebido=Decimal(recebidos),
                      ValorDesconto=Decimal(desconto),ValorJuros=Decimal(juros))
        return tuple(campos.get(c) for c in CAMPOS_TITULO)

    @staticmethod
    def pedido(f, p):
        campos = dict(Empresa=f,CodPedido=p,DataMovimento=datetime(2026, 12, 1, 23),CodEntidade=f'00{f}',
                      TipoPedido=0,CodOperacao=1,StatusNota=0,ValorTotalPedido=Decimal('20.01'))
        return tuple(campos.get(c) for c in CAMPOS)

    def ler(self, filial=None, **kwargs):
        return consultar(self.pasta, self.pasta, '10041', filial, agora=self.agora, **kwargs)

    def test_preserva_titulos_e_pedidos_da_filial_e_usa_a_nota_so_se_necessario(self):
        dia = date(2026, 12, 1)
        resultado = self.ler(inicio=dia, fim=dia, visao='pedidos', inicio_pagina=1, limite=1)
        self.assertEqual(resultado['dados']['totais'], dict(titulos=3,titulos_abertos=2,titulos_vencidos=1,
            clientes_inadimplentes=1,saldo_aberto_centavos=18_300,saldo_vencido_centavos=8_300,
            recebido_centavos=11_500,pedidos_abertos=3,pedidos_centavos=6_003))
        self.assertEqual([(p['filial'],p['codigo']) for p in resultado['dados']['itens']], [(2, 14)])
        self.assertEqual(self.ler(3, visao='pedidos')['dados']['itens'][0]['codigo'], 11)
        historico = self.ler(2, visao='duplicatas')['dados']
        self.assertEqual([t['codigo'] for t in historico['itens']], ['A','B','ANTIGO'])
        self.assertEqual(historico['itens'][0]['pedido'], 11)
        self.assertEqual(historico['itens'][0]['nome_cliente'], 'Comércio Dois')

    def test_lista_pedidos_repete_as_exclusoes_do_resumo_sem_agregar_titulos(self):
        filtros = dict(busca='002', limite=1, ordem='documento')
        completo = self.ler(2, visao='pedidos', **filtros)['dados']
        lista = self.ler(2, visao='lista-pedidos', **filtros)['dados']
        self.assertEqual(lista['itens'], completo['itens'])
        self.assertEqual(lista['totais'], {k: completo['totais'][k] for k in ('pedidos_abertos', 'pedidos_centavos')})
        self.assertTrue(lista['itens'])

    def test_nao_entrega_pagina_de_versao_trocada_nem_replica_vencida(self):
        atual = self.ler(2)
        with self.assertRaises(VersaoTrocada):
            self.ler(2, versao=atual['versao'] + '-anterior')
        arquivo = self.pasta / 'pedidos-10041-3.sqlite'
        with closing(sqlite3.connect(arquivo)) as db, db:
            db.execute('UPDATE estado SET origem=?', ((self.agora-timedelta(seconds=60)).isoformat(),))
        self.assertEqual(self.ler(2)['dados']['filiais'], [2])
        with self.assertRaises(RelatorioVencido):
            self.ler()
        with self.assertRaises(ValueError):
            self.ler(1)

    def test_renovacao_da_origem_sem_alteracoes_preserva_versao_dos_titulos(self):
        primeira = self.ler(2, visao='titulos', limite=1)
        self.agora += timedelta(seconds=12)
        with closing(sqlite3.connect(self.arquivo)) as db, db:
            db.execute('UPDATE replica SET origem=?', (self.agora.isoformat(),))
        segunda = self.ler(2, visao='titulos', limite=1, inicio_pagina=1, versao=primeira['versao'])
        self.assertEqual(segunda['origem'], self.agora)
        self.assertNotEqual(segunda['dados']['itens'], primeira['dados']['itens'])
        with closing(sqlite3.connect(self.arquivo)) as db, db:
            db.execute('UPDATE replica SET watermark=watermark+1')
        with self.assertRaises(VersaoTrocada):
            self.ler(2, visao='titulos', versao=primeira['versao'])

    def test_lista_os_titulos_sem_anexar_pedidos_quando_a_visao_e_exclusiva(self):
        inteira = self.ler(2, visao='duplicatas')['dados']
        (self.pasta / 'pedidos-10041-2.sqlite').unlink()
        provisoria = self.ler(2, visao='titulos')['dados']
        with closing(sqlite3.connect(self.arquivo)) as db, db:
            atualizar_totais_titulos(db, (2, 3), mudou=True)
        so_titulos = self.ler(2, visao='titulos')['dados']
        self.assertEqual(provisoria, so_titulos)
        self.assertEqual(so_titulos['itens'], inteira['itens'])
        self.assertEqual([r['codigo'] for r in so_titulos['itens']], ['A', 'B', 'ANTIGO'])
        self.assertEqual(so_titulos['anos'], ['2026', '2008'])
        self.assertEqual(so_titulos['totais'], {
            k: inteira['totais'][k] for k in ('titulos', 'saldo_aberto_centavos', 'recebido_centavos')
        })
        filtrada = self.ler(2, visao='titulos', status='pago')['dados']
        self.assertEqual(filtrada['totais']['titulos'], 1)
        self.assertEqual([r['codigo'] for r in filtrada['itens']], ['B'])
        with self.assertRaises(RelatorioVencido):
            self.ler(2, visao='resumo')

    def test_cruzamento_busca_o_pedido_e_a_nota_pelas_chaves_inteiras(self):
        with closing(sqlite3.connect(self.arquivo)) as db:
            db.execute('ATTACH DATABASE ? AS p2', (str(self.pasta / 'pedidos-10041-2.sqlite'),))
            db.create_function('centavos', 1, lambda _: 0)
            plano = [passo for _, _, _, passo in db.execute('EXPLAIN QUERY PLAN ' + _pedidos([2], None, None))]
        self.assertTrue(any('duplicatas_por_pedido' in passo and 'CodPedido=?' in passo for passo in plano), plano)
        self.assertTrue(any('duplicatas_por_nota' in passo and 'CodControle=?' in passo for passo in plano), plano)

    def test_filtra_nome_vencimento_e_situacao_antes_de_pagina_e_total(self):
        filtrada = self.ler(visao='duplicatas', ordem='valor', direcao='asc', busca='COMÉRCIO',
                            anos=('2026',), meses=('11',), venc_inicio=date(2026,11,30),
                            venc_fim=date(2026,11,30), status='vencida', limite=1)['dados']
        self.assertEqual(filtrada['totais']['titulos'], 1)
        self.assertEqual(filtrada['totais']['saldo_aberto_centavos'], 8300)
        self.assertEqual([(r['codigo'],r['situacao']) for r in filtrada['itens']], [('A','vencida')])
        pagas = self.ler(visao='duplicatas', status='pago')['dados']
        self.assertEqual([(r['codigo'],r['situacao']) for r in pagas['itens']], [('B','pago')])
        pedidos = self.ler(visao='pedidos', busca='14')['dados']
        self.assertEqual(pedidos['totais']['pedidos_abertos'], 1)
        self.assertEqual(pedidos['itens'][0]['codigo'], 14)
        with self.assertRaises(ValueError):
            self.ler(visao='pedidos', ordem='cliente')

    def test_diagnostico_agrega_o_recorte_completo_sem_enviar_titulos(self):
        dia = date(2026, 12, 1)
        resultado = self.ler(inicio=dia, fim=dia, visao='diagnostico', limite=1)['dados']
        self.assertEqual(resultado['itens'], [])
        painel = resultado['diagnostico']
        self.assertEqual(painel['kpis']['totalVencido'], 83)
        self.assertEqual(painel['kpis']['totalAVencer'], 100)
        self.assertEqual(painel['kpis']['diasMedioAtraso'], 2)
        self.assertEqual(painel['aging'][0]['quantidade'], 1)
        self.assertEqual(painel['aging'][0]['percentual'], 100)
        self.assertAlmostEqual(painel['pdd']['total'], 4.15)
        self.assertEqual(painel['anos'], ['2026'])
        self.assertEqual(painel['clientes'][0]['pontualidadeScore'], 34)
        self.assertEqual(painel['clientes'][0]['cliente'], 'Comércio Dois')
        self.assertEqual(painel['clientes'][0]['classificacao'], 'CRITICO')
        self.assertEqual(painel['clientes'][1]['pontualidadeScore'], 100)
        self.assertEqual({a['tipo'] for a in painel['alertas']}, {'CONCENTRACAO', 'CLIENTE_RISCO'})
        self.assertAlmostEqual(sum(f['percentual'] for f in painel['funil']), 100)

    def test_carteira_historica_pagina_sem_alterar_o_diagnostico(self):
        resultado = self.ler(visao='diagnostico', incluir_carteira=True)
        self.assertEqual(resultado['dados'], self.ler(visao='diagnostico')['dados'])
        carteira = resultado['carteira']
        pagina = carteira.pagina(ordem='totalVencido', limite=1)
        self.assertEqual((pagina['total'], pagina['correspondentes']), (2, 2))
        self.assertEqual(sum(pagina['classes'].values()), 2)
        cliente = pagina['itens'][0]
        self.assertEqual((cliente['codCliente'], cliente['fEmAberto'], cliente['fVencido'], cliente['fRecebido'],
                          cliente['fQtdDuplicatas']), ('002', 40.02, 183, 100, 3))
        self.assertEqual(carteira.pagina(busca='COMÉRCIO')['itens'], [cliente])
        self.assertEqual(carteira.pagina(ordem='totalVencido', offset=1)['itens'][0]['codCliente'], '003')
        self.assertEqual(self.ler(3, incluir_carteira=True)['carteira'].pagina()['total'], 1)
        pago = self.ler(versao=resultado['versao'], recorte_carteira=(2, 'pago', 'sem_atraso'))
        registro = carteira.pagina(recorte=pago)
        self.assertEqual((registro['total'], registro['correspondentes'], registro['classes']), (2, 1, pagina['classes']))
        self.assertEqual(registro['itens'], [{**cliente, 'fEmAberto': 0, 'fVencido': 0, 'fQtdDuplicatas': 1,
                                             'fQtdPedidos': 0, 'fQtdVencidas': 0}])
        vencimento = self.ler(recorte_carteira=(2, 'todos', 'todos'), venc_inicio=date(2026,12,1))
        self.assertEqual(carteira.pagina(recorte=vencimento)['itens'], [{**cliente, 'fVencido': 0, 'fRecebido': 0,
            'fQtdDuplicatas': 0, 'fQtdPagas': 0, 'fQtdVencidas': 0}])
        atraso = self.ler(recorte_carteira=(2, 'vencida', '90_mais'))
        self.assertEqual(carteira.pagina(recorte=atraso)['itens'][0]['fVencido'], 100)

    def test_perfil_do_cliente_conserva_metricas_na_troca_de_pagina_e_filial(self):
        primeira = self.ler(2, visao='perfil-cliente', cliente=' 002 ', limite=1, ordem='vencimento')
        segunda = self.ler(2, visao='perfil-cliente', cliente='002', limite=1, inicio_pagina=1,
                           ordem='vencimento', versao=primeira['versao'])
        d1, d2 = primeira['dados'], segunda['dados']
        self.assertEqual(d1['perfil'], d2['perfil'])
        perfil = d1['perfil']
        self.assertEqual((perfil['cliente'], perfil['primeiraOperacao'], perfil['ultimaOperacao']),
                         ('Comércio Dois', '2008-01-01', '2026-12-01'))
        self.assertEqual((perfil['qtdDuplicatas'], perfil['qtdPagasEmAtraso'], perfil['atrasoMedioHistorico']), (3, 1, 1))
        self.assertEqual((perfil['totalAberto'], perfil['totalRecebido']), (183, 115))
        self.assertEqual(d1['totais']['pedidos_centavos'], 4002)
        self.assertNotEqual(d1['itens'][0]['codigo'],d2['itens'][0]['codigo'])
        filial_sem_cliente = self.ler(3, visao='perfil-cliente', cliente='002')['dados']
        self.assertEqual(filial_sem_cliente['itens'], [])
        self.assertEqual(filial_sem_cliente['perfil']['cliente'], '002')
        with self.assertRaises(ValueError):
            self.ler(2, visao='perfil-cliente')

    def test_perfil_usa_indice_da_filial_e_do_cliente(self):
        with closing(sqlite3.connect(self.arquivo)) as db:
            plano = [linha[-1] for linha in db.execute('EXPLAIN QUERY PLAN ' + _titulos([2],None,None,'002'),
                                                       {'hoje': '2026-12-02', 'cliente': '002'})]
        self.assertTrue(any('duplicatas_por_cliente' in passo and '<expr>=?' in passo for passo in plano), plano)

    def test_fila_pagina_gatilhos_do_historico_sem_incluir_titulos_pagos(self):
        with closing(sqlite3.connect(self.arquivo)) as db, db:
            gravar_titulos(db, 'Duplicatas', CAMPOS_TITULO, [
                self.titulo(f'DIA-{dia}', 2, vencimento=datetime(2026,12,dia,14)) for dia in (2,3,4,5,6)
            ])
        primeira = self.ler(2, visao='cobranca', limite=2)
        dados = primeira['dados']
        self.assertEqual(dados['gatilhos'], {'atrasado': 2, 'd0': 1, 'd1': 1, 'd3': 1})
        self.assertEqual([(i['codigo'], i['gatilho']) for i in dados['itens']], [('ANTIGO','atrasado'), ('A','atrasado')])
        pagina = self.ler(2, visao='cobranca', limite=2, inicio_pagina=2, versao=primeira['versao'])['dados']
        self.assertEqual(pagina['gatilhos'], dados['gatilhos'])
        self.assertEqual([i['codigo'] for i in pagina['itens']], ['DIA-2','DIA-3'])
        self.assertEqual(self.ler(3, visao='cobranca')['dados']['itens'], [])
        ativos = self.ler(2, visao='cobranca', gatilhos=('d3',))['dados']
        self.assertEqual([i['codigo'] for i in ativos['itens']], ['DIA-5'])
        self.assertEqual(ativos['gatilhos'], {'atrasado': 0, 'd0': 0, 'd1': 0, 'd3': 1})
        with self.assertRaises(ValueError):
            self.ler(2, visao='cobranca', gatilhos=('invalido',))
        (self.pasta / 'pedidos-10041-2.sqlite').unlink()
        amostra = self.ler(visao='simulador', limite=3)['dados']
        self.assertEqual([(i['filial'],i['codigo']) for i in amostra['itens']], [(2,'DIA-6'),(2,'DIA-5'),(2,'DIA-4')])
        self.assertEqual(self.ler(2, visao='cobranca', gatilhos=('d0',))['dados']['gatilhos']['d0'], 1)

    def test_diagnostico_pronto_expira_por_idade_e_isola_as_filiais(self):
        agora = datetime.now(timezone.utc)
        bloco = dict(origem=agora, versao='2', dados=dict(hoje=agora.astimezone(BRASIL).date().isoformat(),
                                                       diagnostico={'kpis': {'totalAberto':83}}))
        ler = Mock(side_effect=[bloco, None])
        preparados = DiagnosticosVigentes(self.pasta, self.pasta, ler)
        preparados.renovar('1004', None)
        preparados.renovar('1004', None)
        self.assertEqual(ler.call_args.kwargs['desde_versao'], '2')
        self.assertEqual(preparados.obter('1004', 1, agora=agora), bloco)
        with self.assertRaises(RelatorioVencido):
            preparados.obter('10041', 2, agora=agora)
        with self.assertRaises(RelatorioVencido):
            preparados.obter('1004', None, agora=agora+timedelta(seconds=60))
        with self.assertRaises(VersaoTrocada):
            preparados.obter('1004', None, versao='1', agora=agora)
        self.assertEqual(ler.call_count, 2)

    def test_reusa_o_consolidado_somente_se_a_outra_filial_estiver_vazia(self):
        self.assertNotIn('filial_equivalente', self.ler(visao='diagnostico', derivar_filial=True))
        with closing(sqlite3.connect(self.arquivo)) as db, db:
            db.execute('DELETE FROM Duplicatas WHERE Empresa=3')
        with closing(sqlite3.connect(self.pasta / 'pedidos-10041-3.sqlite')) as db, db:
            db.execute('DELETE FROM pedidos')
            db.execute('UPDATE estado SET origem=?', ((self.agora-timedelta(seconds=20)).isoformat(),))
        consolidado = self.ler(visao='diagnostico', derivar_filial=True)
        f, isolado = consolidado['filial_equivalente']
        self.assertEqual(f, 2)
        self.assertEqual(isolado, self.ler(2, visao='diagnostico'))
        self.assertLess(consolidado['origem'], isolado['origem'])

    def test_http_entrega_total_e_pagina_com_mesma_versao_e_exige_token(self):
        agora = datetime.now(timezone.utc).isoformat()
        for caminho, tabela in [(self.arquivo, 'replica'), (self.pasta / 'pedidos-10041-2.sqlite', 'estado')]:
            with closing(sqlite3.connect(caminho)) as db, db:
                db.execute(f'UPDATE {tabela} SET origem=?', (agora,))
        token = 't' * 48
        preparados = DiagnosticosVigentes(self.pasta, self.pasta, preparar_carteira=True)
        preparados.renovar('10041', 2)
        api = servidor({}, token, 0, resumo=(self.pasta, self.pasta), diagnosticos=preparados)
        Thread(target=api.serve_forever, daemon=True).start()
        self.addCleanup(api.server_close)
        self.addCleanup(api.shutdown)
        raiz = f'http://127.0.0.1:{api.server_port}/interno/relatorios/resumo-financeiro'
        url = f'{raiz}?cod_empresa_bi=10041&cod_empresa=2&visao=duplicatas&limit=1'
        with self.assertRaises(HTTPError) as anonimo:
            urlopen(url, timeout=2)
        self.assertEqual(anonimo.exception.code, 401)
        headers = {'Authorization': 'Bearer ' + token}
        with urlopen(Request(url, headers=headers), timeout=2) as resposta:
            self.assertEqual(resposta.headers['X-Data-As-Of'], agora)
            conteudo = json.load(resposta)
            self.assertEqual(conteudo['totais']['titulos'], 3)
            self.assertEqual(len(conteudo['itens']), 1)
        with self.assertRaises(HTTPError) as anterior:
            urlopen(Request(f'{url}&versao=anterior', headers=headers), timeout=2)
        self.assertEqual(anterior.exception.code, 409)
        with self.assertRaises(HTTPError) as filtro_invalido:
            urlopen(Request(f'{url}&meses=13', headers=headers), timeout=2)
        self.assertEqual(filtro_invalido.exception.code, 422)
        carteira = f'{raiz}?cod_empresa_bi=10041&cod_empresa=2&visao=clientes&limit=1'
        with urlopen(Request(f'{carteira}&busca=002', headers=headers), timeout=2) as resposta:
            self.assertEqual(resposta.headers['X-Data-As-Of'], agora)
            conteudo = json.load(resposta)
            self.assertEqual([c['codCliente'] for c in conteudo['itens']], ['002'])
            self.assertEqual(conteudo['total'], 1)
        with urlopen(Request(f'{carteira}&status=pago&atraso=sem_atraso', headers=headers), timeout=2) as resposta:
            filtrada = json.load(resposta)['itens'][0]
            self.assertEqual((filtrada['fQtdDuplicatas'], filtrada['fQtdPagas'], filtrada['fQtdPedidos']), (1, 1, 0))
        with self.assertRaises(HTTPError) as escopo_invalido:
            urlopen(Request(f'{carteira}&filial_recorte=3', headers=headers), timeout=2)
        self.assertEqual(escopo_invalido.exception.code, 422)
