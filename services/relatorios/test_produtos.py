from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from hashlib import sha256
from pathlib import Path
import tempfile
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from xml.etree import ElementTree
from zipfile import ZipFile

from historico import RelatorioVencido, VersaoTrocada
from sincronizar_produtos import executar_atualizacoes
from produtos import Produtos
from produtos_recente import ProdutosRecentes
from produtos_rsys import (KEYS, Projecao, RecargaNecessaria, Snapshot, documentos_alterados,
                          iniciar_snapshot, projecao_aprovada, validar_versao)


def registro(doc, mov, *, dia=date(2026, 11, 24), vendedor=15, liquido='12.0550', tipo=2, filial=1):
    return dict(tipo_documento=tipo, cod_documento=doc, codempresa_bi=1004, cod_empresa=filial,
                data_movimento=dia, num_lancamento=mov, cod_vendedor=vendedor, cod_produto='123',
                produto='Produto', marca='Marca', grupo_produto='Grupo', quantidade=Decimal('1.5'),
                valorvenda=Decimal(liquido) if tipo == 2 else None, valorliquidofinal=Decimal(liquido),
                valordevolucao=-Decimal(liquido) if tipo == 1 else None, valor_custo=Decimal('7.5'))


class ProdutosTest(unittest.TestCase):
    def setUp(self):
        scratch = self.enterContext(tempfile.TemporaryDirectory())
        self.base = self.enterContext(closing(Produtos(Path(scratch), '1004')))
        self.origem = datetime.now(timezone.utc) - timedelta(seconds=10)

    def snapshot(self, version):
        return Snapshot(self.origem + timedelta(seconds=version), version, 'database-fork-query')

    def test_month_backup_returns_only_confirmed_covered_product_ranges(self):
        recente = self.enterContext(closing(ProdutosRecentes(self.base.diretorio / 'recente', '1004')))
        inicio, fim_exclusivo = date(2026, 11, 1), date(2026, 12, 1)
        recente.publicar(self.snapshot(1), [registro(7, 1) | {'cod_pedido': '70'}],
                         cobertura=(inicio, fim_exclusivo))
        recente.preparar_painel()
        filtros = dict(aba='marcas', vendedores=[], busca='', marca='', tipo=2, codigo='')
        painel = recente.consultar_painel(inicio, date(2026, 11, 30), 0, 50, **filtros)
        self.assertTrue(painel['encontrouDados'])
        with self.assertRaises(RelatorioVencido):
            recente.consultar_painel(inicio, fim_exclusivo, 0, 50, **filtros)
        with self.assertRaises(RelatorioVencido):
            recente.consultar_painel(None, None, 0, 50, **filtros)

    def test_dirty_documents_remove_old_rows_and_keep_other_kinds(self):
        self.base.publicar(self.snapshot(1), [registro(7, 1) | {'cod_pedido': '70'},
                                            registro(7, 2, tipo=1, liquido='-2.55'),
                                            registro(10, 3, vendedor=16) | {'cod_pedido': '100'}])
        primeira = self.base.consultar(None, None, 1, 1)
        self.assertEqual(primeira['total'], 3)
        self.assertEqual(primeira['resumo']['liquido'], Decimal('21.5600'))
        self.assertEqual(set(self.base.documentos_anteriores([1, 2, 3])), {(2, 7), (1, 7), (2, 10)})

        self.base.preparar_painel()
        outro_dia = date(2026, 11, 25)
        self.base.publicar(self.snapshot(2), [registro(10, 1, dia=outro_dia, liquido='5.1000') | {'cod_pedido': '101'}],
                          documentos={(2, 7), (2, 10)}, esperado=self.base.estado())
        with self.assertRaises(VersaoTrocada):
            self.base.consultar(None, None, 0, 10, versao=primeira['versao'])
        atual = self.base.consultar(None, None, 0, 10)
        self.assertEqual(atual['total'], 2)
        self.assertEqual(atual['resumo']['liquido'], Decimal('2.5500'))
        self.assertEqual(atual['ranking']['marca'], [('Marca', 2, Decimal('3'), Decimal('2.55'))])
        self.assertEqual(self.base.consultar(None, None, 0, 10, vendedor=16)['total'], 0)
        detalhes = self.base.consultar_painel(None, None, 0, 50, aba='dashboard-detalhes', mes_grafico='2026-11',
                                          vendedores=[], busca='', marca='', tipo=2, codigo='')
        self.assertEqual([(r['dia'], r['realizado'], r['itens']) for r in detalhes['serie_diaria']],
                         [(date(2026, 11, 24), -2.55, 1), (outro_dia, 5.1, 1)])

    def test_no_changes_advance_watermark_and_keep_the_pagination_version(self):
        self.base.publicar(self.snapshot(1), [registro(7, 1)])
        anterior = self.base.estado()
        self.base.publicar(self.snapshot(2), [], documentos=set(), esperado=anterior)
        self.assertEqual(self.base.estado()[0], anterior[0])
        self.assertEqual(self.base.estado()[1], self.snapshot(2).origem)
        self.assertEqual(self.base.estado()[3], 2)

    def test_raw_pages_keep_filtered_count_and_verify_version(self):
        dia = date(2026, 11, 24)
        self.base.publicar(self.snapshot(1), [
            registro(7, 1) | {'cod_cliente': '42'}, registro(8, 2, vendedor=16) | {'cod_cliente': '43'},
            registro(9, 3, dia=date(2026, 11, 25)) | {'cod_cliente': '42'},
        ])
        primeira = self.base.consultar(dia, dia, 0, 5000, vendedor=15, somente_linhas=True)
        self.assertEqual(set(primeira), {'versao', 'origem', 'total', 'linhas'})
        self.assertEqual(primeira['total'], 1)
        self.assertEqual(primeira['linhas'][0]['cod_documento'], 7)
        self.assertEqual(self.base.consultar(dia, dia, 1, 1, vendedor=15, somente_linhas=True)['linhas'], [])
        cliente = self.base.consultar(dia, dia, 0, 5000, cliente='42', somente_linhas=True)
        self.assertEqual(cliente['total'], 1)
        self.assertEqual(cliente['linhas'][0]['cod_documento'], 7)
        with self.assertRaises(VersaoTrocada):
            self.base.consultar(dia, dia, 0, 5000, versao='old', somente_linhas=True)
        with self.assertRaises(ValueError):
            self.base.consultar(dia, dia, 0, 5000)

    def test_dashboard_conta_o_periodo_e_limita_a_serie_ao_mes_escolhido(self):
        dia = date(2026, 11, 24)
        self.base.publicar(self.snapshot(1), [
            registro(7, 1, liquido='30') | {'cod_pedido': '25', 'cod_cliente': 50, 'valorliquidofinal': Decimal('24')},
            registro(7, 2, liquido='15') | {'cod_pedido': '25', 'cod_cliente': 50},
            registro(8, 3, tipo=1, liquido='-7') | {'valordevolucao': Decimal('10'), 'num_cfop': '1.411'},
            registro(9, 4, dia=date(2026, 12, 1), liquido='20', vendedor=16) | {'cod_pedido': '26', 'cod_cliente': 51},
        ])
        self.base.preparar_painel()
        filtros = dict(aba='dashboard', vendedores=[], busca='', marca='', tipo=2, codigo='', mes_grafico='2026-11')
        painel = self.base.consultar_painel(None, None, 0, 50, **filtros)
        self.assertEqual(painel['indicadores'], {
            'itens': 4, 'clientes': 3, 'pedidos': 2, 'receita_itens': 58, 'devolucoes_itens': 7,
        })
        self.assertEqual([(r['codigo'], r['itens']) for r in painel['vendedores']], [('15', 3), ('16', 1)])
        self.assertEqual([(r['dia'], r['realizado']) for r in painel['serie_diaria']], [(dia, 29)])
        detalhes = self.base.consultar_painel(None, None, 0, 50, **{**filtros, 'aba': 'dashboard-detalhes'})
        self.assertEqual([(r['dia'], r['realizado'], r['itens']) for r in detalhes['serie_diaria']],
                         [(dia, 29, 3), (date(2026, 12, 1), 20, 1)])
        devolucoes = self.base.consultar_painel(None, None, 0, 50, **filtros, movimento=1)
        self.assertEqual(devolucoes['serie_diaria'][0]['realizado'], -10)
        cliente = self.base.consultar_painel(None, None, 0, 50, **filtros, cliente='50')
        self.assertEqual(cliente['indicadores']['itens'], 2)
        sem_itens = self.base.consultar_painel(dia, dia, 0, 50, **filtros, cliente='desconhecido')
        self.assertEqual(sem_itens['indicadores']['clientes'], 0)
        self.assertEqual(sem_itens['serie_diaria'], [])

    def test_detalhe_vendedor_preserva_itens_e_valores_do_dashboard(self):
        dia = date(2026, 11, 24)
        self.base.publicar(self.snapshot(1), [
            registro(7, 1, liquido='30') | {'cod_pedido': '25', 'cod_cliente': 50, 'cliente': 'Loja',
                                            'uf': 'SP', 'valorliquidofinal': Decimal('24')},
            registro(7, 2, liquido='15') | {'cod_pedido': '25', 'cod_cliente': 50, 'cliente': 'Loja', 'uf': 'SP'},
            registro(8, 3, tipo=1, liquido='-7') | {'valordevolucao': Decimal('-10')},
            registro(9, 4, vendedor=16) | {'cod_pedido': '26', 'cod_cliente': 51},
        ])
        self.base.preparar_painel()
        filtros = dict(aba='dashboard-vendedor', vendedores=[], busca='', marca='', tipo=2, codigo='15')
        detalhe = self.base.consultar_painel(dia, dia, 0, 50, **filtros)
        self.assertEqual(detalhe['qtdPedidos'], 2)
        self.assertEqual(detalhe['qtdDevolucoes'], 1)
        self.assertEqual(detalhe['totalDevolucoes'], 10)
        self.assertEqual(detalhe['qtdClientes'], 1)
        self.assertEqual(detalhe['diasAtivos'], 1)
        self.assertEqual(detalhe['melhorDia'], (dia, 39))
        self.assertEqual(detalhe['topClientes'], [{'nome': 'Loja', 'uf': 'SP', 'valor': 39, 'pedidos': 2}])
        self.assertEqual(detalhe['topUFs'], [{'uf': 'SP', 'valor': 39}])
        sem_venda = self.base.consultar_painel(dia, dia, 0, 50, **filtros, movimento=1)
        self.assertEqual(sem_venda['qtdPedidos'], 0)
        self.assertEqual(sem_venda['qtdDevolucoes'], 1)
        self.assertEqual(sem_venda['topClientes'], [])
        self.assertIsNone(sem_venda['melhorDia'])

    def test_dashboard_resume_ajustes_da_receita_oficial_por_filial(self):
        filtros = dict(aba='dashboard', vendedores=[], busca='', marca='', tipo=2, codigo='')
        dia = date(2026, 6, 24)
        self.base.publicar(self.snapshot(1), [
            registro(246509, 2176384, dia=dia, vendedor=0, liquido='100') | {
                'cod_pedido': '529460', 'num_nf': '177852',
            },
            registro(7, 1, dia=dia, vendedor=63, liquido='50') | {'cod_pedido': '50'},
            registro(8, 2, dia=dia, vendedor=63, liquido='30') | {'cod_pedido': '51', 'num_cfop': '6.933'},
            registro(9, 3, dia=dia, vendedor=15, liquido='-8', tipo=1) | {'cod_pedido': '50'},
        ])
        self.base.preparar_painel()
        painel_ct = self.base.consultar_painel(dia, dia, 0, 1, **filtros)
        ct = painel_ct['ajustes_receita']
        self.assertEqual(
            [(v['codigo'], v['pedidos'], v['devolucoes']) for v in painel_ct['vendedores_receita']],
            [('15', 0, 8), ('63', 2, 0)],
        )
        self.assertEqual(ct['cfop_6933'], [{'codigo': '63', 'valor': 30}])
        self.assertEqual(ct['detalhes'], [{
            'codigo': '63', 'nome': 'FABIO R', 'total': 150, 'devolucoes': 0, 'qtdFat': 3, 'corrigido': 100,
        }])
        nova_data = date(2026, 6, 25)
        self.assertEqual(self.base.consultar_painel(nova_data, nova_data, 0, 1, **filtros)['ajustes_receita'],
                         {'cfop_6933': [], 'detalhes': []})
        self.base.publicar(self.snapshot(2), [], documentos={(2, 8)}, esperado=self.base.estado())
        atualizado = self.base.consultar_painel(dia, dia, 0, 1, **filtros)['ajustes_receita']
        self.assertEqual(atualizado['cfop_6933'], [])
        self.assertEqual(atualizado['detalhes'], ct['detalhes'])

        with closing(Produtos(self.base.diretorio, '10041')) as chevrolet:
            chevrolet.publicar(self.snapshot(1), [
                registro(31, 11, filial=2, dia=dia, vendedor=59, liquido='100') | {
                    'codempresa_bi': 10041, 'cod_pedido': '101', 'vendedor': 'VENDEDOR 59',
                },
                registro(32, 12, filial=2, dia=dia, vendedor=59, tipo=1, liquido='-8') | {
                    'codempresa_bi': 10041, 'vendedor': 'VENDEDOR 59',
                },
                registro(33, 13, filial=2, dia=dia, vendedor=59) | {
                    'codempresa_bi': 10041, 'cod_pedido': '102', 'num_cfop': '5.933',
                },
                registro(34, 14, filial=2, dia=dia, vendedor=59) | {
                    'codempresa_bi': 10041, 'cod_pedido': '103', 'produto': 'Serviços',
                },
                registro(35, 15, filial=2, dia=dia, vendedor=45) | {
                    'codempresa_bi': 10041, 'cod_pedido': '104', 'vendedor': 'FERNANDO M CCH',
                },
                registro(36, 16, filial=2, dia=dia, vendedor=9) | {
                    'codempresa_bi': 10041, 'cod_pedido': '105',
                },
            ])
            chevrolet.preparar_painel()
            painel_cch = chevrolet.consultar_painel(dia,dia,0,1,**filtros)
            cch = painel_cch['ajustes_receita']
            self.assertEqual([(v['codigo'], v['pedidos']) for v in painel_cch['vendedores_receita']],
                             [('34', 1), ('59', 1)])
            chevrolet.publicar(self.snapshot(2), [], documentos={(1, 32)}, esperado=chevrolet.estado())
            cch_atualizado = chevrolet.consultar_painel(dia,dia,0,1,**filtros)['ajustes_receita']
            chevrolet.publicar(self.snapshot(3), [
                registro(33, 13, filial=2, dia=dia, vendedor=59) | {'codempresa_bi': 10041, 'cod_pedido': '102'},
            ], documentos={(2, 33)}, esperado=chevrolet.estado())
            painel_atualizado = chevrolet.consultar_painel(dia,dia,0,1,**filtros)
            self.assertEqual([(v['codigo'], v['pedidos']) for v in painel_atualizado['vendedores_receita']],
                             [('34', 1), ('59', 2)])
        self.assertEqual(cch, {'cfop_6933': [], 'detalhes': [{
            'codigo': '59', 'nome': 'VENDEDOR 59', 'total': 92, 'devolucoes': 8, 'qtdFat': 0, 'corrigido': 0,
        }]})
        self.assertEqual(cch_atualizado['detalhes'][0]['total'], 100)

    def test_exporta_recorte_ordenado_em_abas_sem_gerar_formulas(self):
        dia = date(2026, 11, 24)
        self.base.publicar(self.snapshot(1), [
            registro(7, 1, liquido='20') | {'cod_pedido': '25'},
            registro(8, 2, tipo=1, liquido='-7') | {'cliente': '=1+2'},
            registro(9, 3, liquido='15') | {'cod_pedido': '26'},
            registro(10, 4, dia=date(2026, 11, 25)) | {'cod_pedido': '27'},
        ])
        self.base.preparar_painel()
        destino = self.base.diretorio / 'receita.xlsx'
        versao = self.base.estado()[0]
        with self.assertRaises(VersaoTrocada):
            self.base.exportar_receita(destino, dia, dia, versao='anterior', vendedores=[])
        self.assertFalse(destino.exists())
        with patch('receita_excel.LINHAS_POR_ABA', 2):
            exportado = self.base.exportar_receita(destino, dia, dia, versao=versao, vendedores=[],
                                                   ordem='valor_total', direcao='asc')
        self.assertEqual((exportado['total'], exportado['versao']), (3, versao))
        ns = {'x': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
        with ZipFile(destino) as xlsx:
            abas = [ElementTree.fromstring(xlsx.read(f'xl/worksheets/sheet{n}.xml')) for n in (1, 2)]
        self.assertEqual([len(aba.findall('.//x:row', ns)) for aba in abas], [3, 2])
        valores = [Decimal(c.find('x:v', ns).text) for aba in abas for c in aba.findall('.//x:c', ns)
                   if c.attrib['r'].startswith('I') and c.find('x:v', ns) is not None]
        self.assertEqual(valores, [Decimal('-7'), Decimal('15'), Decimal('20')])
        self.assertIsNone(abas[0].find('.//x:f', ns))
        self.assertIn('=1+2', [element.text for element in abas[0].findall('.//x:t', ns)])

    def test_wrong_scope_failed_import_and_expiration(self):
        self.base.publicar(self.snapshot(1), [registro(7, 1)])
        anterior = self.base.estado()
        with self.assertRaises(ValueError):
            self.base.publicar(self.snapshot(2), [registro(7, 1, filial=2)], esperado=anterior)
        self.assertEqual(self.base.estado(), anterior)
        with self.assertRaises(RecargaNecessaria):
            self.base.publicar(self.snapshot(2), [], documentos=set())
        old = Snapshot(self.origem - timedelta(seconds=60), 3, 'database-fork-query')
        with tempfile.TemporaryDirectory() as scratch, closing(Produtos(Path(scratch), '1004')) as outra:
            outra.publicar(old, [registro(7, 1)], verificar_idade=False)
            with self.assertRaises(RelatorioVencido):
                outra.consultar(None, None, 0, 1)

    def test_partial_capture_does_not_answer_for_the_whole_history(self):
        inicio, fim = date(2026, 11, 24), date(2026, 12, 1)
        self.base.publicar(self.snapshot(1), [registro(7, 1)], cobertura=(inicio, fim))
        self.assertEqual(self.base.consultar(inicio, date(2026, 11, 30), 0, 1)['total'], 1)
        with self.assertRaises(RelatorioVencido):
            self.base.consultar(None, None, 0, 1)
        with self.assertRaises(RelatorioVencido):
            self.base.consultar(inicio, fim, 0, 1)

    def test_bootstrap_resumes_after_failed_batch_and_waits_for_change_tracking(self):
        inicio, meio, fim = date(2026, 11, 24), date(2026, 11, 25), date(2026, 11, 26)
        self.base.publicar(self.snapshot(1), [], cobertura=(inicio, fim), confirmado=False)
        first = self.base.estado()
        self.assertEqual(self.base.gravar_lote_inicial(first, inicio, meio, [registro(7, 1)]), 1)
        intermediate = self.base.estado()
        self.assertEqual(intermediate[8], meio)

        def falhar():
            yield registro(9, 2, dia=meio)
            raise TimeoutError('carga interrompida')

        with self.assertRaises(TimeoutError):
            self.base.gravar_lote_inicial(intermediate, meio, fim, falhar())
        self.assertEqual(self.base.estado(), intermediate)
        self.base.gravar_lote_inicial(intermediate, meio, fim, [registro(9, 2, dia=meio)])
        load = self.base.estado()
        self.assertEqual(load[4], 2)
        self.assertIsNone(load[8])
        with self.assertRaises(RelatorioVencido):
            self.base.consultar(None, None, 0, 1)
        self.base.publicar(self.snapshot(2), [], documentos=set(), esperado=load)
        self.assertEqual(self.base.consultar(None, None, 0, 1)['total'], 2)

    def test_painel_preserva_devolucoes_paginacao_busca_e_atualizacao_dos_totais(self):
        entrada = {'cod_pedido': '38', 'num_nf': '7740', 'cod_cliente': '98', 'cliente': 'Oficina União',
                   'vendedor': 'Pessoa de teste'}
        venda_a = registro(11, 1, liquido='30') | entrada
        venda_b = registro(12, 2, liquido='20') | entrada | {'cod_produto': '456', 'produto': 'Outra peça'}
        devolucao_a = registro(13, 3, tipo=1, liquido='-7') | entrada | {
            'num_cfop': '1.411', 'valordevolucao': Decimal('10'),
        }
        devolucao_b = registro(14, 4, tipo=1, liquido='-8.25') | entrada | {
            'num_cfop': '2.202', 'valordescontoitem': Decimal('2'),
            'cod_produto': '789', 'marca': 'Somente devolução',
        }
        self.base.publicar(self.snapshot(1), [venda_a, venda_b, devolucao_a, devolucao_b])
        self.base.preparar_painel()

        def ler(aba, offset=0, limit=50, **params):
            opcoes = dict(aba=aba, vendedores=[], busca='', marca='', tipo=2, codigo='')
            return self.base.consultar_painel(None, None, offset, limit, **(opcoes | params))

        overview = ler('marcas')
        self.assertEqual(overview['totalSkus'], 2)
        self.assertEqual(overview['semGiro'], 1)
        self.assertEqual(ler('sem-giro')['total'], overview['semGiro'])
        self.assertEqual(ler('marcas', movimento=1)['totalSkus'], 0)
        self.assertEqual(ler('resumo', tipo=1, movimento=2)['total'], 0)
        self.assertEqual(ler('categoria', movimento=2)['categorias'][0]['faturamento'], 50)
        self.assertEqual([(x['marca'], x['faturamento']) for x in overview['porMarca']],
                         [('MARCA', 50), ('SOMENTE DEVOLUÇÃO', -6.25)])
        ranking = ler('top', offset=1, limit=1, busca='uniao')
        self.assertEqual((ranking['total'], ranking['somaReceita']), (2, 50))
        self.assertEqual(ranking['produtos'][0]['cod_produto'], '456')
        devolucoes = ler('resumo', limit=1, tipo=1)
        self.assertEqual(devolucoes['total'], 2)
        self.assertEqual(devolucoes['linhas'][0]['receita'], -7)
        self.assertEqual(ler('resumo', offset=1, limit=1, tipo=1)['linhas'][0]['receita'], -6.25)
        receita = ler('receita', limit=1, busca='oficina união', ordem='valor_total', direcao='asc')
        self.assertEqual((receita['todos'], receita['pedidos'], receita['devolucoes'], receita['total']), (4, 2, 2, 4))
        self.assertEqual(receita['receita'], Decimal('36.75'))
        self.assertEqual(receita['linhas'][0]['valor_total'], Decimal('-7'))
        selecionada = ler('receita', offset=1, limit=1, movimento=2, busca='7740', ordem='valor_total', direcao='desc')
        self.assertEqual((selecionada['total'], selecionada['receita']), (2, Decimal('50')))
        self.assertEqual(selecionada['linhas'][0]['valor_total'], Decimal('20'))
        self.assertEqual(selecionada['linhas'][0]['filial_codigo'], 1)
        base_devolucoes = ler('receita', cliente='98', tipo_base=1, movimento=2)
        self.assertEqual((base_devolucoes['todos'], base_devolucoes['total'], base_devolucoes['linhas']), (2, 0, []))
        self.assertEqual(ler('receita', busca='inexistente')['linhas'], [])
        self.assertEqual(ler('produto', codigo='123')['pedidos'], 1)
        self.assertEqual(ler('marcas', vendedores=['16'])['totalSkus'], 0)
        old = self.base.estado()
        self.base.publicar(self.snapshot(2), [], documentos={(2, 11)}, esperado=old)
        self.assertEqual(ler('top')['somaReceita'], 20)
        self.assertEqual(ler('marcas')['totalSkus'], 1)
        with self.assertRaises(VersaoTrocada):
            ler('resumo', versao=old[0])


class AtualizacoesTest(unittest.TestCase):
    def test_reopens_invalidated_company_and_keeps_other_company(self):
        from duckdb import FatalException
        from unittest.mock import Mock
        old, new, other = Mock(), Mock(), Mock()
        recovered = Event()
        opened = []

        def reopen(company):
            opened.append(company)
            return new

        def sync(base, connect):
            if base is old:
                raise FatalException('invalidated')
            if base is new:
                recovered.set()
            return {}

        real_event = Event()
        fast_event = Mock(wraps=real_event)
        fast_event.wait.side_effect = lambda _: real_event.wait(0.01)
        bases = {'1004': old, '10041': other}
        with patch('sincronizar_produtos.Event', return_value=fast_event), \
             patch('sincronizar_produtos.sincronizar', side_effect=sync):
            with executar_atualizacoes(bases, Path('/unused'), abrir_base=reopen):
                self.assertTrue(recovered.wait(2))
                self.assertIs(bases['10041'], other)
                other.close.assert_not_called()
        self.assertEqual(opened, ['1004'])
        old.close.assert_called_once()

    def test_retries_unexpected_driver_failure(self):
        recovered = Event()
        calls = []

        def attempt(base, connect):
            calls.append(base.empresa)
            if len(calls) == 1:
                raise RuntimeError('driver connection failure')
            recovered.set()
            return {'empresa': base.empresa}

        class FastEvent:
            def __init__(self):
                self.event = Event()

            def is_set(self):
                return self.event.is_set()

            def set(self):
                self.event.set()

            def wait(self, timeout):
                return self.event.wait(0.01)

        with patch('sincronizar_produtos.Event', FastEvent), \
             patch('sincronizar_produtos.sincronizar', side_effect=attempt):
            with executar_atualizacoes({'1004': SimpleNamespace(empresa='1004')}, Path('/unused')):
                self.assertTrue(recovered.wait(2))
        self.assertGreaterEqual(len(calls), 2)


class Cursor:
    def __init__(self, *results):
        self.results = iter(results)
        self.calls = []

    def execute(self, sql, params=()):
        self.calls.append((sql, params))

    def fetchall(self):
        return next(self.results)

    fetchone = fetchall


class SourceTest(unittest.TestCase):
    def test_chevrolet_parallelism_revision_preserves_projection_and_replica_identity(self):
        original = """
        IF @cod_empresa_bi = 10041 BEGIN
            SELECT me.CodProduto AS cod_produto
            FROM RSYS2003_PELEGRINI.dbo.NotasFiscais nf
            LEFT JOIN RSYS2003_PELEGRINI.dbo.MovEstoque me ON me.CodControle = nf.CodControle
            WHERE nf.FlagCancelada = 0
                AND nf.DataMovimento >= @data_ini
                AND nf.DataMovimento < @data_fim
            ORDER BY nf.DataMovimento, me.CodProduto;
        END
        """
        revision = original.replace('me.CodProduto;', 'me.CodProduto OPTION (MAXDOP 1);')
        approved = {sha256(sql.encode()).hexdigest() for sql in (original, revision)}
        metadata = ('RSYS2003_PELEGRINI', None, 42, 'database-guid', 'recovery-fork', 'Latin1_General_CI_AS')

        def snapshot(sql):
            cursor = Cursor(metadata, (sql,))
            cursor.nextset = lambda: True
            return iniciar_snapshot(cursor, '10041')

        with patch('produtos_rsys.APPROVED_PROCEDURE_DIGESTS', approved):
            previous_snapshot, previous_projection = snapshot(original)
            new_snapshot, new_projection = snapshot(revision)
            self.assertEqual(new_projection, previous_projection)
            self.assertEqual(new_snapshot.identidade, previous_snapshot.identidade)
            self.assertEqual(new_snapshot.versao, previous_snapshot.versao)
            with self.assertRaisesRegex(ValueError, 'mudou no RSYS'):
                projecao_aprovada(revision.replace('FlagCancelada = 0', 'FlagCancelada = 1'), '10041')

    def test_minimum_version_validated_for_every_dependency(self):
        minima = [5] * len(KEYS)
        cursor = Cursor(tuple(minima))
        validar_versao(cursor, 5, 10)
        self.assertTrue(all(f'dbo.{table}' in cursor.calls[0][0] for table in KEYS))
        for invalid in (6, None):
            with self.assertRaises(RecargaNecessaria):
                validar_versao(Cursor((*minima[:-1], invalid)), 5, 10)

    def test_deleted_and_moved_items_invalidate_both_documents(self):
        keys = {'NotasFiscais': [(1, 1, 20)], 'MovEstoque': [(1, 10), (1, 11)],
                'MovEstoqueImposto': [(1, 12)], 'Pedidos': [(1, 90)], 'Vendedores': [(8,)]}
        cursor = Cursor([(2, 7), (2, 8)], [(2, 32)], [(2, 40)])
        base = SimpleNamespace(documentos_anteriores=lambda movements: [(2, 5)] if movements == [10, 11, 12] else [])
        with patch('produtos_rsys.chaves_alteradas', return_value={table: keys.get(table, []) for table in KEYS}):
            docs = documentos_alterados(cursor, Projecao('', 'FROM dbo.NotasFiscais nf', ''), 1, 5, 6, base,
                                        confirmado=True)
        self.assertEqual(docs, {(1, 20), (2, 5), (2, 7), (2, 8), (2, 32), (2, 40)})
        self.assertIn('K.CodPedido=M.CodPedido', cursor.calls[1][0])
        self.assertIn('K.Codigo=ISNULL(pd.CodVendInterno, nf.CodVendInterno)', cursor.calls[2][0])

    def test_product_price_changes_do_not_reprocess_history(self):
        keys = {table: [(8,)] if table == 'Produtos' else [] for table in KEYS}
        cursor = Cursor([(8, 'Produto', 'Grupo', 'MAR', 'Marca')])
        base = SimpleNamespace(documentos_anteriores=lambda _: [],
                               descricoes_de_produtos=lambda _: [('8', 'Produto', 'Grupo', 'MAR', 'Marca')])
        with patch('produtos_rsys.chaves_alteradas', return_value=keys):
            docs = documentos_alterados(cursor, Projecao('', 'FROM dbo.NotasFiscais nf', ''), 1, 5, 6, base,
                                        confirmado=False)
        self.assertEqual(docs, set())
        self.assertEqual(len(cursor.calls), 1)

    def test_first_chevrolet_reconciliation_corrects_product_membership(self):
        keys = {table: [(8,)] if table == 'Produtos' else [] for table in KEYS}
        cursor = Cursor([(8, 'Produto', 'Grupo', 'MAR', 'Marca')], [(2, 1, 100), (2, 2, 200)])
        base = SimpleNamespace(documentos_anteriores=lambda _: [],
                               descricoes_de_produtos=lambda _: [('8', 'Produto', 'Grupo', 'MAR', 'Marca')],
                               movimentos_de_produtos=lambda _: [(2, 2, 200), (2, 3, 300)])
        with patch('produtos_rsys.chaves_alteradas', return_value=keys):
            docs = documentos_alterados(cursor, Projecao('', 'FROM dbo.NotasFiscais nf', ''), 2, 5, 6, base,
                                        confirmado=False)
        self.assertEqual(docs, {(2, 1), (2, 3)})
