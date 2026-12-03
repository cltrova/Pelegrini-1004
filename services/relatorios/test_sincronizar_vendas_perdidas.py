from contextlib import closing
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from carregar_vendas_perdidas import ESQUEMA
from sincronizar_vendas_perdidas import FATOS, NOMES, aplicar, converter_captura


ORIGEM = datetime(2026, 12, 2, 16, tzinfo=timezone.utc)


def linha(empresa, chave, pedido, *, cliente='C000001'):
    data = '2026-11-25T11:12:00'
    return data, json.dumps({
        'Empresa': empresa, '_chave_origem': chave,
        'Pedido.Codigo Pedido': pedido, 'Pedido.Codigo Vend Interno': 18,
        'Pedido.Codigo Vend Externo': 14, 'Item.Codigo Entidade': cliente,
        'Item.Codigo Produto': '30', '_cliente_nome': 'Antes',
    })


def carregar_exemplo(db, empresa):
    db.executescript(ESQUEMA)
    estado = (1, empresa, 'identidade', '2000-01-01', '2026-12-03',
              '2026-12-03', 3, ORIGEM.isoformat(), 1)
    db.execute('INSERT INTO estado VALUES (?,?,?,?,?,?,?,?,?)', estado)
    return estado


class SincronizarVendasPerdidasTest(unittest.TestCase):
    def test_move_exclui_e_atualiza_nomes_sem_perder_lancamentos_repetidos(self):
        with closing(sqlite3.connect(':memory:')) as db:
            estado = carregar_exemplo(db, '10041')
            antigos = [linha(2, 10, 80), linha(2, 11, 81), linha(2, 12, 82), linha(0, 22, 0)]
            db.executemany('INSERT INTO perdas VALUES (?,?,?,?)',
                           (('inicial', ordem, *registro) for ordem, registro in enumerate(antigos)))
            db.commit()
            alteradas = dict.fromkeys((*FATOS, *NOMES), ())
            alteradas.update(movimentos=[(10,), (11,)], Entidades=[('c000001', 'Depois')])
            duplicada = linha(0, 23, 0)
            aplicar(db, estado, 4, ORIGEM, alteradas, [linha(2, 10, 90)], [duplicada, duplicada])
            registros = [json.loads(registro) for registro, in db.execute('SELECT registro FROM perdas')]
            self.assertCountEqual([(r['Empresa'], r['_chave_origem'], r['Pedido.Codigo Pedido'])
                                   for r in registros], [(2, 10, 90), (2, 12, 82), (0, 23, 0), (0, 23, 0)])
            self.assertEqual({r['_cliente_nome'] for r in registros}, {'Depois'})
            self.assertEqual(db.execute('SELECT watermark FROM conciliacao').fetchone(), (4,))
            with self.assertRaises(ValueError):
                aplicar(db, estado, 5, ORIGEM, alteradas, [], [])
            self.assertEqual(db.execute('SELECT count(*) FROM perdas').fetchone(), (4,))

    def test_converte_somente_os_pedidos_identificados_e_preserva_a_captura_antiga(self):
        with TemporaryDirectory() as temp:
            origem, destino = (Path(temp) / nome for nome in ('original.sqlite', 'confirmada.sqlite'))
            with closing(sqlite3.connect(origem)) as db, db:
                estado = carregar_exemplo(db, '1004')
                db.executemany('INSERT INTO perdas VALUES (?,?,?,?)',
                               [('inicial', 0, *linha(1, 10, 80)), ('inicial', 1, *linha(1, 11, 80))])
            alteradas = dict.fromkeys((*FATOS, *NOMES), ())
            fonte = Mock()
            com_dados = (4, ORIGEM, alteradas, [linha(1, 11, 80)], None)
            with patch('sincronizar_vendas_perdidas.ler_atualizacao', return_value=com_dados) as ler:
                self.assertEqual(converter_captura(origem, destino, '1004', fonte)[:3], ('1004', 1, 4))
                ler.assert_called_once_with('1004', estado, fonte, pedidos_iniciais=[80])
                with self.assertRaises(FileExistsError):
                    converter_captura(origem, destino, '1004', fonte)
            with closing(sqlite3.connect(origem)) as db:
                self.assertEqual(db.execute('SELECT count(*) FROM perdas').fetchone(), (2,))
            with closing(sqlite3.connect(destino)) as db:
                self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (2,))
                self.assertEqual(db.execute('SELECT watermark FROM conciliacao').fetchone(), (4,))
