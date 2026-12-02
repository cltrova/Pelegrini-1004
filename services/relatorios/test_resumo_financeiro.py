from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
from unittest import TestCase
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import json

from carregar_duplicatas import _gravar as gravar_titulos, preparar as preparar_titulos
from carregar_pedidos_abertos import _gravar as gravar_pedidos, preparar as preparar_pedidos
from duplicatas_rsys import CAMPOS_TITULO
from historico import RelatorioVencido, VersaoTrocada
from pedidos_abertos_rsys import CAMPOS
from resumo_financeiro import _pedidos, consultar
from servidor import servidor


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

    def test_http_entrega_total_e_pagina_com_mesma_versao_e_exige_token(self):
        agora = datetime.now(timezone.utc).isoformat()
        for caminho, tabela in [(self.arquivo, 'replica'), (self.pasta / 'pedidos-10041-2.sqlite', 'estado')]:
            with closing(sqlite3.connect(caminho)) as db, db:
                db.execute(f'UPDATE {tabela} SET origem=?', (agora,))
        token = 't' * 48
        api = servidor({}, token, 0, resumo=(self.pasta, self.pasta))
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
