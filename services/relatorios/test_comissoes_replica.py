from contextlib import closing, contextmanager
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from pymssql import OperationalError

from carregar_comissoes import _ajustar_janela, _conectar_com_retentativa, carregar, sincronizar
from comissoes_apuracao import apurar, contribuir, totalizar_por_dia
from comissoes_replica import aplicar_fatos, consultar, gravar_cadastros, preparar
import comissoes_rsys
from historico import RelatorioVencido


D = Decimal
INICIO = date(2026, 1, 15)
FIM = date(2026, 3, 15)
AGORA = datetime(2026, 12, 2, tzinfo=timezone.utc)
METAS = ([(2, 7, 'Primeiro trimestre', datetime(2026, 1, 1), datetime(2026, 3, 31), 63)],
         [(2, 7, 10, 1, D('1234.56'), D('20.00'))])


def venda(codigo, dia, *, filial=2, valor='205.02', operacao=61):
    return (filial, codigo, datetime.combine(dia, datetime.min.time()), 10, operacao,
            D(valor), D('3.10'), D('2.12'), D('0.30'), D('0.40'),
            D('11.2345'), D('1.0000'), D('2.37'), 31)


class ComissoesReplicaTest(unittest.TestCase):
    def test_ajusta_o_periodo_sem_aumentar_o_limite_de_linhas(self):
        self.assertEqual(_ajustar_janela(15, 2500, 650), 24)
        self.assertEqual(_ajustar_janela(31, 4800, 800), 25)
        self.assertEqual(_ajustar_janela(31, 200, 30), 62)
        self.assertEqual(_ajustar_janela(62, 0, 0), 93)
        self.assertEqual(_ajustar_janela(4, 0, 4800), 3)

    def test_reabre_conexao_transitoria_sem_repetir_erro_de_credencial(self):
        conexao = object()
        abrir = Mock(side_effect=[OperationalError(20017, b'EOF'), OperationalError((20002, b'TDS')), conexao])
        with patch('carregar_comissoes.sleep') as pausa:
            self.assertIs(_conectar_com_retentativa(abrir), conexao)
            self.assertEqual([chamada.args for chamada in pausa.call_args_list], [(2,), (4,)])

        negado = Mock(side_effect=OperationalError(18456, b'login'))
        with self.assertRaises(OperationalError):
            _conectar_com_retentativa(negado)
        negado.assert_called_once()

    def test_faixas_do_dia_e_do_mes_somam_sem_repetir_os_documentos(self):
        brutas = [
            venda(1, date(2026, 1, 14), valor='500.00'),
            venda(2, date(2026, 1, 15)), venda(3, date(2026, 2, 14)),
            venda(3, date(2026, 2, 14), filial=3, valor='12.67'),
            venda(4, date(2026, 3, 15), valor='20.10'),
            venda(5, date(2026, 3, 16), valor='900.00'),
            venda(6, date(2026, 2, 1), valor='75.50', operacao=77),
        ]
        devolucao = (2, 1, 3, datetime(2026, 2, 14), 10, 77, D('8.00'), D('0.02'), D('0.01'))
        with TemporaryDirectory() as temp, closing(sqlite3.connect(Path(temp) / 'relatorio.sqlite')) as base:
            arquivo = Path(temp) / 'relatorio.sqlite'
            preparar(base)
            with base:
                base.execute('INSERT INTO estado VALUES (1,?,?,?,?,1)', ('10041', 'origem', 10, AGORA.isoformat()))
                aplicar_fatos(base, (), contribuir(brutas, [devolucao]))
                gravar_cadastros(base, METAS, {10: 'Vendedor'}, {61: 0, 77: 1})
            def verificar(ops, faturados, devolvidos):
                diretos = totalizar_por_dia(faturados, devolvidos, ops)
                resultado = consultar(arquivo, '10041', INICIO, FIM, agora=AGORA, calcula_st=True)
                self.assertEqual(resultado['dados'], apurar('10041', INICIO, FIM, diretos, METAS,
                                                            {10: 'Vendedor'}, calcula_st=True))
                self.assertEqual(resultado['versao'], '10')
            verificar({61: 0, 77: 1}, brutas, [devolucao])
            movido = venda(3, date(2026, 3, 1), valor='2.09')
            with base:
                base.execute('BEGIN IMMEDIATE')
                aplicar_fatos(base, [(1, 2, 1, 3)], contribuir([movido], []))
                gravar_cadastros(base, METAS, {10: 'Vendedor'}, {61: 0, 77: 0})
            verificar({61: 0, 77: 0}, [*brutas[:2], movido, *brutas[3:]], [])
            with self.assertRaises(RelatorioVencido):
                consultar(arquivo, '10041', INICIO, FIM, agora=AGORA + timedelta(seconds=60))
            with self.assertRaises(ValueError):
                consultar(arquivo, '10041', INICIO, FIM, filial=1, agora=AGORA)
            with self.assertRaises(RelatorioVencido):
                consultar(arquivo, '1004', INICIO, FIM, agora=AGORA)

    def test_retoma_a_carga_e_reconcilia_antes_de_publicar(self):
        cursor = Mock()
        legado = date(1900, 1, 1)
        ontem = date(2026, 2, 1)
        hoje = date(2026, 3, 6)
        versao = 10

        @contextmanager
        def ler(_conectar, _empresa, estado):
            if estado:
                self.assertLessEqual(estado['watermark'], versao)
            yield cursor, ('origem', versao, AGORA)

        def limites(_cursor, _empresa, filial):
            return (legado, hoje) if filial == 2 else (None, None)

        with TemporaryDirectory() as temp, closing(sqlite3.connect(Path(temp) / 'relatorio.sqlite')) as base:
            arquivo = Path(temp) / 'relatorio.sqlite'
            with (
                patch('carregar_comissoes._leitura', ler),
                patch('carregar_comissoes.limites', side_effect=limites),
                patch('carregar_comissoes.vendas', side_effect=[[], [venda(1, ontem)], [venda(2, hoje)]]) as fonte,
                patch('carregar_comissoes.devolucoes', return_value=[]),
                patch('carregar_comissoes.proximo_dia', return_value=ontem) as pular,
                patch('builtins.print'),
            ):
                carregar(base, '10041', Mock(), max_lotes=1)
                with self.assertRaises(ValueError):
                    sincronizar(base, '10041', Mock())
                carregar(base, '10041', Mock(), max_lotes=1)
                carregar(base, '10041', Mock(), max_lotes=1)
                pular.assert_called_once_with(cursor, '10041', 2, date(1900, 2, 1))
                self.assertEqual([c.args[-2:] for c in fonte.call_args_list],
                                 [(legado, date(1900, 2, 1)), (ontem, date(2026, 3, 4)),
                                  (date(2026, 3, 4), date(2026, 3, 7))])
                with self.assertRaises(RelatorioVencido):
                    consultar(arquivo, '10041', INICIO, FIM, agora=AGORA)
                versao = 11
                with (
                    patch('carregar_comissoes.alteracoes', return_value=([(0, 2, 0, 1)], [], [])) as ct,
                    patch('carregar_comissoes.metas', return_value=METAS),
                    patch('carregar_comissoes.vendedores', return_value={10: 'Vendedor'}),
                    patch('carregar_comissoes.operacoes', return_value={61: 0}),
                ):
                    self.assertEqual(sincronizar(base, '10041', Mock())['exclusoes'], 1)
                    ct.assert_called_once_with(cursor, '10041', 10, 11)
            resultado = consultar(arquivo, '10041', INICIO, FIM, agora=AGORA)
            self.assertEqual(resultado['versao'], '11')
            self.assertEqual(resultado['dados'][0]['FaturadoAteHoje'], D('205.70'))

    def test_um_dia_acima_do_limite_usa_a_chave_do_documento(self):
        dia = date(2026, 2, 1)
        cursor = Mock()
        linhas = [venda(n, dia) for n in range(1, 5)]
        cursor.fetchall.side_effect = [linhas[:3], linhas[:3], linhas[3:]]
        with patch.object(comissoes_rsys, 'MAX_LINHAS', 2):
            self.assertEqual(comissoes_rsys.vendas(cursor, '10041', 2, dia, dia + timedelta(days=1)), linhas)
        self.assertEqual(cursor.execute.call_args.args[1][-3:], (linhas[2][2], linhas[2][2], 3))
