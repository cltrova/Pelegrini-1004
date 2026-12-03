"""Constrói uma captura isolada de cotações abertas para uma filial do RSYS."""
import argparse
from contextlib import closing
from datetime import date, datetime, timezone
from decimal import Decimal
import os
from pathlib import Path
import sqlite3
from time import monotonic, sleep

from cotacoes_abertas import ESCOPOS, SQL
from sincronizar_produtos import conectar

DEPENDENCIAS = (
    'dbo.Pedidos', 'dbo.Entidades', 'dbo.Vendedores', 'dbo.Cidades',
    'dbo.ParamControle', 'dbo.ExercicioContabil', 'dbo.RestricoesRegistro',
    'dbo.Usuarios', 'dbo.ContratosRelacionamento', 'dbo.NotasFiscais',
    'dbo.Operacoes', 'dbo.CondPagto', 'dbo.Bancos',
)


def capturar(arquivo, empresa, credencial, tunel, tamanho=2000):
    """Grava uma captura inicial em arquivo novo, ainda sem publicá-la."""
    filial, usuario = ESCOPOS[empresa]
    os.umask(0o077)
    inicio = monotonic()
    sqlite3.register_adapter(Decimal, str)
    sqlite3.register_adapter(datetime, lambda valor: valor.isoformat(sep=' '))
    with closing(conectar(credencial, empresa, timeout=30, porta_tunel=tunel)) as origem, \
            closing(origem.cursor()) as cursor, closing(sqlite3.connect(arquivo)) as destino:
        destino.executescript('''
            CREATE TABLE IF NOT EXISTS estado(empresa TEXT NOT NULL, filial INTEGER NOT NULL,
                versao INTEGER NOT NULL, identidade TEXT NOT NULL, origem TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS cotacoes(pedido INTEGER, data TEXT, cliente TEXT, nome_cliente TEXT,
                vendedor_interno INTEGER, vendedor_externo INTEGER, nome_interno TEXT,
                nome_externo TEXT, valor TEXT, margem TEXT, telefone1 TEXT, telefone2 TEXT, email TEXT);
        ''')
        destino.execute("CREATE TABLE IF NOT EXISTS progresso(proximo INTEGER, ultimo INTEGER)")
        observado_em = datetime.now(timezone.utc)
        cursor.execute('''SET NOCOUNT ON; SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 2000;
            SET TRANSACTION ISOLATION LEVEL SNAPSHOT; BEGIN TRANSACTION;
            SELECT DB_NAME(),SYSUTCDATETIME(),CHANGE_TRACKING_CURRENT_VERSION(),
                CONVERT(varchar(36),database_guid),CONVERT(varchar(36),recovery_fork_guid)
            FROM sys.database_recovery_status WHERE database_id=DB_ID()''')
        banco, _, versao, guid, fork = cursor.fetchone()
        esperado = {'1004': 'RSYS2003_CT', '10041': 'RSYS2003_PELEGRINI'}[empresa]
        if banco != esperado or None in (versao, guid, fork):
            raise ValueError('Identidade da origem inválida')
        cursor.execute('SELECT ' + ','.join(
            f"CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('{tabela}'))" for tabela in DEPENDENCIAS
        ))
        limites = cursor.fetchone()
        if any(limite is None or limite > versao for limite in limites):
            raise ValueError('Change Tracking indisponível em uma dependência')
        # A versão inicial é preservada para reconciliar todas as alterações
        # ocorridas enquanto os lotes independentes são capturados.
        cursor.execute('SELECT MIN(CodPedido),MAX(CodPedido) FROM dbo.Pedidos WHERE Empresa=%s', (filial,))
        minimo, maximo = cursor.fetchone()
        cursor.execute('ROLLBACK')
        consulta = SQL.replace('from  Pedidos P',
            'FROM dbo.Pedidos P WITH (FORCESEEK, INDEX(PK_Pedidos))').replace('where (P.TipoPedido = 2)',
            'where (P.TipoPedido = 2) AND P.CodPedido >= %s AND P.CodPedido < %s')
        salvo = destino.execute('SELECT empresa,filial,versao,identidade FROM estado').fetchone()
        identidade = guid + '/' + fork
        if salvo and (salvo[:2] != (empresa, filial) or salvo[3] != identidade
                      or not max(limites) <= salvo[2] <= versao):
            raise ValueError('Captura incompatível com a origem atual')
        if not salvo:
            with destino:
                destino.execute('INSERT INTO estado VALUES (?,?,?,?,?)', (
                    empresa, filial, versao, identidade, observado_em.isoformat(),
                ))
                destino.execute('INSERT INTO progresso VALUES (?,?)', (int(minimo or 0), int(maximo or -1)))
        proximo, ultimo = destino.execute('SELECT proximo,ultimo FROM progresso').fetchone()
        for primeiro in range(proximo, ultimo + 1, tamanho):
            cursor.execute('SET TRANSACTION ISOLATION LEVEL SNAPSHOT; BEGIN TRANSACTION')
            cursor.execute(consulta, (date(1753, 1, 1), date(9999, 12, 31),
                filial, usuario, '', 'Z999999', primeiro, primeiro + tamanho))
            with destino:
                while lote := cursor.fetchmany(2048):
                    destino.executemany('INSERT INTO cotacoes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', lote)
                cursor.execute('ROLLBACK')
                destino.execute('UPDATE progresso SET proximo=?', (primeiro + tamanho,))
            print(empresa, 'capturado até pedido', primeiro + tamanho - 1, flush=True)
            sleep(3)
        with destino:
            destino.execute('CREATE INDEX IF NOT EXISTS cotacoes_pedido ON cotacoes(pedido)')
            destino.execute('CREATE INDEX IF NOT EXISTS cotacoes_data ON cotacoes(data,pedido)')
        total, = destino.execute('SELECT COUNT(*) FROM cotacoes').fetchone()
    return total, round(monotonic() - inicio, 2)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('empresa', choices=ESCOPOS)
    parser.add_argument('arquivo', type=Path)
    parser.add_argument('--sql', type=Path, required=True)
    parser.add_argument('--tunel', type=int, required=True)
    parser.add_argument('--lote', type=int, choices=(250, 500, 1000, 2000, 8000), default=2000)
    args = parser.parse_args()
    print(capturar(args.arquivo, args.empresa, args.sql, args.tunel, args.lote), flush=True)
