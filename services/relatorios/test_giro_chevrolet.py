from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from captura_estoque import CapturaEstoque
from giro_chevrolet import primeira_pagina
from historico import RelatorioVencido


class GiroChevroletTest(unittest.TestCase):
    def test_saldo_de_duas_filiais_devolucao_produto_sem_venda_e_fonte_vencida(self):
        agora = datetime.now(timezone.utc)
        with TemporaryDirectory() as tmp, closing(CapturaEstoque(Path(tmp), '10041')) as base:
            base.iniciar('cch', 1, agora-timedelta(seconds=3), {2: (1,2), 3:(None,None)})
            dia = (agora-timedelta(days=2)).replace(tzinfo=None)
            base.gravar_lote(2, 1, 3, [(2,1,2,10,dia,61,2,6,120,10,10001),(2,2,2,10,dia,78,1,2,40,10,10001)])
            base.iniciar_catalogo('cch', 2, agora-timedelta(seconds=2))
            base.gravar_saldos(base.estado_catalogo(), [
                (f, p, 'Produto', 'A', 10001, 12 if f==2 else 0, 10, 1, marca, 'Grupo', str(f), 1)
                for p,marca in [(10,'GM'),(11,'AGRALE')] for f in (2,3)])
            base.gravar_saldos(base.estado_catalogo(), [])
            base.aplicar(base.estado(), agora, 3, set(), set(), [], [], catalogo=base.estado_catalogo(),
                         marcas={},filiais={2:'Casa 2',3:'Casa 3'},operacoes_venda={61,62},linhas_ultimas=[])
            report = primeira_pagina(base)['dados']
            self.assertEqual(report['total'],2)
            self.assertEqual(report['itens'][0]['total_vendas'],4)
            self.assertEqual(report['itens'][0]['valor_estoque'],120)
            self.assertEqual(report['itens'][0]['total_saida_venda'],60)
            self.assertEqual(report['resumo']['counts']['excesso'],1)
            self.assertIsNone(report['itens'][1]['dias_sem_venda'])
            recorte = primeira_pagina(base, filtros={'status':['faltando'], 'busca':'PROD', 'marcas':['GM'],
                                                   'ordem':'total_vendas','dir':'asc','limite':1})['dados']
            self.assertEqual((recorte['total'], recorte['itens'][0]['cod_empresa']), (1,3))
            self.assertEqual(recorte['resumo']['counts'], report['resumo']['counts'])
            for offset in (1, 10):
                pagina = primeira_pagina(base, filtros={'limite':1, 'offset':offset})['dados']
                self.assertEqual((pagina['total'], pagina['offset']), (2, 1))
                self.assertEqual(pagina['itens'], report['itens'][1:])
                self.assertEqual(pagina['resumo'], report['resumo'])
            for invalido in ({'ordem': []}, {'dir':'other'}, {'status':['inexistente']}, {'limite':501},
                             {'offset':-1}, {'offset':True}):
                with self.assertRaises(ValueError):
                    primeira_pagina(base, filtros=invalido)
            with self.assertRaises(RelatorioVencido):
                primeira_pagina(base, instante=agora+timedelta(seconds=61))

if __name__ == '__main__':
    unittest.main()
