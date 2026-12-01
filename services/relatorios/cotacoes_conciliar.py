"""Concilia uma carga inicial de cotações com um snapshot consistente do RSYS."""
import argparse
from contextlib import closing
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path
import sqlite3

from cotacoes_abertas import ESCOPOS, SQL
from cotacoes_carga import DEPENDENCIAS
from sincronizar_produtos import DATABASES, conectar

SELECAO = SQL.index('SELECT P.CodPedido,')
TABELAS = SQL.index('from  Pedidos P')
ORDEM = SQL.index('Order by\n')
CHAVES = (SQL[:SELECAO] + 'SELECT P.CodPedido,COUNT_BIG(*)\n' + SQL[TABELAS:ORDEM]
          + ' GROUP BY P.CodPedido OPTION(MAXDOP 1,RECOMPILE)')
RELEITURA = SQL.replace('where (P.TipoPedido = 2)', 'where (P.TipoPedido = 2) AND P.CodPedido IN %s')


def conciliar(arquivo, empresa, credencial, tunel):
    filial, usuario = ESCOPOS[empresa]
    args = (date(1753, 1, 1), date(9999, 12, 31), filial, usuario, '', 'Z999999')
    sqlite3.register_adapter(Decimal, str)
    sqlite3.register_adapter(datetime, lambda valor: valor.isoformat(sep=' '))
    with closing(sqlite3.connect(arquivo.resolve().as_uri() + '?mode=rw', uri=True)) as local, \
            closing(conectar(credencial, empresa, timeout=35, porta_tunel=tunel)) as db, closing(db.cursor()) as cur:
        local.execute('BEGIN IMMEDIATE')
        estado = local.execute('SELECT empresa,filial,versao,identidade FROM estado').fetchone()
        progresso = local.execute('SELECT proximo,ultimo FROM progresso').fetchone()
        if not estado or estado[:2] != (empresa, filial) or not progresso or progresso[0] <= progresso[1]:
            raise ValueError('Captura incompleta ou de outra filial')
        desde, identidade = estado[2:]
        cur.execute('''SET NOCOUNT ON; SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 2000;
            SET TRANSACTION ISOLATION LEVEL SNAPSHOT; BEGIN TRANSACTION;
            SELECT DB_NAME(), SYSUTCDATETIME(), CHANGE_TRACKING_CURRENT_VERSION(),
                CONVERT(varchar(36),database_guid),CONVERT(varchar(36),recovery_fork_guid)
            FROM sys.database_recovery_status WHERE database_id=DB_ID()''')
        banco, instante, versao, guid, fork = cur.fetchone()
        if banco != DATABASES[empresa] or identidade != f'{guid}/{fork}':
            raise ValueError('Identidade da origem mudou')
        cur.execute('SELECT ' + ','.join(
            f"CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('{tab}'))" for tab in DEPENDENCIAS))
        if versao is None or any(v is None or not v <= desde <= versao for v in cur.fetchone()):
            raise ValueError('Janela do Change Tracking vencida')

        # As demais dimensões exigem rever os valores históricos antes de avançar a versão.
        # Junções com chave única e sem colunas expostas não mudam a lista.
        resolvidas = {'dbo.Pedidos', 'dbo.Entidades', 'dbo.NotasFiscais',
                      'dbo.Bancos', 'dbo.CondPagto', 'dbo.Operacoes'}
        dimensoes = [tab for tab in DEPENDENCIAS if tab not in resolvidas]
        # A projeção consulta Usuarios exclusivamente pelo usuário RSYS da filial.
        filtros = {'dbo.Usuarios': f' WHERE c.Codigo = {usuario}'}
        cur.execute(' UNION ALL '.join(
            f"SELECT '{tab}' WHERE EXISTS(SELECT 1 FROM CHANGETABLE(CHANGES {tab}, %s) c"
            f"{filtros.get(tab, '')})" for tab in dimensoes
        ), (desde,) * len(dimensoes))
        if alteradas := cur.fetchall():
            raise ValueError(f'Dimensões exigem nova captura: {alteradas}')

        cur.execute('''SELECT CodPedido FROM CHANGETABLE(CHANGES dbo.Pedidos,%s) c WHERE Empresa=%s
            UNION SELECT p.CodPedido FROM CHANGETABLE(CHANGES dbo.Entidades,%s) c
              JOIN dbo.Pedidos p ON p.CodEntidade=c.Codigo AND p.Empresa=%s AND p.TipoPedido=2''',
            (desde, filial, desde, filial))
        afetados = {int(p) for p, in cur.fetchall()}
        confirmada = local.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='conciliacao'"
        ).fetchone() and local.execute('SELECT versao FROM conciliacao').fetchone() == (desde,)
        antigos = dict(local.execute('SELECT pedido,COUNT(*) FROM cotacoes GROUP BY pedido'))
        atuais = antigos
        if afetados or not confirmada:
            # Revisar a associação de todos os pedidos cobre também conversões
            # cuja chave anterior deixou de estar disponível no Change Tracking.
            cur.execute(CHAVES, args)
            atuais = {int(pedido): qtd for pedido, qtd in cur.fetchall()}
            afetados.update(p for p in antigos.keys() | atuais.keys() if antigos.get(p) != atuais.get(p))
        afetados.intersection_update(antigos.keys() | atuais.keys())
        pedidos = sorted(afetados)
        with local:
            for inicio in range(0, len(pedidos), 200):
                lote = pedidos[inicio:inicio + 200]
                cur.execute(RELEITURA, (*args, tuple(lote)))
                linhas = cur.fetchall()
                local.executemany('DELETE FROM cotacoes WHERE pedido=?', ((p,) for p in lote))
                local.executemany('INSERT INTO cotacoes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', linhas)
            if dict(local.execute('SELECT pedido,COUNT(*) FROM cotacoes GROUP BY pedido')) != atuais:
                raise ValueError('Quantidade por pedido diverge da origem')
            cur.execute('ROLLBACK')
            local.execute('CREATE TABLE IF NOT EXISTS conciliacao(versao INTEGER NOT NULL)')
            local.execute('DELETE FROM conciliacao')
            local.execute('INSERT INTO conciliacao VALUES (?)', (versao,))
            local.execute('UPDATE estado SET versao=?,origem=?',
                          (versao, instante.replace(tzinfo=timezone.utc).isoformat()))
        return sum(atuais.values()), len(pedidos), versao


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('empresa', choices=ESCOPOS)
    parser.add_argument('arquivo', type=Path)
    parser.add_argument('--sql', type=Path, required=True)
    parser.add_argument('--tunel', type=int, required=True)
    args = parser.parse_args()
    print(conciliar(args.arquivo, args.empresa, args.sql, args.tunel), flush=True)
