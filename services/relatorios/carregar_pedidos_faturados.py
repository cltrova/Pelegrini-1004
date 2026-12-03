"""Mantém uma cópia retomável dos pedidos faturados e das devoluções na VPS."""
import argparse
from contextlib import closing, contextmanager, nullcontext
from dataclasses import astuple
from datetime import date, datetime, timedelta
from decimal import Decimal
import json
from pathlib import Path
import sqlite3
from time import sleep
from uuid import uuid4

from pymssql import OperationalError

from carregar_estoque import iniciar_leitura
from estoque_rsys import ESCOPOS
from pedidos_faturados import Somatorio, agrupar_documento
from pedidos_faturados_rsys import (CHAVES, MAX_DIAS_LOTE, MAX_LINHAS, documentos_atuais, ler_metas, ler_paginas, meses_das_metas,
                                    mudancas, proximo_dia, reler_documentos, tem_notas)
from produtos_rsys import MAX_DOCUMENTS, RecargaNecessaria
from sessao_sql import SessaoLeitura
from vendedores_pelegrini import vendedor_chevrolet


PROJECAO = 'pedidos-faturados-v1'
DEPENDENCIAS = tuple(CHAVES)
JANELA_DIAS = 14
ESCALA_FATOS = 1_000_000
VERSAO_FATOS_DASHBOARD = 3
INSERIR_DASHBOARD = 'INSERT INTO fatos_dashboard VALUES (?,?,?,?,?,?,?,?,?,?,?,?)'
ERROS_TRANSITORIOS = (20002, 20003, 20017, 20047)


def falha_transitoria(erro):
    codigo = erro.args[0] if erro.args else None
    if isinstance(codigo, tuple):
        codigo = codigo[0] if codigo else None
    return codigo in ERROS_TRANSITORIOS


def preparar(db):
    db.executescript('''CREATE TABLE IF NOT EXISTS estado (
        id INTEGER PRIMARY KEY CHECK (id=1), empresa TEXT NOT NULL, filial INTEGER NOT NULL,
        identidade TEXT NOT NULL, watermark INTEGER NOT NULL, origem TEXT NOT NULL,
        proximo TEXT, ultimo TEXT, reconciliada INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS linhas (
        data TEXT NOT NULL, tipo INTEGER NOT NULL, documento INTEGER NOT NULL, movimento INTEGER NOT NULL,
        brutos TEXT NOT NULL, PRIMARY KEY(data,tipo,documento,movimento)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS faturados_por_nota ON linhas(tipo,documento);
    CREATE INDEX IF NOT EXISTS faturados_por_movimento ON linhas(movimento);
    CREATE TABLE IF NOT EXISTS fatos (
        tipo INTEGER NOT NULL, documento INTEGER NOT NULL, data TEXT NOT NULL,
        grupo TEXT NOT NULL, totais TEXT NOT NULL, PRIMARY KEY(tipo,documento,grupo)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS faturados_fatos_por_data ON fatos(data,tipo,documento);
    CREATE TABLE IF NOT EXISTS metas (mes TEXT PRIMARY KEY, brutos TEXT NOT NULL) WITHOUT ROWID;''')
    if db.execute('PRAGMA user_version').fetchone()[0] < VERSAO_FATOS_DASHBOARD:
        db.execute('BEGIN IMMEDIATE')
        with db:
            versao = db.execute('PRAGMA user_version').fetchone()[0]
            if versao >= VERSAO_FATOS_DASHBOARD:
                return
            db.execute('''CREATE TABLE IF NOT EXISTS fatos_dashboard (
                tipo INTEGER NOT NULL, documento INTEGER NOT NULL, data TEXT NOT NULL, grupo TEXT NOT NULL,
                mes TEXT NOT NULL, pedido, cliente, codigo TEXT NOT NULL, codigo_cch TEXT, nome TEXT,
                valor INTEGER, venda INTEGER, PRIMARY KEY(tipo,documento,grupo)
            ) WITHOUT ROWID''')
            db.execute('CREATE INDEX IF NOT EXISTS faturados_dashboard_por_data ON fatos_dashboard(data)')
            db.execute('DELETE FROM fatos_dashboard')
            if versao < 2:
                notas = db.execute('SELECT DISTINCT tipo,documento FROM linhas ORDER BY tipo,documento')
                _atualizar_fatos(db, notas)
            else:
                fatos = db.execute('SELECT tipo,documento,data,grupo,totais FROM fatos')
                db.executemany(INSERIR_DASHBOARD, (_projetar_dashboard(*fato) for fato in fatos))
            db.execute(f'PRAGMA user_version={VERSAO_FATOS_DASHBOARD}')
    db.execute('''CREATE INDEX IF NOT EXISTS faturados_dashboard_cliente_data
        ON fatos_dashboard(cliente,data) WHERE tipo=2''')


def estado_atual(db):
    consulta = db.execute('SELECT * FROM estado WHERE id=1')
    linha = consulta.fetchone()
    return dict(zip((col[0] for col in consulta.description), linha)) if linha else None


def revisao_conteudo(db):
    if db.execute("SELECT 1 FROM sqlite_schema WHERE name='versao_fatos' AND type='table'").fetchone():
        linha = db.execute('SELECT revisao FROM versao_fatos WHERE id=1').fetchone()
        return linha[0] if linha else None
    return None


def _codificar(dados):
    def converter(valor):
        if isinstance(valor, Decimal):
            return int(valor) if valor.as_tuple().exponent == 0 else str(valor)
        if isinstance(valor, date):
            return valor.isoformat()
        raise TypeError(f'Tipo de origem não previsto: {type(valor).__name__}')

    return json.dumps(dados, ensure_ascii=False, separators=(',', ':'), default=converter)


def _decodificar_linha(dados):
    linha = json.loads(dados)
    linha[4] = datetime.fromisoformat(linha[4])
    for i in range(14, len(linha)):
        if linha[i] is not None:
            linha[i] = Decimal(linha[i])
    return linha


def ler_linhas(db, inicio, fim):
    for (dados,) in db.execute('SELECT brutos FROM linhas WHERE data>=? AND data<? ORDER BY data,tipo,documento,movimento',
                               (inicio.isoformat(), fim.isoformat())):
        yield _decodificar_linha(dados)


def ler_fatos(db, inicio, fim):
    for grupo, totais in db.execute('SELECT grupo,totais FROM fatos WHERE data>=? AND data<? ORDER BY data,tipo,documento',
                                   (inicio.isoformat(), fim.isoformat())):
        chave = json.loads(grupo)
        if chave[-1] is not None:
            chave[-1] = datetime.fromisoformat(chave[-1])
        primeiro, ultimo, documento, *valores = json.loads(totais)
        yield tuple(chave), Somatorio(datetime.fromisoformat(primeiro), datetime.fromisoformat(ultimo), documento,
                                       *(Decimal(v)/ESCALA_FATOS if v is not None else None for v in valores))


def _totais_inteiros(parcial):
    primeiro, ultimo, documento, *valores = astuple(parcial)
    escalados = [v*ESCALA_FATOS if v is not None else None for v in valores]
    if any(v is not None and v != v.to_integral_value() for v in escalados):
        raise ValueError('Precisão inesperada no valor da nota faturada')
    return (primeiro, ultimo, documento, *(int(v) if v is not None else None for v in escalados))


def _projetar_dashboard(tipo, documento, data, grupo, totais):
    campos, valores = json.loads(grupo), json.loads(totais)
    codigo = str(campos[8]) if campos[8] is not None else ''
    nome = campos[9]
    return (tipo, documento, data, grupo, valores[1][:7], campos[2], campos[3], codigo,
            vendedor_chevrolet(codigo, nome), nome, valores[7], valores[6])


def _atualizar_fatos(db, notas):
    for tipo, documento in notas:
        db.execute('DELETE FROM fatos WHERE tipo=? AND documento=?', (tipo, documento))
        db.execute('DELETE FROM fatos_dashboard WHERE tipo=? AND documento=?', (tipo, documento))
        dados = db.execute('SELECT brutos FROM linhas WHERE tipo=? AND documento=?', (tipo, documento))
        grupos = agrupar_documento(_decodificar_linha(linha[0]) for linha in dados)
        fatos = [(tipo, documento, parcial.inicio.isoformat(), _codificar(chave), _codificar(_totais_inteiros(parcial)))
                 for chave, parcial in grupos.items()]
        db.executemany('INSERT INTO fatos VALUES (?,?,?,?,?)', fatos)
        db.executemany(INSERIR_DASHBOARD, (_projetar_dashboard(*fato) for fato in fatos))


def ler_metas_locais(db, primeiro_mes, ultimo_mes):
    metas = {}
    for mes, dados in db.execute('SELECT mes,brutos FROM metas WHERE mes BETWEEN ? AND ?', (primeiro_mes, ultimo_mes)):
        metas[tuple(map(int, mes.split('-')))] = [(f, c, v, Decimal(m) if m is not None else None)
                                                  for f, c, v, m in json.loads(dados)]
    return metas


def _gravar_pagina(db, pagina):
    db.executemany('INSERT INTO linhas VALUES (?,?,?,?,?)', ((linha[4].isoformat(), int(linha[2]), int(linha[3]),
                    int(linha[-1]), _codificar(linha[:-1])) for linha in pagina))


def _gravar_metas(db, cursor, mes):
    ano, numero = map(int, mes.split('-'))
    metas = [(int(f), int(c), int(v) if v is not None else None, m) for f, c, v, m in ler_metas(cursor, ano, numero)]
    db.execute('INSERT OR REPLACE INTO metas VALUES (?,?)', (mes, _codificar(metas)))


@contextmanager
def _leitura(conectar_fonte, empresa, estado, sessao=None):
    try:
        conexao = nullcontext(sessao.abrir()) if sessao else closing(conectar_fonte())
        with conexao as con, closing(con.cursor()) as cur:
            fonte = iniciar_leitura(cur, empresa, estado, dependencias=DEPENDENCIAS, projecao=PROJECAO)
            yield cur, fonte
            cur.execute('ROLLBACK TRANSACTION')
    except BaseException:
        if sessao:
            sessao.close()
        raise


def _ajustar_janela(dias, linhas):
    alvo = MAX_LINHAS * 4 // 5
    projetado = dias * alvo // linhas if linhas else 2 * dias
    return max(1, min(MAX_DIAS_LOTE, 2 * dias, projetado))


def _fim_lote(inicio, limite, janela):
    lotes, sobra = divmod((limite - inicio).days, janela)
    if janela >= 8 and lotes >= 2 and 0 < sobra <= 3:
        janela += (sobra + lotes - 1) // lotes
    return min(limite, inicio + timedelta(days=janela))


def carregar(db, empresa, filial, conectar_fonte, *, pausa=8, max_lotes=None):
    if (empresa not in ESCOPOS or type(filial) is not int or filial not in ESCOPOS[empresa].filiais or
            not 1 <= pausa <= 60 or (max_lotes is not None and not 1 <= max_lotes <= 10_000)):
        raise ValueError('Escopo ou cadência de faturados inválidos')
    preparar(db)
    estado = estado_atual(db)
    if estado is None:
        with _leitura(conectar_fonte, empresa, None) as (cur, (identidade, versao, origem)):
            inicial = proximo_dia(cur, empresa, filial) if tem_notas(cur, empresa, filial) else None
            ultimo = proximo_dia(cur, empresa, filial, descendente=True) if inicial is not None else None
        with db:
            db.execute('INSERT INTO estado VALUES (1,?,?,?,?,?,?,?,0)',
                       (empresa, filial, identidade, versao, origem.isoformat(),
                        inicial.isoformat() if inicial else None, ultimo.isoformat() if ultimo else None))
        estado = estado_atual(db)
    if (estado['empresa'], estado['filial']) != (empresa, filial):
        raise ValueError('O arquivo pertence a outra filial')
    if estado['proximo'] is None:
        return
    with closing(SessaoLeitura(conectar_fonte)) as sessao:
        _carregar_lotes(db, empresa, filial, conectar_fonte, estado, sessao, pausa, max_lotes)


def _carregar_lotes(db, empresa, filial, conectar_fonte, estado, sessao, pausa, max_lotes):
    concluidos = 0
    janela = JANELA_DIAS
    repetido = False
    while estado['proximo'] is not None:
        marco = date.fromisoformat(estado['proximo'])
        ultimo = date.fromisoformat(estado['ultimo'])
        try:
            proximo, gravadas, dias = _gravar_lote(db, empresa, filial, conectar_fonte, estado, sessao,
                                                    marco, ultimo, janela)
        except OperationalError as erro:
            if repetido or not falha_transitoria(erro):
                raise
            repetido = True
            print(empresa, filial, marco, 'reabrindo a conexão de faturados', flush=True)
            sleep(pausa)
            continue
        repetido = False
        if dias == janela or gravadas >= MAX_LINHAS:
            janela = _ajustar_janela(dias, gravadas)
        concluidos += 1
        print(empresa, filial, marco, proximo or 'captura inicial concluída', gravadas, flush=True)
        if concluidos == max_lotes or proximo is None:
            return
        sleep(pausa)
        estado = estado_atual(db)


def _gravar_lote(db, empresa, filial, conectar_fonte, estado, sessao, marco, ultimo, janela):
    gravadas, dias, proximo = 0, 0, None
    notas = set()
    db.execute('BEGIN IMMEDIATE')
    with db:
        if estado_atual(db) != estado:
            raise ValueError('O marcador de faturados avançou durante a captura')
        with _leitura(conectar_fonte, empresa, estado, sessao) as (cur, _):
            inicio = proximo_dia(cur, empresa, filial, marco)
            if inicio is not None and inicio <= ultimo:
                mes_seguinte = date(inicio.year+(inicio.month == 12), inicio.month % 12+1, 1)
                fim = _fim_lote(inicio, min(ultimo + timedelta(days=1), mes_seguinte), janela)
                mes = inicio.isoformat()[:7]
                if not db.execute('SELECT 1 FROM metas WHERE mes=?', (mes,)).fetchone():
                    _gravar_metas(db, cur, mes)
                for pagina in ler_paginas(cur, empresa, filial, inicio, fim):
                    _gravar_pagina(db, pagina)
                    notas.update((int(linha[2]), int(linha[3])) for linha in pagina)
                    gravadas += len(pagina)
                if fim <= ultimo:
                    proximo = fim.isoformat()
                dias = (fim - inicio).days
        _atualizar_fatos(db, notas)
        db.execute('UPDATE estado SET proximo=? WHERE id=1', (proximo,))
    return proximo, gravadas, dias


def sincronizar(db, empresa, filial, conectar_fonte):
    db.execute('BEGIN IMMEDIATE')
    with db:
        estado = estado_atual(db)
        if (not estado or estado['proximo'] is not None or (estado['empresa'], estado['filial']) != (empresa, filial)):
            raise ValueError('A captura inicial de faturados não terminou na filial')
        with _leitura(conectar_fonte, empresa, estado) as (cursor, (_, versao, origem)):
            if origem.isoformat() < estado['origem']:
                raise ValueError('O relógio da atualização voltou no tempo')
            alteracoes = mudancas(cursor, filial, estado['watermark'], versao)
            movimentos = {int(n) for tabela in ('MovEstoque','MovEstoqueImposto') for _,n in alteracoes[tabela]}
            notas = documentos_atuais(cursor, filial, alteracoes, movimentos)
            if movimentos:
                notas.update(db.execute('''SELECT DISTINCT tipo,documento FROM linhas
                    WHERE movimento IN (SELECT value FROM json_each(?))''', (_codificar(list(movimentos)),)))
            if len(notas) > MAX_DOCUMENTS:
                raise RecargaNecessaria('Mais notas alteradas que o limite de reconciliação de faturados')
            codigos_meta = {int(linha[0]) for tabela in ('MetaVendedor','MetaVendedorItem') for linha in alteracoes[tabela]}
            meses = set(meses_das_metas(cursor, codigos_meta))
            if codigos_meta:
                meses.update(mes for mes, in db.execute('''SELECT DISTINCT M.mes FROM metas M, json_each(M.brutos) I
                    WHERE json_extract(I.value,'$[1]') IN (SELECT value FROM json_each(?))''',
                    (_codificar(list(codigos_meta)),)))
            db.executemany('DELETE FROM linhas WHERE tipo=? AND documento=?', notas)
            meses_novos = set()
            linhas = 0
            for pagina in reler_documentos(cursor, filial, notas):
                _gravar_pagina(db, pagina)
                meses_novos.update(r[4].strftime('%Y-%m') for r in pagina)
                linhas += len(pagina)
            meses.update(mes for mes in meses_novos if not db.execute('SELECT 1 FROM metas WHERE mes=?', (mes,)).fetchone())
            for mes in sorted(meses):
                _gravar_metas(db, cursor, mes)
        _atualizar_fatos(db, notas)
        db.execute('''CREATE TABLE IF NOT EXISTS versao_fatos (
            id INTEGER PRIMARY KEY CHECK (id=1), revisao TEXT NOT NULL
        )''')
        revisao = uuid4().hex
        if notas or meses:
            db.execute('INSERT OR REPLACE INTO versao_fatos VALUES (1, ?)', (revisao,))
        else:
            db.execute('INSERT OR IGNORE INTO versao_fatos VALUES (1, ?)', (revisao,))
        db.execute('UPDATE estado SET watermark=?,origem=?,reconciliada=1 WHERE id=1', (versao, origem.isoformat()))
    return len(notas), linhas, len(meses), origem.isoformat()


def sincronizar_com_reabertura(db, empresa, filial, conectar_fonte):
    try:
        return sincronizar(db, empresa, filial, conectar_fonte)
    except OperationalError as erro:
        if not falha_transitoria(erro):
            raise
    print(empresa, filial, 'reabrindo a conexão da atualização de faturados', flush=True)
    sleep(1)
    return sincronizar(db, empresa, filial, conectar_fonte)


if __name__ == '__main__':
    from os import umask
    from sincronizar_produtos import conectar

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('empresa', choices=ESCOPOS)
    parser.add_argument('filial', type=int)
    parser.add_argument('arquivo', type=Path)
    parser.add_argument('--sql', type=Path, required=True)
    parser.add_argument('--tunel', type=int, required=True)
    parser.add_argument('--pausa', type=float, default=8)
    parser.add_argument('--se-pronta', action='store_true')
    args = parser.parse_args()
    umask(0o077)
    if args.se_pronta and not args.arquivo.is_file():
        raise SystemExit(0)
    with closing(sqlite3.connect(args.arquivo)) as destino:
        def abrir_origem():
            return conectar(args.sql, args.empresa, timeout=12, porta_tunel=args.tunel)

        if args.se_pronta:
            if not destino.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='estado'").fetchone():
                raise SystemExit(0)
            estado = estado_atual(destino)
            if estado is None or not estado['reconciliada']:
                raise SystemExit(0)
        if destino.execute('PRAGMA journal_mode=WAL').fetchone() != ('wal',):
            raise RuntimeError('Não foi possível ativar WAL para a réplica de faturados')
        if not args.se_pronta:
            carregar(destino, args.empresa, args.filial, abrir_origem, pausa=args.pausa)
        elif destino.execute('PRAGMA user_version').fetchone()[0] < VERSAO_FATOS_DASHBOARD:
            preparar(destino)
        if (args.empresa, args.filial) == ('10041', 2):
            with destino:
                destino.execute('''CREATE INDEX IF NOT EXISTS faturados_dashboard_primeira_compra_cch
                    ON fatos_dashboard(cliente,data) WHERE tipo=2 AND codigo_cch IS NOT NULL
                    AND coalesce(nullif(trim(nome),''),codigo)<>'' AND nullif(trim(pedido),'') NOT IN ('0')
                    AND (ABS(valor)>0 OR ABS(venda)>0)''')
        print(args.empresa, args.filial,
              sincronizar_com_reabertura(destino, args.empresa, args.filial, abrir_origem), flush=True)
