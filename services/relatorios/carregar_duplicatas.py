"""Copia títulos e baixas para a VPS e reconcilia a cópia com Change Tracking."""
import argparse
from contextlib import closing, contextmanager, nullcontext
from datetime import date
from decimal import Decimal
import json
from pathlib import Path
import sqlite3
from time import perf_counter, sleep

from pymssql import OperationalError

from carregar_estoque import iniciar_leitura
from duplicatas_rsys import (
    CAMPOS_MOVIMENTO, CAMPOS_TITULO, CHAVES, LOTE_NOTAS, LOTE_TITULOS_PADRAO, MAX_LINHAS_LOTE, alteracoes,
    documentos_alterados, documentos_vinculados, movimentos, referencias_fluxo, titulos,
)
from estoque_rsys import ESCOPOS
from pedidos_abertos_rsys import referencias, referencias_alteradas
from sessao_sql import SessaoLeitura
from titulos_preparados import atualizar as atualizar_totais_titulos


FONTES = (
    ('Duplicatas', CAMPOS_TITULO, titulos),
    ('MovDuplicata', CAMPOS_MOVIMENTO, movimentos),
)
PROJECAO = 'duplicatas-rsys-v1'
DEPENDENCIAS = (*CHAVES, 'NotasFiscais', 'Entidades')
DEPENDENCIAS_TITULOS = ('Duplicatas', 'NotasFiscais', 'Entidades')
POSICAO_DOCUMENTO = tuple(CAMPOS_TITULO.index(c) for c in ('Empresa', 'TipoControle', 'CodControle'))
POSICAO_CLIENTE = CAMPOS_TITULO.index('CodEntidade')
ERROS_TRANSITORIOS = (20002, 20003, 20017, 20047)


def preparar(destino):
    destino.executescript('''
        CREATE TABLE IF NOT EXISTS replica (
            id INTEGER PRIMARY KEY CHECK (id=1), empresa TEXT NOT NULL,
            identidade TEXT NOT NULL, watermark INTEGER NOT NULL,
            origem TEXT NOT NULL, reconciliada INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS carga (
            tabela TEXT PRIMARY KEY, ultima TEXT, concluida INTEGER NOT NULL DEFAULT 0
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS bancos (codigo INTEGER PRIMARY KEY, dias_liberacao INTEGER);
        CREATE TABLE IF NOT EXISTS feriados (data TEXT PRIMARY KEY) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS notas_duplicatas (
            empresa INTEGER NOT NULL, tipo INTEGER NOT NULL, controle INTEGER NOT NULL,
            pedido INTEGER, operacao INTEGER, PRIMARY KEY(empresa,tipo,controle)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS clientes_duplicatas (
            codigo TEXT PRIMARY KEY, nome TEXT
        ) WITHOUT ROWID;
    ''')
    for tabela, campos, _ in FONTES:
        chave = CHAVES[tabela]
        tipo_chave = {campo: ('TEXT' if campo == 'CodDuplicata' else 'INTEGER') for campo in chave}
        definicoes = ','.join(
            f'{campo} {tipo_chave[campo]} NOT NULL'
            if campo in chave else campo for campo in campos
        )
        destino.execute(f'CREATE TABLE IF NOT EXISTS {tabela} ({definicoes}, '
                        f'PRIMARY KEY ({",".join(chave)})) WITHOUT ROWID')
    destino.executescript('''
        CREATE INDEX IF NOT EXISTS duplicatas_por_documento
            ON Duplicatas(Empresa,TipoDuplicata,DataDocumento,CodDuplicata);
        CREATE INDEX IF NOT EXISTS duplicatas_por_nota
            ON Duplicatas(Empresa,TipoControle,CodControle,TipoDuplicata);
        CREATE INDEX IF NOT EXISTS duplicatas_por_cliente
            ON Duplicatas(Empresa,TipoDuplicata,trim(CodEntidade),DataVencimento,CodDuplicata);
        CREATE INDEX IF NOT EXISTS duplicatas_por_pedido
            ON Duplicatas(Empresa,CodPedido,TipoDuplicata) WHERE CodPedido>0;
        CREATE INDEX IF NOT EXISTS notas_duplicatas_por_pedido
            ON notas_duplicatas(empresa,pedido,tipo,controle) WHERE pedido>0;
    ''')


def _chaves_documentos(linhas):
    chaves = (tuple(linha[i] for i in POSICAO_DOCUMENTO) for linha in linhas)
    return {(int(f), int(t), int(c)) for f, t, c in chaves if t in (1, 2) and c is not None and c > 0}


def _chaves_clientes(linhas):
    return {codigo.strip() for linha in linhas if (codigo := linha[POSICAO_CLIENTE]) and codigo.strip()}


def _nomes_clientes(cursor, chaves):
    return {codigo.strip(): (razao or '').strip() or (fantasia or '').strip() or None
            for codigo, (razao, fantasia, _) in referencias(cursor, 'Entidades', chaves).items()}


def _gravar_clientes(destino, chaves, nomes):
    destino.executemany('''INSERT INTO clientes_duplicatas VALUES (?,?)
        ON CONFLICT(codigo) DO UPDATE SET nome=excluded.nome''',
                       ((codigo, nomes.get(codigo)) for codigo in chaves))


def _gravar_documentos(destino, chaves, documentos):
    destino.executemany('''INSERT INTO notas_duplicatas VALUES (?,?,?,?,?)
        ON CONFLICT(empresa,tipo,controle) DO UPDATE SET pedido=excluded.pedido, operacao=excluded.operacao''',
                       ((*chave, *documentos.get(chave, (None, None))) for chave in chaves))


def _estado(destino):
    linha = destino.execute('SELECT empresa,identidade,watermark,origem,reconciliada FROM replica').fetchone()
    return dict(zip(('empresa', 'identidade', 'watermark', 'origem', 'reconciliada'), linha)) if linha else None


def _valor(campo, valor):
    if isinstance(valor, date):
        return valor.isoformat()
    if isinstance(valor, Decimal):
        if campo.startswith('Valor'):
            centavos = valor * 100
            if centavos != centavos.to_integral_value():
                raise ValueError(f'Valor em duplicatas tem fração de centavo em {campo}')
            return int(centavos)
        return int(valor) if valor == valor.to_integral_value() else str(valor)
    return valor


def _gravar(destino, tabela, campos, linhas, *, atualizar=False):
    comando = f'INSERT INTO {tabela} VALUES ({",".join("?" for _ in campos)})'
    if atualizar:
        chave = CHAVES[tabela]
        atribuicoes = ','.join(f'{c}=excluded.{c}' for c in campos if c not in chave)
        comando += f' ON CONFLICT ({",".join(chave)}) DO UPDATE SET {atribuicoes}'
    destino.executemany(comando, (tuple(_valor(c, v) for c, v in zip(campos, linha, strict=True))
                                 for linha in linhas))


@contextmanager
def _leitura(conectar_fonte, empresa, estado, *, sessao=None, somente_titulos=False):
    fonte = nullcontext(sessao.abrir()) if sessao else closing(_abrir_fonte(conectar_fonte))
    with fonte as conexao, closing(conexao.cursor()) as cursor:
        dependencias = DEPENDENCIAS_TITULOS if somente_titulos else DEPENDENCIAS
        fonte = iniciar_leitura(cursor, empresa, estado, dependencias=dependencias, projecao=PROJECAO)
        yield cursor, fonte
        cursor.execute('ROLLBACK TRANSACTION')


def _completar_documentos(destino, empresa, conectar_fonte, estado, **escopo):
    """Acrescenta vínculos a lotes já copiados antes de a projeção existir."""
    if destino.execute('PRAGMA user_version').fetchone()[0] >= 1:
        return
    while chaves := destino.execute('''SELECT DISTINCT D.Empresa,D.TipoControle,D.CodControle
        FROM Duplicatas D LEFT JOIN notas_duplicatas N ON N.empresa=D.Empresa
            AND N.tipo=D.TipoControle AND N.controle=D.CodControle
        WHERE D.TipoControle IN (1,2) AND D.CodControle>0 AND N.empresa IS NULL LIMIT ?''', (LOTE_NOTAS,)).fetchall():
        with _leitura(conectar_fonte, empresa, estado, **escopo) as (cursor, _):
            documentos = documentos_vinculados(cursor, empresa, chaves)
        destino.execute('BEGIN IMMEDIATE')
        with destino:
            if _estado(destino) != estado:
                raise ValueError('A réplica avançou durante a conciliação dos vínculos')
            _gravar_documentos(destino, chaves, documentos)
    with destino:
        destino.execute('PRAGMA user_version=1')


def _completar_clientes(destino, empresa, conectar_fonte, estado, **escopo):
    if destino.execute('PRAGMA user_version').fetchone()[0] >= 2:
        return
    while linhas := destino.execute('''SELECT DISTINCT trim(D.CodEntidade)
        FROM Duplicatas D LEFT JOIN clientes_duplicatas C ON C.codigo=trim(D.CodEntidade)
        WHERE trim(D.CodEntidade)<>'' AND C.codigo IS NULL LIMIT ?''', (LOTE_NOTAS,)).fetchall():
        chaves = {codigo for codigo, in linhas}
        with _leitura(conectar_fonte, empresa, estado, **escopo) as (cursor, _):
            nomes = _nomes_clientes(cursor, chaves)
        destino.execute('BEGIN IMMEDIATE')
        with destino:
            if _estado(destino) != estado:
                raise ValueError('A réplica avançou durante a conciliação dos clientes')
            _gravar_clientes(destino, chaves, nomes)
    with destino:
        destino.execute('PRAGMA user_version=2')


def _fontes_da_replica(destino, somente_titulos):
    with destino:
        if somente_titulos:
            destino.execute('CREATE TABLE IF NOT EXISTS replica_somente_titulos (id INTEGER PRIMARY KEY CHECK (id=1))')
            destino.execute('INSERT OR IGNORE INTO replica_somente_titulos VALUES (1)')
            return FONTES[:1]
        if destino.execute("SELECT 1 FROM sqlite_schema WHERE name='replica_somente_titulos'").fetchone():
            raise ValueError('Use uma captura independente para reconstruir as baixas brutas')
    return FONTES


def preparar_paginacao(destino):
    destino.execute('''CREATE INDEX IF NOT EXISTS duplicatas_por_vencimento_preparado
        ON Duplicatas(Empresa,TipoDuplicata,IIF(DataVencimento>='1901-01-01',DataVencimento,NULL),CodDuplicata)''')
    destino.execute('''CREATE INDEX IF NOT EXISTS duplicatas_cobranca_por_vencimento
        ON Duplicatas(Empresa,DataVencimento) WHERE TipoDuplicata=2
            AND (DataPagamento IS NULL OR DataPagamento<'1901-01-01')''')


def carregar(destino, empresa, conectar_fonte, *, tamanho=None, pausa=8, max_lotes=None, somente_titulos=False):
    if ((tamanho is not None and not 1 <= tamanho <= min(MAX_LINHAS_LOTE.values()))
            or not 1 <= pausa <= 60 or (max_lotes is not None and max_lotes < 1)):
        raise ValueError('Cadência de duplicatas inválida')
    preparar(destino)
    estado = _estado(destino)
    if estado and estado['empresa'] != empresa:
        raise ValueError('A réplica é de outra empresa')
    fontes = _fontes_da_replica(destino, somente_titulos)
    escopo = {'somente_titulos': True} if somente_titulos else {}
    if not estado:
        with _leitura(conectar_fonte, empresa, None, **escopo) as (_, (identidade, versao, origem)):
            pass
        with destino:
            destino.execute('INSERT INTO replica VALUES (1,?,?,?,?,0)', (empresa, identidade, versao, origem.isoformat()))
            destino.executemany('INSERT INTO carga(tabela) VALUES (?)', ((tabela,) for tabela, _, _ in fontes))
        estado = _estado(destino)
    if estado['reconciliada']:
        return
    with closing(SessaoLeitura(conectar_fonte)) as sessao:
        lotes = 0
        for tabela, campos, ler in fontes:
            padrao = LOTE_TITULOS_PADRAO if tabela == 'Duplicatas' else MAX_LINHAS_LOTE[tabela]
            limite = padrao if tamanho is None else tamanho
            while True:
                marcador, concluida = destino.execute('SELECT ultima,concluida FROM carga WHERE tabela=?', (tabela,)).fetchone()
                if concluida:
                    break
                if lotes:
                    sleep(pausa)
                depois = tuple(json.loads(marcador)) if marcador else None
                try:
                    linhas, chaves, documentos, clientes, nomes = _ler_lote(
                        destino, empresa, conectar_fonte, estado, sessao, tabela, ler, depois, limite, **escopo)
                except OperationalError as erro:
                    if (tabela != 'Duplicatas' or limite <= padrao
                            or _codigo_sql(erro) not in ERROS_TRANSITORIOS):
                        raise
                    limite = padrao
                    print(empresa, 'Duplicatas: retomando com lote de', limite, flush=True)
                    if not lotes:
                        sleep(pausa)
                    continue
                destino.execute('BEGIN IMMEDIATE')
                with destino:
                    progresso = destino.execute('SELECT ultima,concluida FROM carga WHERE tabela=?', (tabela,)).fetchone()
                    if progresso != (marcador, 0) or _estado(destino) != estado:
                        raise ValueError('A réplica de duplicatas avançou enquanto o lote era lido')
                    _gravar(destino, tabela, campos, linhas)
                    _gravar_documentos(destino, chaves, documentos)
                    _gravar_clientes(destino, clientes, nomes)
                    if linhas:
                        chave = CHAVES[tabela]
                        ultima = [_valor(c, v) for c, v in zip(chave, linhas[-1][:len(chave)], strict=True)]
                        destino.execute('UPDATE carga SET ultima=? WHERE tabela=?', (json.dumps(ultima), tabela))
                    else:
                        destino.execute('UPDATE carga SET concluida=1 WHERE tabela=?', (tabela,))
                lotes += 1
                print(empresa, tabela, len(linhas), flush=True)
                if max_lotes is not None and lotes >= max_lotes:
                    return


def _ler_lote(destino, empresa, conectar_fonte, estado, sessao, tabela, ler, depois, tamanho, **escopo):
    for tentativa in range(2):
        inicio = perf_counter()
        try:
            with _leitura(conectar_fonte, empresa, estado, sessao=sessao, **escopo) as (cursor, _):
                linhas = ler(cursor, empresa, depois=depois, tamanho=tamanho)
                chaves = _chaves_documentos(linhas) if tabela == 'Duplicatas' else set()
                documentos = documentos_vinculados(cursor, empresa, chaves) if chaves else {}
                clientes = _chaves_clientes(linhas) if tabela == 'Duplicatas' else set()
                if clientes:
                    clientes.difference_update(codigo for codigo, in destino.execute('''SELECT codigo
                        FROM clientes_duplicatas WHERE codigo IN (SELECT value FROM json_each(?))''',
                        (json.dumps(sorted(clientes)),)))
                nomes = _nomes_clientes(cursor, clientes) if clientes else {}
            if perf_counter() - inicio >= 30:
                sessao.close()
            return linhas, chaves, documentos, clientes, nomes
        except OperationalError as erro:
            sessao.close()
            if (tentativa or _codigo_sql(erro) not in ERROS_TRANSITORIOS
                    or (tabela == 'Duplicatas' and tamanho > LOTE_TITULOS_PADRAO)):
                raise
            sleep(2)


def sincronizar(destino, empresa, conectar_fonte, *, somente_titulos=False):
    preparar(destino)
    estado = _estado(destino)
    if not estado or estado['empresa'] != empresa:
        raise ValueError('Carga de duplicatas incompleta')
    fontes = _fontes_da_replica(destino, somente_titulos)
    concluidas = {tabela for tabela, in destino.execute('SELECT tabela FROM carga WHERE concluida=1')}
    if any(tabela not in concluidas for tabela, _, _ in fontes):
        raise ValueError('Carga de duplicatas incompleta')
    preparar_paginacao(destino)
    escopo = {'somente_titulos': True} if somente_titulos else {}
    _completar_documentos(destino, empresa, conectar_fonte, estado, **escopo)
    _completar_clientes(destino, empresa, conectar_fonte, estado, **escopo)
    with _leitura(conectar_fonte, empresa, estado, **escopo) as (cursor, (_, versao, origem)):
        mudancas = alteracoes(cursor, empresa, estado['watermark'], versao, **escopo)
        alteradas = documentos_alterados(cursor, empresa, estado['watermark'], versao)
        chaves = _chaves_documentos(mudancas['Duplicatas'][1])
        chaves.update(chave for chave in alteradas if destino.execute(
            'SELECT 1 FROM notas_duplicatas WHERE empresa=? AND tipo=? AND controle=?', chave).fetchone())
        documentos = documentos_vinculados(cursor, empresa, chaves) if chaves else {}
        codigos_alterados = referencias_alteradas(cursor, 'Entidades', estado['watermark'], versao)
        clientes = _chaves_clientes(mudancas['Duplicatas'][1])
        clientes.update(codigo for c in codigos_alterados if (codigo := c.strip()) and destino.execute(
            'SELECT 1 FROM clientes_duplicatas WHERE codigo=?', (codigo,)).fetchone())
        nomes = _nomes_clientes(cursor, clientes) if clientes else {}
        bancos, feriados = referencias_fluxo(cursor)
    if origem.isoformat() < estado['origem']:
        raise ValueError('Relógio da captura de duplicatas retrocedeu')
    destino.execute('BEGIN IMMEDIATE')
    with destino:
        if _estado(destino) != estado:
            raise ValueError('Outra atualização de duplicatas já foi gravada')
        for tabela, campos, _ in fontes:
            excluir, atualizar = mudancas[tabela]
            chave = CHAVES[tabela]
            predicado = ' AND '.join(f'{c}=?' for c in chave)
            destino.executemany(f'DELETE FROM {tabela} WHERE {predicado}',
                               (tuple(_valor(c, v) for c, v in zip(chave, linha, strict=True)) for linha in excluir))
            _gravar(destino, tabela, campos, atualizar, atualizar=True)
        _gravar_documentos(destino, chaves, documentos)
        _gravar_clientes(destino, clientes, nomes)
        destino.execute('DELETE FROM bancos')
        destino.executemany('INSERT INTO bancos VALUES (?,?)',
                           ((int(c), int(dias) if dias is not None else None) for c, dias in bancos.items()))
        destino.execute('DELETE FROM feriados')
        destino.executemany('INSERT INTO feriados VALUES (?)', ((dia.isoformat(),) for dia in feriados))
        atualizar_totais_titulos(destino, ESCOPOS[empresa].filiais, mudou=any(mudancas['Duplicatas']))
        destino.execute('UPDATE replica SET watermark=?,origem=?,reconciliada=1 WHERE id=1',
                       (versao, origem.isoformat()))
    return {tabela: tuple(map(len, valores)) for tabela, valores in mudancas.items()}


def _codigo_sql(erro):
    codigo = erro.args[0] if erro.args else None
    return (codigo[0] if codigo else None) if isinstance(codigo, tuple) else codigo


def _abrir_fonte(abrir):
    try:
        return abrir()
    except OperationalError as erro:
        if _codigo_sql(erro) not in ERROS_TRANSITORIOS:
            raise
        sleep(2)
        return abrir()


def main():
    from os import umask
    from sincronizar_produtos import conectar

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('empresa', choices=ESCOPOS)
    parser.add_argument('arquivo', type=Path)
    parser.add_argument('--sql', required=True, type=Path)
    parser.add_argument('--tunel', required=True, type=int)
    modo_execucao = parser.add_mutually_exclusive_group()
    modo_execucao.add_argument('--carga', action='store_true')
    modo_execucao.add_argument('--se-pronta', action='store_true')
    parser.add_argument('--max-lotes', type=int)
    parser.add_argument('--lote-titulos', type=int)
    parser.add_argument('--somente-titulos', action='store_true', help='captura só as fontes que o Resumo Financeiro lê')
    args = parser.parse_args()
    if args.max_lotes is not None and not args.carga:
        parser.error('--max-lotes exige --carga')
    if args.lote_titulos is not None and not (args.carga and args.somente_titulos):
        parser.error('--lote-titulos exige --carga e --somente-titulos')
    umask(0o077)
    if args.se_pronta and not args.arquivo.is_file():
        return

    def conectar_fonte():
        return conectar(args.sql, args.empresa, timeout=12, porta_tunel=args.tunel)

    modo = 'rwc' if args.carga else 'rw'
    with closing(sqlite3.connect(args.arquivo.resolve().as_uri() + f'?mode={modo}', uri=True)) as destino:
        if args.se_pronta:
            if not destino.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='replica'").fetchone():
                return
            estado = _estado(destino)
            if not estado or not estado['reconciliada']:
                return
        if args.carga:
            carregar(destino, args.empresa, conectar_fonte, tamanho=args.lote_titulos,
                     max_lotes=args.max_lotes, somente_titulos=args.somente_titulos)
            if args.max_lotes is not None or _estado(destino)['reconciliada']:
                return
        escopo = {'somente_titulos': True} if args.somente_titulos else {}
        print(args.empresa, sincronizar(destino, args.empresa, conectar_fonte, **escopo), flush=True)


if __name__ == '__main__':
    main()
