"""Rastreamento das dependências da Produtividade da Chevrolet. Executar primeiro sem --aplicar."""
import argparse
import os
from contextlib import closing
from pathlib import Path

from sincronizar_produtos import conectar

CHAVES = {
    'AppLogistica.Alocacao': 'IdAlocacao',
    'AppLogistica.AlocacaoItem': 'IdAlocacaoItem',
    'AppLogistica.Separacao': 'IdSeparacao',
    'AppLogistica.PedidoSeparacao': 'IdPedidoSeparacao',
    'AppLogistica.PedidoSeparacaoItem': 'IdPedidoSeparacaoItem',
    'AppLogistica.Usuario': 'IdUsuario',
    'AppLogistica.Produtivo': 'IdProdutivo',
    'dbo.Pedidos': 'CodPedido,Empresa',
    'dbo.MovEstoque': 'NumLancamento,Empresa',
    'dbo.Produtos': 'Codigo',
    'dbo.Grupos': 'Codigo',
    'dbo.StatusPedidoLog': 'CodPedido,Empresa,Sequencia',
    'dbo.ConferenciaLog': 'Empresa,NumSequencia',
    'dbo.Usuarios': 'Codigo',
    'dbo.Colaborador': 'Codigo',
    'dbo.LogUsuario': 'NumSequencia,SequenciaAux',
    'dbo.Operacoes': 'Codigo',
    'dbo.NotasFiscais': 'CodControle,Empresa,TipoControle',
}


def conferir(cursor):
    cursor.execute("""SELECT DB_NAME(), D.snapshot_isolation_state_desc, CT.retention_period,
        CT.retention_period_units, CT.is_auto_cleanup_on FROM sys.databases D
        JOIN sys.change_tracking_databases CT ON CT.database_id=D.database_id WHERE D.database_id=DB_ID()""")
    if cursor.fetchone() != ('RSYS2003_PELEGRINI', 'ON', 2, 3, True):
        raise ValueError('Banco ou política de Change Tracking inesperada')
    cursor.execute("""SELECT s.name+'.'+t.name, c.name, ct.object_id FROM sys.schemas s
        JOIN sys.tables t ON t.schema_id=s.schema_id
        JOIN sys.indexes i ON i.object_id=t.object_id AND i.is_primary_key=1
        JOIN sys.index_columns k ON k.object_id=i.object_id AND k.index_id=i.index_id AND k.key_ordinal>0
        JOIN sys.columns c ON c.object_id=k.object_id AND c.column_id=k.column_id
        LEFT JOIN sys.change_tracking_tables ct ON ct.object_id=t.object_id
        WHERE s.name+'.'+t.name IN %s ORDER BY s.name,t.name,k.key_ordinal""", (tuple(CHAVES),))
    chaves = {}
    ligadas = set()
    for nome, coluna, rastreada in cursor.fetchall():
        chaves.setdefault(nome, []).append(coluna)
        if rastreada is not None:
            ligadas.add(nome)
    if {nome: ','.join(colunas) for nome, colunas in chaves.items()} != CHAVES:
        raise ValueError('A chave primária de uma dependência não corresponde ao contrato')
    return ligadas


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--aplicar', action='store_true')
    args = parser.parse_args()
    credencial = Path(os.environ['CREDENTIALS_DIRECTORY']) / 'sql.json'
    with closing(conectar(credencial, '10041', timeout=12, porta_tunel=15007)) as db, closing(db.cursor()) as cur:
        cur.execute('SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 1000;')
        faltam = CHAVES.keys() - conferir(cur)
        for nome in sorted(faltam):
            if args.aplicar:
                cur.execute(f'ALTER TABLE {nome} ENABLE CHANGE_TRACKING WITH (TRACK_COLUMNS_UPDATED=OFF)')
            print(nome, 'ativada' if args.aplicar else 'pendente', flush=True)
        print('Tabelas rastreadas:', len(conferir(cur)), '/', len(CHAVES))
