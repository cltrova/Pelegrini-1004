from contextlib import closing, contextmanager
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

from carregar_pedidos_faturados import (_atualizar_fatos, _gravar_pagina, carregar, estado_atual, ler_fatos,
                                        ler_linhas, ler_metas_locais, preparar, sincronizar)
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
            with self.assertRaises(RuntimeError):
                sincronizar(db, '10041', 2, None)
            self.assertEqual(estado_atual(db)['watermark'], 1)
            self.assertEqual(list(ler_linhas(db,DIA,FIM))[0][3], 31)
            ler_meta.side_effect = None
            ler_meta.return_value = []
            self.assertEqual(sincronizar(db,'10041',2,None)[:3], (2,1,1))
            self.assertEqual(estado_atual(db)['watermark'], 2)
            self.assertEqual(estado_atual(db)['reconciliada'], 1)
            self.assertEqual(list(ler_linhas(db,DIA,FIM)), [])
            self.assertEqual(list(ler_fatos(db,DIA,FIM)), [])
            self.assertEqual(list(ler_linhas(db,FIM,FIM+timedelta(days=1)))[0][3], 32)
            self.assertEqual(len(list(ler_fatos(db,FIM,FIM+timedelta(days=1)))), 1)
            self.assertEqual(ler_metas_locais(db,'2026-12','2026-12'), {(2026,12): []})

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
