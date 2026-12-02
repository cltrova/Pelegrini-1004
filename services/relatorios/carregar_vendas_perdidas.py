"""Captura privada e retomável de Vendas Perdidas, sem atender ao portal."""
import argparse
from contextlib import closing
from datetime import date, datetime, time, timedelta, timezone
from hashlib import sha256
from os import umask
from pathlib import Path
import re
import sqlite3
from time import sleep

from pymssql import OperationalError

from historico import FILIAIS, linhas_json
from sincronizar_produtos import conectar
from produtos_rsys import DATABASES


ASSINATURAS = {
    '1004': '01ef6003ee4729407f5c453a195f2f5f21a59a4118c3e419016b223b4346ef2c',
    '10041': '6439fc3b576ff73b9eaa3d15b885397167618feae1950431b52e789041bb91f7',
}
FILTROS_PEDIDO = {
    'movimentos': 'Item.NumLancamento IN %s',
    'pedidos': 'P.CodPedido IN %s',
    'produtos': 'Item.CodProduto IN %s',
}
VERSAO_COM_CHAVES = 2
INDICE_CHAVES = """CREATE INDEX IF NOT EXISTS perdas_origem_chave
    ON perdas(json_extract(registro,'$.Empresa'),json_extract(registro,'$._chave_origem'))"""
ESQUEMA = '''
CREATE TABLE IF NOT EXISTS estado (
    id INTEGER PRIMARY KEY CHECK(id=1), empresa TEXT NOT NULL, identidade TEXT NOT NULL,
    inicio TEXT NOT NULL, fim TEXT NOT NULL, proximo TEXT NOT NULL,
    watermark INTEGER NOT NULL, origem TEXT NOT NULL, carregado INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS perdas (
    lote TEXT NOT NULL, ordem INTEGER NOT NULL, data TEXT NOT NULL, registro TEXT NOT NULL,
    PRIMARY KEY(lote,ordem)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS perdas_data ON perdas(data);
'''


def projecao(definicao, empresa, *, com_chaves=False, recorte='periodo'):
    texto = (definicao or '').replace('\r\n', '\n')
    if sha256(texto.encode()).hexdigest() != ASSINATURAS[empresa]:
        raise ValueError('A procedure de Vendas Perdidas mudou na origem')
    corpo = re.split(r'/\*\s*VendasPerdidas\s*\*/', texto, maxsplit=1)[1].split('/*', 1)[0]
    filial = FILIAIS[empresa]
    corpo, trocas = re.subn(r'and \(cast\(P.Empresa as integer\)\s+in \([12]\)\)', f'and P.Empresa = {filial}', corpo)
    if trocas != 1:
        raise ValueError('Não foi possível restringir a leitura à filial')
    pedidos, lancamentos = corpo.split('union all', 1)
    if com_chaves:
        coluna_final = 'as "Produto.Quantidade Estoque"'
        if pedidos.count(coluna_final) != 1 or lancamentos.count(coluna_final) != 1:
            raise ValueError('Não foi possível incluir as chaves da origem')
        vendedor = 'COALESCE(NULLIF(P.CodVendInterno,0),P.CodVendExterno,0)'
        pedidos = pedidos.replace(coluna_final, coluna_final +
            ', CONVERT(bigint,Item.NumLancamento) AS _chave_origem, EN.RazaoSocial AS _cliente_nome, VE.Nome AS _vendedor_nome')
        pedidos = pedidos.replace('where P.TipoPedido= 0', f'''
LEFT JOIN dbo.Entidades EN ON EN.Codigo=LTRIM(RTRIM(Item.CodEntidade))
LEFT JOIN dbo.Vendedores VE ON VE.Codigo={vendedor}
where P.TipoPedido= 0''')
        lancamentos = lancamentos.replace(coluna_final, coluna_final +
            ', CONVERT(bigint,P.NumSequencia) AS _chave_origem, EN.RazaoSocial AS _cliente_nome, VE.Nome AS _vendedor_nome')
        lancamentos = lancamentos.replace('where P.EmpresaEstoque', f'''
LEFT JOIN dbo.Entidades EN ON EN.Codigo=LTRIM(RTRIM(P.CodEntidade))
LEFT JOIN dbo.Vendedores VE ON VE.Codigo={vendedor}
where P.EmpresaEstoque''')
    if recorte == 'lancamentos' and empresa == '10041':
        corpo = lancamentos
    elif recorte in FILTROS_PEDIDO or (recorte == 'periodo' and empresa == '1004'):
        # A Transmissão desativa a parte de VendaPerdida na procedure de origem.
        if recorte in FILTROS_PEDIDO:
            marca = 'where P.TipoPedido= 0'
            if pedidos.count(marca) != 1:
                raise ValueError('Não foi possível aplicar o recorte do pedido')
            pedidos = pedidos.replace(marca, marca + ' AND ' + FILTROS_PEDIDO[recorte])
        corpo = pedidos + ' ORDER BY 1, 2 OPTION (RECOMPILE);'
    elif recorte == 'periodo':
        corpo = pedidos + 'union all' + lancamentos
    else:
        raise ValueError('Recorte de Vendas Perdidas inválido')
    filtros = texto.split('    @vend_interno_de', 1)[1].split('\nAS\n', 1)[0].rstrip()
    return ('DECLARE @data_ini date=%s, @data_fim date=%s, @vend_interno_de' + filtros + ';\n'
            + corpo.replace('OPTION (RECOMPILE);', 'OPTION (MAXDOP 1, RECOMPILE);'))


def ler_lote(cursor, sql, filial, inicio, fim, *, chaves=None):
    if chaves is not None and (not chaves or len(chaves) > 200 or any(type(c) is not int for c in chaves)):
        raise ValueError('Chaves de Vendas Perdidas fora do limite do lote')
    params = (inicio, fim) if chaves is None else (inicio, fim, tuple(chaves))
    cursor.execute(sql, params)
    colunas = [coluna[0] for coluna in cursor.description]
    piso, teto = (datetime.combine(dia, time.min) for dia in (inicio, fim))
    linhas = []
    while registros := cursor.fetchmany(128):
        for valores in registros:
            registro = dict(zip(colunas, valores, strict=True))
            data = registro['Pedido.Data']
            if (registro['Empresa'] not in ((filial, 0) if filial == 2 else (filial,))
                    or not isinstance(data, datetime) or not piso <= data <= teto):
                raise ValueError('Linha de Vendas Perdidas fora do recorte')
            if '_chave_origem' in registro and type(registro['_chave_origem']) is not int:
                raise ValueError('Registro de Vendas Perdidas sem chave')
            if data < teto:
                linhas.append((data.isoformat(), linhas_json(registro)))
    return linhas


def iniciar_origem(cursor, empresa):
    observado = datetime.now(timezone.utc)
    cursor.execute('''SET NOCOUNT ON; SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 1800;
        SET TRANSACTION ISOLATION LEVEL SNAPSHOT; BEGIN TRANSACTION;
        SELECT DB_NAME(),CHANGE_TRACKING_CURRENT_VERSION(),CONVERT(varchar(36),database_guid),
          CONVERT(varchar(36),recovery_fork_guid)
        FROM sys.database_recovery_status WHERE database_id=DB_ID()''')
    nome, versao, guid, fork = cursor.fetchone()
    if nome != DATABASES[empresa] or versao is None or not guid or not fork:
        raise ValueError('Banco de origem de Vendas Perdidas inválido')
    cursor.execute("SELECT OBJECT_DEFINITION(OBJECT_ID('dbo.pr_api_vendas_perdidas'))")
    return f'{guid}:{fork}:{ASSINATURAS[empresa]}', versao, observado, cursor.fetchone()[0]


def fonte(cursor, empresa, *, com_chaves=False):
    identidade, versao, observado, definicao = iniciar_origem(cursor, empresa)
    return identidade, versao, observado, projecao(definicao, empresa, com_chaves=com_chaves)


def carregar(arquivo, empresa, inicio, fim, abrir_banco, *, dias=180, pausa=8, com_chaves=False):
    if inicio >= fim or not 1 <= dias <= 366 or not 1 <= pausa <= 60:
        raise ValueError('Intervalo ou cadência inválidos')
    datas = inicio.isoformat(), fim.isoformat()
    arquivo.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(arquivo)) as db:
        db.executescript(ESQUEMA)
        formato, = db.execute('PRAGMA user_version').fetchone()
        esperado = VERSAO_COM_CHAVES if com_chaves else 0
        if formato != esperado:
            with db:
                db.execute('BEGIN IMMEDIATE')
                if db.execute('SELECT 1 FROM estado').fetchone() or formato != 0:
                    raise ValueError('O arquivo usa outro formato de captura')
                db.execute(f'PRAGMA user_version={VERSAO_COM_CHAVES}')
        if com_chaves:
            db.execute(INDICE_CHAVES)
        while True:
            anterior = db.execute('SELECT * FROM estado').fetchone()
            if anterior and (anterior[1] != empresa or anterior[3:5] != datas):
                raise ValueError('O arquivo já pertence a outra captura')
            if anterior and anterior[8]:
                return
            de = date.fromisoformat(anterior[5]) if anterior else inicio
            ate = min(fim, de + timedelta(days=dias))
            for tentativa in range(3):
                try:
                    with closing(abrir_banco()) as con, closing(con.cursor()) as cur:
                        identidade, versao, origem, sql = fonte(cur, empresa, com_chaves=com_chaves)
                        if anterior and (anterior[2] != identidade or anterior[6] > versao):
                            raise ValueError('A origem da captura mudou')
                        linhas = ler_lote(cur, sql, FILIAIS[empresa], de, ate)
                        cur.execute('ROLLBACK TRANSACTION')
                    break
                except OperationalError as erro:
                    codigo = erro.args[0] if erro.args else None
                    if codigo not in (20002, 20003, 20017, 20047) or tentativa == 2:
                        raise
                    sleep(pausa * (tentativa + 1))
            with db:
                db.execute('BEGIN IMMEDIATE')
                if db.execute('SELECT * FROM estado').fetchone() != anterior:
                    raise ValueError('Outro coletor avançou a captura')
                if anterior is None:
                    db.execute('INSERT INTO estado VALUES (1,?,?,?,?,?,?,?,0)',
                               (empresa, identidade, *datas, de.isoformat(), versao, origem.isoformat()))
                db.executemany('INSERT INTO perdas VALUES (?,?,?,?)',
                               ((de.isoformat(), ordem, *linha) for ordem, linha in enumerate(linhas)))
                db.execute('UPDATE estado SET proximo=?,carregado=?', (ate.isoformat(), int(ate == fim)))
            print(empresa, de, ate, len(linhas), flush=True)
            if ate == fim:
                return
            sleep(pausa)


if __name__ == '__main__':
    umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('empresa', choices=FILIAIS)
    parser.add_argument('arquivo', type=Path)
    parser.add_argument('inicio', type=date.fromisoformat)
    parser.add_argument('fim_exclusivo', type=date.fromisoformat)
    parser.add_argument('--sql', type=Path, required=True)
    parser.add_argument('--tunel', type=int, required=True)
    parser.add_argument('--dias', type=int, default=180)
    parser.add_argument('--pausa', type=float, default=8)
    parser.add_argument('--com-chaves', action='store_true')
    args = parser.parse_args()
    carregar(args.arquivo, args.empresa, args.inicio, args.fim_exclusivo,
             lambda: conectar(args.sql, args.empresa, timeout=10, porta_tunel=args.tunel),
             dias=args.dias, pausa=args.pausa, com_chaves=args.com_chaves)
