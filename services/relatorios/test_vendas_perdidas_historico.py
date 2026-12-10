from contextlib import closing
from datetime import date, timedelta
from io import BytesIO
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from sincronizar_vendas_perdidas import FATOS, NOMES, aplicar
from test_sincronizar_vendas_perdidas import ORIGEM, carregar_exemplo, linha
from vendas_perdidas_historico import gravar_periodo


class HistoricoVendasPerdidasTest(unittest.TestCase):
    def test_contrato_periodo_vendedor_cliente_e_frescor(self):
        with TemporaryDirectory() as temp:
            arquivo = Path(temp) / 'perdas.sqlite'
            data, bruto = linha(1, 10, 80)
            registro = json.loads(bruto) | {
                'Quebra': 'X', 'SubQuebra': ' ', 'Pedido.Data': data, 'Pedido.Motivo': 99,
                'Item.Descricao Produto': 'Peça', 'Item.Quantidade': '2.00', 'Item.Quantidade Pedida': '3.00',
                'Item.Quantidade Atendida': '1.00', 'Item.ValorMedio': '40.50', 'Item.ValorTotal': '81.00',
                '_vendedor_nome': 'Equipe',
            }
            alteradas = dict.fromkeys((*FATOS, *NOMES), ())
            with closing(sqlite3.connect(arquivo)) as db:
                estado = carregar_exemplo(db, '1004')
                db.execute('PRAGMA user_version=2')
                db.commit()
                aplicar(db, estado, 4, ORIGEM, alteradas, [(data, json.dumps(registro))], None)

            ini, fim = date(2026, 11, 25), date(2026, 11, 26)
            destino = BytesIO()
            self.assertEqual(gravar_periodo(arquivo, '1004', ini, fim, 18, 'c000001', destino, agora=ORIGEM), ORIGEM)
            [original] = json.loads(destino.getvalue())
            self.assertEqual(original['CodCotacao'], '1004:perda:80:30:2026-11-25:99:C000001:18:0')
            self.assertEqual((original['ValorTotal'], original['Status'], original['NomeVendedor']),
                             (81, 'venda_perdida', 'Equipe'))

            destino = BytesIO()
            gravar_periodo(arquivo, '1004', ini, ini, 18, 'C000001', destino, agora=ORIGEM)
            self.assertEqual(json.loads(destino.getvalue()), [original])

            for fim_filtrado, vendedor, cliente in ((fim, 14, 'C000001'), (fim, 18, 'C000002')):
                destino = BytesIO()
                gravar_periodo(arquivo, '1004', ini, fim_filtrado, vendedor, cliente, destino, agora=ORIGEM)
                self.assertEqual(destino.getvalue(), b'[]')
            with self.assertRaises(ValueError):
                gravar_periodo(arquivo, '1004', ini, fim, None, '', BytesIO(), agora=ORIGEM + timedelta(seconds=60))
            with self.assertRaises(ValueError):
                gravar_periodo(arquivo, '10041', ini, fim, None, '', BytesIO(), agora=ORIGEM)
