"""Réplica local de fatos. Cada arquivo e cada snapshot SQL pertencem a uma única filial."""
import argparse
import logging
import os
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from time import monotonic, sleep

from change_tracking_produtividade import CHAVES
from sincronizar_produtos import conectar
from produtividade import eventos, rastrear_nf
from produtividade.consulta import PROJECAO, anos_disponiveis

ROOT = Path(__file__).parent
DDL = """
PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
CREATE TABLE IF NOT EXISTS jornal_nf(identidade TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS assinaturas(tabela TEXT PRIMARY KEY,assinatura BLOB);
CREATE TABLE IF NOT EXISTS edicao(valor TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS estado(versao INTEGER, identidade TEXT, origem TEXT, filial INTEGER);
CREATE TABLE IF NOT EXISTS evento(doc INTEGER, tipo TEXT, dia TEXT, usuario INTEGER, colaborador INTEGER,
 nome TEXT, unidades NUMERIC, bruto NUMERIC, executado TEXT, id INTEGER);
CREATE INDEX IF NOT EXISTS evento_doc ON evento(doc);
CREATE INDEX IF NOT EXISTS evento_dia ON evento(dia,tipo);
CREATE TABLE IF NOT EXISTS elo(tabela TEXT,chave INTEGER,doc INTEGER,PRIMARY KEY(tabela,chave,doc)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS elo_doc ON elo(doc);
CREATE TABLE IF NOT EXISTS guarda(alocacao INTEGER,dia TEXT,doc TEXT,usuario INTEGER,nome TEXT,unidades NUMERIC,concluida INTEGER);
CREATE INDEX IF NOT EXISTS guarda_dia ON guarda(dia);
CREATE INDEX IF NOT EXISTS guarda_id ON guarda(alocacao);
CREATE TABLE IF NOT EXISTS item_guarda(id INTEGER PRIMARY KEY,alocacao INTEGER);
CREATE INDEX IF NOT EXISTS item_guarda_id ON item_guarda(alocacao);
CREATE TABLE IF NOT EXISTS nota(seq INTEGER,aux INTEGER,dia TEXT,doc INTEGER,usuario INTEGER,colaborador INTEGER,nome TEXT,
 PRIMARY KEY(seq,aux)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS nota_dia ON nota(dia);
"""
sqlite3.register_adapter(Decimal, str)
sqlite3.register_adapter(datetime, lambda d: d.isoformat(sep=" "))


def inserir(db, tabela, n, cur):
    sql = f"INSERT INTO {tabela} VALUES ({','.join('?' for _ in range(n))})"
    total = 0
    while bloco := cur.fetchmany(2048):
        db.executemany(sql, bloco)
        total += len(bloco)
    return total


def remover(db, tabela, coluna, ids):
    if ids is None:
        db.execute(f'DELETE FROM {tabela}')
    else:
        db.executemany(f'DELETE FROM {tabela} WHERE {coluna}=?', ((i,) for i in ids))


def sql_param(sql):
    return sql.replace('%s','?').replace('%','%%').replace('?','%s')


def atualizar_guardas(c, db, filial, desde, dimensoes):
    afetadas = None
    if desde is not None and 'AppLogistica.Usuario' not in dimensoes:
        c.execute('SELECT IdAlocacao FROM CHANGETABLE(CHANGES AppLogistica.Alocacao,%s) c',(desde,))
        afetadas = {r[0] for r in c}
        c.execute("""SELECT c.IdAlocacaoItem,a.IdAlocacao FROM CHANGETABLE(CHANGES AppLogistica.AlocacaoItem,%s) c
            LEFT JOIN AppLogistica.AlocacaoItem i ON i.IdAlocacaoItem=c.IdAlocacaoItem
            LEFT JOIN AppLogistica.Alocacao a ON a.IdAlocacao=i.IdAlocacao AND a.ChaveEmpresa=%s""",(desde,filial))
        for item, atual in c:
            antigo = db.execute('SELECT alocacao FROM item_guarda WHERE id=?',(item,)).fetchone()
            if antigo:
                afetadas.add(antigo[0])
            if atual is not None:
                afetadas.add(atual)
    if afetadas == set():
        return
    cond = ''
    if afetadas is not None:
        eventos.tabela_ids(c,'guardas',afetadas)
        cond=' AND EXISTS (SELECT 1 FROM #guardas x WHERE x.id=a.IdAlocacao)'
    remover(db,'guarda','alocacao',afetadas)
    remover(db,'item_guarda','alocacao',afetadas)
    c.execute((ROOT/'guarda.sql').read_text().replace('/*ALOCACOES*/',cond),(filial,))
    inserir(db,'guarda',7,c)
    c.execute("""SELECT i.IdAlocacaoItem,a.IdAlocacao FROM AppLogistica.Alocacao a
        JOIN AppLogistica.AlocacaoItem i ON i.IdAlocacao=a.IdAlocacao WHERE a.ChaveEmpresa=%s"""+cond,(filial,))
    inserir(db,'item_guarda',2,c)


def atualizar_notas(c, db, filial, desde, dimensoes):
    jornal = rastrear_nf.estado(c)
    salvo = db.execute('SELECT identidade FROM jornal_nf').fetchone()
    incremental = desde is not None and jornal and salvo == (jornal,) and not dimensoes
    if incremental:
        c.execute(f"SELECT CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('{rastrear_nf.TABELA}'))")
        minimo = c.fetchone()[0]
        incremental = minimo is not None and desde >= minimo
    # Mudanças que podem tornar elegível uma nota antiga exigem reconciliação da projeção.
    if incremental:
        dependencias = (
            ('dbo.NotasFiscais','c.Empresa=%s AND c.TipoControle=1'),
            ('dbo.MovEstoque', "c.Empresa=%s AND (c.SYS_CHANGE_OPERATION<>'I' OR EXISTS(SELECT 1 FROM dbo.MovEstoque m WHERE m.Empresa=c.Empresa AND m.NumLancamento=c.NumLancamento AND m.TipoControle=1))"),
            ('dbo.Produtos','1=1'), ('dbo.Operacoes','1=1'),
        )
        verificar = ' OR '.join(
            f'EXISTS(SELECT 1 FROM CHANGETABLE(CHANGES {tab},%s) c WHERE {predicado})'
            for tab,predicado in dependencias)
        args = tuple(arg for _,predicado in dependencias
                     for arg in ((desde,filial) if '%s' in predicado else (desde,)))
        c.execute('SELECT CASE WHEN '+verificar+' THEN 0 ELSE 1 END',args)
        incremental = bool(c.fetchone()[0])
    cond=''
    if incremental:
        c.execute(f"""SELECT c.NumSequencia seq,c.SequenciaAux aux INTO #logs_nf_alterados
            FROM CHANGETABLE(CHANGES dbo.LogUsuario,%s) c
            UNION SELECT j.sequencia,j.auxiliar FROM CHANGETABLE(CHANGES {rastrear_nf.TABELA},%s) c
            JOIN {rastrear_nf.TABELA} j ON j.id=c.id;
            SELECT seq,aux FROM #logs_nf_alterados""",(desde,desde))
        while c.description is None and c.nextset():
            pass
        chaves=c.fetchall()
        if not chaves:
            return
        db.executemany('DELETE FROM nota WHERE seq=? AND aux=?',chaves)
        cond=' AND EXISTS(SELECT 1 FROM #logs_nf_alterados k WHERE k.seq=L.NumSequencia AND k.aux=L.SequenciaAux)'
    else:
        db.execute('DELETE FROM jornal_nf')
        if jornal:
            db.execute('INSERT INTO jornal_nf VALUES(?)',(jornal,))
    # A tabela de chaves não suporta CT. Reconciliamos a projeção completa, inclusive
    # chaves editadas sem mudança no log pai. A tabela temporária retém apenas linhas elegíveis.
    c.execute(sql_param((ROOT/'notas.sql').read_text().replace('/*LOGS*/',cond)),(filial,))
    while c.description is None and c.nextset():
        pass
    db.execute('CREATE TEMP TABLE notas_lidas AS SELECT * FROM nota LIMIT 0')
    inserir(db,'notas_lidas',7,c)
    db.execute('CREATE UNIQUE INDEX temp.lidas_pk ON notas_lidas(seq,aux)')
    if not incremental:
        db.execute('DELETE FROM nota WHERE NOT EXISTS(SELECT 1 FROM notas_lidas n WHERE n.seq=nota.seq AND n.aux=nota.aux)')
    db.execute('INSERT OR REPLACE INTO nota SELECT * FROM notas_lidas EXCEPT SELECT * FROM nota')


def sincronizar(arquivo, filial):
    if filial not in (2,3):
        raise ValueError('Filial inválida')
    credencial = Path(os.environ['CREDENTIALS_DIRECTORY'])/'sql.json'
    with closing(conectar(credencial,'10041',timeout=120,porta_tunel=15007)) as origem, closing(origem.cursor()) as c, closing(sqlite3.connect(arquivo)) as db:
        db.executescript(DDL)
        db.execute('BEGIN IMMEDIATE')
        eventos.preparar_elos(c)
        observado_em = datetime.now(timezone.utc)
        c.execute("""SET NOCOUNT ON; SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 2000;
            SET TRANSACTION ISOLATION LEVEL SNAPSHOT; BEGIN TRANSACTION;
            SELECT DB_NAME(),SYSUTCDATETIME(),CHANGE_TRACKING_CURRENT_VERSION(),CONVERT(varchar(36),database_guid),
            CONVERT(varchar(36),recovery_fork_guid) FROM sys.database_recovery_status WHERE database_id=DB_ID()""")
        nome, instante, versao, guid, fork = c.fetchone()
        if nome!='RSYS2003_PELEGRINI' or None in (versao,guid,fork):
            raise ValueError('Identidade da origem inesperada')
        c.execute('SELECT '+','.join(f"CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('{t}'))" for t in CHAVES))
        versoes=c.fetchone()
        if None in versoes:
            raise ValueError('Tracking indisponível em uma dependência')
        estado=db.execute('SELECT versao,identidade,origem,filial FROM estado').fetchone()
        if estado and estado[3]!=filial:
            raise ValueError('Arquivo de outra filial')
        identidade=guid+'/'+fork
        desde = estado[0] if estado and estado[1]==identidade and max(versoes)<=estado[0]<=versao else None
        modificacoes = db.total_changes
        dimensoes = eventos.dimensoes_alteradas(c,db,desde)
        pedidos = eventos.afetados(c,db,filial,desde) if desde is not None and not dimensoes else None
        if pedidos is None or pedidos:
            remover(db,'evento','doc',pedidos)
            remover(db,'elo','doc',pedidos)
            inserir(db,'evento',10,eventos.ler(c,filial,pedidos))
            eventos.gravar_elos(c,db,filial,pedidos is not None)
        atualizar_guardas(c,db,filial,desde,dimensoes)
        atualizar_notas(c,db,filial,desde,dimensoes)
        c.execute('COMMIT')
        if modificacoes != db.total_changes or not db.execute('SELECT 1 FROM edicao').fetchone():
            db.execute('CREATE TABLE IF NOT EXISTS cobertura(ano TEXT PRIMARY KEY,primeiro TEXT,ultimo TEXT)')
            db.execute('DELETE FROM cobertura')
            anos=anos_disponiveis(db)
            db.executemany('INSERT INTO cobertura VALUES(?,?,?)',anos)
            db.execute('DROP TABLE IF EXISTS diario')
            primeiro, ultimo=(anos[0][1],anos[-1][2]) if anos else ('','')
            db.execute('CREATE TABLE diario AS '+PROJECAO,{'ini':primeiro,'fim':ultimo,'limite':ultimo+'z'})
            db.execute('CREATE INDEX diario_ordem ON diario(dia DESC,identidade)')
            db.execute('DELETE FROM edicao')
            db.execute('INSERT INTO edicao VALUES(?)',(instante.isoformat(),))
        db.execute('DELETE FROM estado')
        db.execute('INSERT INTO estado VALUES(?,?,?,?)',(versao,identidade,observado_em.isoformat(),filial))
        db.commit()
        return versao, None if pedidos is None else len(pedidos)


if __name__=='__main__':
    args=argparse.ArgumentParser()
    args.add_argument('diretorio',type=Path)
    args.add_argument('filial',type=int,choices=(2,3))
    args.add_argument('--uma-vez',action='store_true')
    config=args.parse_args()
    config.diretorio.mkdir(parents=True,exist_ok=True)
    while True:
        inicio=monotonic()
        try:
            resultado=sincronizar(config.diretorio/f'filial-{config.filial}.sqlite',config.filial)
            print(config.filial,resultado,round(monotonic()-inicio,2),flush=True)
        except Exception:
            logging.exception('Falha ao sincronizar filial %s',config.filial)
            if config.uma_vez:
                raise
        if config.uma_vez:
            break
        sleep(max(2,18-(monotonic()-inicio)))
