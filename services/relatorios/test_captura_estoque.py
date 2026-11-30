from contextlib import closing
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from captura_estoque import CapturaEstoque
from carregar_estoque import DEPENDENCIAS, iniciar_leitura


def movimento(numero, *, empresa=2, filial=2, operacao=61, tipo=2):
    return (empresa, numero, filial, 123, datetime(2026, 11, 1), operacao, tipo,
            Decimal('1.250'), Decimal('10.50'), Decimal('4.1250'), 10001)


class CapturaEstoqueTest(unittest.TestCase):
    def setUp(self):
        self.temp = self.enterContext(TemporaryDirectory())
        self.base = self.enterContext(closing(CapturaEstoque(Path(self.temp), '10041')))
        self.origem = datetime.now(timezone.utc)
        self.base.iniciar('banco-revisao', 10, self.origem, {2: (1, 20), 3: (None, None)})

    def test_lotes_vazios_e_retoma_apos_reabertura(self):
        self.assertEqual(self.base.gravar_lote(2, 1, 11, [movimento(1), movimento(3)]), 2)
        self.assertEqual(self.base.gravar_lote(2, 11, 21, []), 0)
        estado = self.base.estado()
        self.assertEqual(estado['lotes'], [(2, 21, 21), (3, 0, 0)])
        self.assertEqual(estado['total'], 2)
        self.base.close()
        with closing(CapturaEstoque(Path(self.temp), '10041')) as aberta:
            self.assertEqual(aberta.estado(), estado)

    def test_lote_fora_do_escopo_ou_interrompido_nao_avanca(self):
        estado = self.base.estado()
        with self.assertRaises(ValueError):
            self.base.gravar_lote(2, 1, 11, [movimento(1), movimento(2, filial=80)])
        self.assertEqual(self.base.estado(), estado)

        def interrompido():
            yield movimento(1)
            raise RuntimeError('leitura interrompida')
        with self.assertRaises(RuntimeError):
            self.base.gravar_lote(2, 1, 11, interrompido())
        self.assertEqual(self.base.estado(), estado)

    def test_nao_permite_pular_lote_nem_substituir_ancora(self):
        with self.assertRaises(ValueError):
            self.base.gravar_lote(2, 11, 21, [movimento(12)])
        with self.assertRaises(ValueError):
            self.base.iniciar('outra', 11, self.origem, {2: (1, 20), 3: (None, None)})
        self.assertEqual(self.base.estado()['total'], 0)


class CursorRsys:
    def __init__(self, banco='RSYS2003_CT', minimo=5):
        self.banco, self.minimo = banco, minimo
        self.sql = ''

    def execute(self, sql):
        self.sql = sql

    def fetchone(self):
        if 'database_recovery_status' in self.sql:
            return self.banco, datetime(2026, 11, 30), 20, 'guid', 'fork'
        return tuple(self.minimo for _ in DEPENDENCIAS)


class AncoraEstoqueTest(unittest.TestCase):
    def test_confirma_banco_versao_e_retencao_antes_de_continuar(self):
        identidade, versao, origem = iniciar_leitura(CursorRsys(), '1004')
        self.assertEqual(versao, 20)
        self.assertEqual(origem.tzinfo, timezone.utc)
        estado = {'identidade': identidade, 'watermark': 10}
        self.assertEqual(iniciar_leitura(CursorRsys(), '1004', estado)[1], 20)
        with self.assertRaises(ValueError):
            iniciar_leitura(CursorRsys(minimo=11), '1004', estado)
        with self.assertRaises(ValueError):
            iniciar_leitura(CursorRsys(banco='Outro'), '1004', estado)
        with self.assertRaises(ValueError):
            iniciar_leitura(CursorRsys(), '1004', estado | {'identidade': 'outro-banco'})


if __name__ == '__main__':
    unittest.main()
