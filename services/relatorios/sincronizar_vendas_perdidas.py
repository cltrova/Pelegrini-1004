"""Atualiza a réplica privada de Vendas Perdidas sem reler pedidos inalterados."""
import argparse
from contextlib import closing
from datetime import date, datetime
import json
from os import link
from pathlib import Path
import sqlite3
from tempfile import NamedTemporaryFile
from time import sleep
from uuid import uuid4

from pymssql import OperationalError

from carregar_vendas_perdidas import ESQUEMA, INDICE_CHAVES, VERSAO_COM_CHAVES, iniciar_origem, ler_lote, projecao
from historico import FILIAIS
from sincronizar_produtos import conectar


MAX_ALTERACOES = 5_000
INICIO, FIM = date(1753, 1, 1), date(9999, 12, 31)
FATOS = {
    'movimentos': ('MovEstoque', 'NumLancamento', ' AND T.Empresa=@filial', '$._chave_origem'),
    'pedidos': ('Pedidos', 'CodPedido', ' AND T.Empresa=@filial', '$."Pedido.Codigo Pedido"'),
    'produtos': ('Produtos', 'Codigo', '', '$."Item.Codigo Produto"'),
}
NOMES = {
    'Entidades': ('RazaoSocial', '_cliente_nome', '''trim(json_extract(registro,
        '$."Item.Codigo Entidade"')) COLLATE NOCASE'''),
    'Vendedores': ('Nome', '_vendedor_nome', '''COALESCE(NULLIF(CAST(json_extract(registro,
        '$."Pedido.Codigo Vend Interno"') AS INTEGER),0),CAST(json_extract(registro,
        '$."Pedido.Codigo Vend Externo"') AS INTEGER),0)'''),
}


def mudancas(cursor, filial, desde, ate):
    tabelas = [campo[0] for campo in FATOS.values()] + list(NOMES)
    cursor.execute('SELECT ' + ','.join(
        f"CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('dbo.{tabela}'))" for tabela in tabelas))
    if any(minimo is None or not 0 <= minimo <= desde <= ate for minimo in cursor.fetchone()):
        raise ValueError('Janela de Change Tracking de Vendas Perdidas vencida')
    consultas = ['DECLARE @desde bigint=%s,@ate bigint=%s,@filial int=%s;']
    for tabela, coluna, filtro, _ in FATOS.values():
        consultas.append(f'''SELECT TOP ({MAX_ALTERACOES + 1}) T.{coluna}
            FROM CHANGETABLE(CHANGES dbo.[{tabela}],@desde) T
            WHERE T.SYS_CHANGE_VERSION<=@ate{filtro} OPTION(MAXDOP 1);''')
    for tabela, (coluna, _, _) in NOMES.items():
        consultas.append(f'''SELECT TOP ({MAX_ALTERACOES + 1}) T.Codigo,L.{coluna}
            FROM CHANGETABLE(CHANGES dbo.[{tabela}],@desde) T
            LEFT JOIN dbo.[{tabela}] L ON L.Codigo=T.Codigo
            WHERE T.SYS_CHANGE_VERSION<=@ate OPTION(MAXDOP 1);''')
    cursor.execute('\n'.join(consultas), (desde, ate, filial))
    alteradas = {}
    for recorte in (*FATOS, *NOMES):
        if alteradas and not cursor.nextset():
            raise ValueError('Leitura de alterações incompleta')
        resultado = cursor.fetchall()
        if len(resultado) > MAX_ALTERACOES:
            raise ValueError('Volume de mudanças exige reconciliar Vendas Perdidas em lotes')
        alteradas[recorte] = resultado
    return alteradas


def reler_pedidos(cur, empresa, definicao, alteradas):
    registros = {}
    for recorte in FATOS:
        valores = sorted({int(id) for id, in alteradas[recorte]})
        if not valores:
            continue
        sql = projecao(definicao, empresa, com_chaves=True, recorte=recorte)
        for pos in range(0, len(valores), 200):
            for linha in ler_lote(cur, sql, FILIAIS[empresa], INICIO, FIM, chaves=valores[pos:pos + 200]):
                chave = json.loads(linha[1])['_chave_origem']
                anterior = registros.setdefault(chave, linha)
                if anterior != linha:
                    raise ValueError('Uma chave de movimento retornou dados diferentes')
    return registros.values()


def aplicar(db, estado, versao, origem, alteradas, pedidos, lancamentos):
    if not estado or not estado[8] or versao < estado[6] or origem < datetime.fromisoformat(estado[7]):
        raise ValueError('Estado inválido para reconciliar Vendas Perdidas')
    filial = FILIAIS[estado[1]]
    with db:
        db.execute('BEGIN IMMEDIATE')
        if db.execute('SELECT * FROM estado').fetchone() != estado:
            raise ValueError('Outro coletor avançou a réplica')
        for recorte, (_, _, _, caminho) in FATOS.items():
            db.executemany(f'''DELETE FROM perdas WHERE json_extract(registro,'$.Empresa')=?
                AND CAST(json_extract(registro,'{caminho}') AS INTEGER)=?''',
                           ((filial, int(chave)) for chave, in alteradas[recorte]))
        if lancamentos is not None:
            db.execute("DELETE FROM perdas WHERE json_extract(registro,'$.Empresa')=0")
        lote = 'delta-' + uuid4().hex
        db.executemany('INSERT INTO perdas VALUES (?,?,?,?)',
                       ((lote, ordem, *linha) for ordem, linha in enumerate([*pedidos, *(lancamentos or [])])))
        for tabela, (_, campo, filtro) in NOMES.items():
            db.executemany(f"UPDATE perdas SET registro=json_set(registro,'$.{campo}',?) WHERE {filtro}=?",
                           ((nome, codigo.strip() if isinstance(codigo, str) else int(codigo))
                            for codigo, nome in alteradas[tabela]))
        db.execute('''CREATE TABLE IF NOT EXISTS conciliacao(
            id INTEGER PRIMARY KEY CHECK(id=1), watermark INTEGER NOT NULL)''')
        db.execute('INSERT OR REPLACE INTO conciliacao VALUES (1,?)', (versao,))
        db.execute('UPDATE estado SET watermark=?,origem=? WHERE id=1', (versao, origem.isoformat()))


def ler_atualizacao(empresa, estado, abrir_banco, *, pedidos_iniciais=()):
    with closing(abrir_banco()) as fonte, closing(fonte.cursor()) as cur:
        identidade, versao, origem, definicao = iniciar_origem(cur, empresa)
        if identidade != estado[2]:
            raise ValueError('A origem da réplica mudou')
        # Valida a definição mesmo em ciclos sem alteração.
        projecao(definicao, empresa, com_chaves=True)
        filial = FILIAIS[empresa]
        alteradas = mudancas(cur, filial, estado[6], versao)
        alteradas['pedidos'].extend((codigo,) for codigo in pedidos_iniciais)
        pedidos = reler_pedidos(cur, empresa, definicao, alteradas)
        lancamentos = None
        if empresa == '10041':
            sql = projecao(definicao, empresa, com_chaves=True, recorte='lancamentos')
            lancamentos = ler_lote(cur, sql, filial, INICIO, FIM)
        cur.execute('ROLLBACK TRANSACTION')
    return versao, origem, alteradas, pedidos, lancamentos


def _estado_completo(db, empresa, formato):
    estado = db.execute('SELECT * FROM estado').fetchone()
    if (not estado or not estado[8] or estado[1] != empresa or estado[5] != estado[4]
            or db.execute('PRAGMA user_version').fetchone() != (formato,)):
        raise ValueError('Captura de Vendas Perdidas incompleta ou incompatível')
    return estado


def sincronizar(arquivo, empresa, abrir_banco):
    with closing(sqlite3.connect(arquivo.resolve().as_uri() + '?mode=rw', uri=True, timeout=3)) as db:
        estado = _estado_completo(db, empresa, VERSAO_COM_CHAVES)
        dados = ler_atualizacao(empresa, estado, abrir_banco)
        aplicar(db, estado, *dados)
        versao, origem, _, pedidos, lancamentos = dados
        return empresa, versao, len(pedidos), len(lancamentos or []), origem.isoformat()


def converter_captura(captura, arquivo, empresa, abrir_banco):
    """Reusa os pedidos encontrados na carga inicial e as mudanças desde seu início."""
    if arquivo.exists():
        raise FileExistsError('A réplica com chaves já existe')
    with closing(sqlite3.connect(captura.resolve().as_uri() + '?mode=ro', uri=True, timeout=3)) as origem:
        origem.execute('BEGIN')
        estado = _estado_completo(origem, empresa, 0)
        anteriores = [codigo for codigo, in origem.execute('''SELECT DISTINCT
            CAST(json_extract(registro,'$."Pedido.Codigo Pedido"') AS INTEGER)
            FROM perdas WHERE json_extract(registro,'$.Empresa')=?''', (FILIAIS[empresa],))]
    dados = ler_atualizacao(empresa, estado, abrir_banco, pedidos_iniciais=anteriores)
    arquivo.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with NamedTemporaryFile(prefix='.perdas-', dir=arquivo.parent) as temporario:
        with closing(sqlite3.connect(temporario.name)) as db:
            db.executescript(ESQUEMA)
            db.execute(INDICE_CHAVES)
            db.execute(f'PRAGMA user_version={VERSAO_COM_CHAVES}')
            db.execute('INSERT INTO estado VALUES (?,?,?,?,?,?,?,?,?)', estado)
            db.commit()
            aplicar(db, estado, *dados)
            total, = db.execute('SELECT COUNT(*) FROM perdas').fetchone()
        link(temporario.name, arquivo)
    return empresa, total, dados[0], dados[1].isoformat()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('empresa', choices=FILIAIS)
    parser.add_argument('arquivo', type=Path)
    parser.add_argument('--sql', required=True, type=Path)
    parser.add_argument('--tunel', required=True, type=int)
    parser.add_argument('--converter', type=Path, help='Captura completa sem chaves, a ser reaproveitada')
    args = parser.parse_args()

    def abrir_banco():
        return conectar(args.sql, args.empresa, timeout=8, porta_tunel=args.tunel)

    for tentativa in range(2):
        try:
            resultado = (converter_captura(args.converter, args.arquivo, args.empresa, abrir_banco)
                         if args.converter else sincronizar(args.arquivo, args.empresa, abrir_banco))
            print(resultado, flush=True)
            break
        except OperationalError as erro:
            codigo = erro.args[0] if erro.args else None
            if codigo not in (20002, 20003, 20017, 20047) or tentativa == 1:
                raise
            print(f'{args.empresa}: falha de transporte SQL {codigo}, retomando a atualização', flush=True)
            sleep(2)
