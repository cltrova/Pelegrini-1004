"""Jornal de chaves de NF para a tabela do RSYS que não possui chave primária."""
import argparse
import os
from contextlib import closing
from pathlib import Path

from change_tracking_produtividade import conferir
from sincronizar_produtos import conectar

TABELA = 'dbo.PelegriniBI_NFChavesAlteradas'
GATILHO = 'dbo.PelegriniBI_ObservarChavesNF'
DDL_TABELA = f"""CREATE TABLE {TABELA} (
    id bigint IDENTITY PRIMARY KEY, sequencia int NOT NULL, auxiliar int NOT NULL,
    gravado_em datetime2(0) NOT NULL DEFAULT SYSUTCDATETIME())"""
DDL_GATILHO = f"""CREATE TRIGGER {GATILHO} ON dbo.LogUsuarioChaves AFTER INSERT,UPDATE,DELETE AS
BEGIN
    IF ROWCOUNT_BIG()=0 RETURN;
    SET NOCOUNT ON;
    INSERT INTO {TABELA}(sequencia,auxiliar)
    SELECT NumSequencia,SequenciaAux FROM inserted
    WHERE Tabela='NotasFiscais' AND Campo IN ('CodControle','TipoControle')
      AND NumSequencia IS NOT NULL AND SequenciaAux IS NOT NULL
    UNION
    SELECT NumSequencia,SequenciaAux FROM deleted
    WHERE Tabela='NotasFiscais' AND Campo IN ('CodControle','TipoControle')
      AND NumSequencia IS NOT NULL AND SequenciaAux IS NOT NULL;
END"""


def estado(c):
    c.execute(f"""SELECT t.object_id,ct.object_id,tr.object_id,tr.is_disabled,
        OBJECT_DEFINITION(tr.object_id), CONVERT(varchar(30),tr.modify_date,126)
        FROM (SELECT 1 n) a LEFT JOIN sys.tables t ON t.object_id=OBJECT_ID('{TABELA}')
        LEFT JOIN sys.change_tracking_tables ct ON ct.object_id=t.object_id
        LEFT JOIN sys.triggers tr ON tr.object_id=OBJECT_ID('{GATILHO}') AND tr.parent_id=OBJECT_ID('dbo.LogUsuarioChaves')""")
    tabela, ct, trigger, desativado, definicao, alterado = c.fetchone()
    if not any((tabela, ct, trigger)):
        return None
    if not tabela or not ct or not trigger or desativado or definicao != DDL_GATILHO:
        raise ValueError('O jornal de chaves existente não corresponde à configuração esperada')
    return str(tabela)+'/'+str(trigger)+'/'+alterado


def instalar(c):
    conferir(c)
    if estado(c):
        return
    c.execute("SET XACT_ABORT ON; SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 1200; BEGIN TRAN")
    try:
        c.execute(DDL_TABELA)
        c.execute(f'ALTER TABLE {TABELA} ENABLE CHANGE_TRACKING')
        c.execute(DDL_GATILHO)
        if not estado(c):
            raise ValueError('Falha na verificação do gatilho')
        c.execute('COMMIT')
    except Exception:
        c.execute('IF @@TRANCOUNT>0 ROLLBACK')
        raise


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    modo = parser.add_mutually_exclusive_group()
    modo.add_argument('--aplicar', action='store_true')
    modo.add_argument('--limpar', action='store_true')
    args = parser.parse_args()
    with closing(conectar(Path(os.environ['CREDENTIALS_DIRECTORY'])/'sql.json','10041',timeout=8,porta_tunel=15007)) as origem, closing(origem.cursor()) as cursor:
        if args.aplicar:
            instalar(cursor)
        if args.limpar and estado(cursor):
            cursor.execute(f"""SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 1000;
                DECLARE @min bigint=CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('{TABELA}'));
                DELETE TOP(1000) j FROM {TABELA} j
                WHERE @min IS NOT NULL AND j.gravado_em<DATEADD(day,-7,SYSUTCDATETIME())
                AND NOT EXISTS(SELECT 1 FROM CHANGETABLE(CHANGES {TABELA},@min) c WHERE c.id=j.id)""")
        print('Gatilho de chaves de NF:', 'ativo e validado' if estado(cursor) else 'ausente')
