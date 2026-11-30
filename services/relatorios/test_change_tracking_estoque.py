import unittest

from change_tracking_estoque import CHAVES, configurar_estoque


class CursorSimulado:
    def __init__(self, *, banco='RSYS2003_CT', retencao=2, sem_chave=None):
        self.banco = banco
        self.retencao = retencao
        self.sem_chave = sem_chave
        self.ligadas = set()
        self.alteracoes = []
        self.sql = ''

    def execute(self, sql, _params=None):
        self.sql = sql
        if sql.startswith('ALTER TABLE'):
            tabela = sql.split('[')[1].split(']')[0]
            self.ligadas.add(tabela)
            self.alteracoes.append(tabela)

    def fetchone(self):
        if 'snapshot_isolation_state_desc' in self.sql:
            return self.banco, 'ON', 1, True, self.retencao, 3
        if 'MIN_VALID_VERSION' in self.sql:
            return tuple(90 for _ in CHAVES)
        if 'CURRENT_VERSION' in self.sql:
            return (100,)
        raise AssertionError(self.sql)

    def fetchall(self):
        return [(tabela, coluna, False if tabela in self.ligadas else None, 1, 1)
                for tabela, colunas in CHAVES.items() for coluna in colunas
                if (tabela, coluna) != self.sem_chave]


class ChangeTrackingEstoqueTest(unittest.TestCase):
    def test_confere_antes_de_ativar_e_e_idempotente(self):
        cursor = CursorSimulado()
        self.assertEqual(configurar_estoque(cursor, '1004')['ativadas'], [])
        self.assertEqual(cursor.alteracoes, [])
        resultado = configurar_estoque(cursor, '1004', aplicar=True)
        self.assertEqual(set(resultado['ativadas']), set(CHAVES))
        self.assertEqual(resultado['versao'], 100)
        self.assertEqual(configurar_estoque(cursor, '1004', aplicar=True)['ativadas'], [])
        self.assertEqual(len(cursor.alteracoes), len(CHAVES))

    def test_banco_retencao_ou_chaves_incorretos_nao_sao_alterados(self):
        for cursor in (CursorSimulado(banco='Outro'), CursorSimulado(retencao=3),
                       CursorSimulado(sem_chave=('EstoqueProduto', 'Empresa'))):
            with self.subTest(cursor=cursor), self.assertRaises(ValueError):
                configurar_estoque(cursor, '1004', aplicar=True)
            self.assertEqual(cursor.alteracoes, [])


if __name__ == '__main__':
    unittest.main()
