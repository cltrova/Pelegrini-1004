"""Movimentos de entrada por dia, mantidos junto aos registros retroativos."""

from contextlib import closing
from datetime import datetime
import json
import sqlite3

from estoque_retroativo_saldos import _milesimos
from estoque_rsys import ESCOPOS
from historico import RelatorioVencido, VALIDADE


def _entrada(prefixo=''):
    return (f'{prefixo}tipo=1 AND {prefixo}afeta_estoque=1 AND {prefixo}controle<>0 '
            f'AND {prefixo}empresa_estoque IS NOT NULL AND {prefixo}produto_custo IS NOT NULL '
            f'AND {prefixo}operacao IS NOT NULL AND {prefixo}quantidade IS NOT NULL')


def preparar_compras(db):
    """Mantém quantidades em milésimos e conserva a operação para classificar na leitura."""
    existe = "SELECT 1 FROM sqlite_schema WHERE name='giro_compras_diarias'"
    if db.execute(existe).fetchone():
        return
    with db:
        db.execute('BEGIN IMMEDIATE')
        if db.execute(existe).fetchone():
            return
        if db.execute('SELECT proximo=fim FROM captura WHERE id=1').fetchone() != (1,):
            raise ValueError('A captura precisa terminar antes de preparar as entradas do Giro')
        db.execute('''CREATE TABLE giro_compras_diarias (
            dia TEXT, empresa INTEGER, filial INTEGER, produto INTEGER, operacao INTEGER,
            quantidade INTEGER NOT NULL, PRIMARY KEY(dia,empresa,filial,produto,operacao)
        ) WITHOUT ROWID''')
        db.execute(f'''INSERT INTO giro_compras_diarias
            SELECT substr(data,1,10),empresa,empresa_estoque,produto_custo,operacao,SUM({_milesimos()})
            FROM movimentos WHERE {_entrada()} GROUP BY 1,2,3,4,5''')
        for evento, linha, sinal in (('INSERT', 'NEW', '+'), ('DELETE', 'OLD', '-')):
            db.execute(f'''CREATE TRIGGER giro_compra_{evento.lower()} AFTER {evento} ON movimentos
                WHEN {_entrada(linha + '.')} BEGIN
                INSERT INTO giro_compras_diarias VALUES (substr({linha}.data,1,10),{linha}.empresa,
                    {linha}.empresa_estoque,{linha}.produto_custo,{linha}.operacao,{sinal}{_milesimos(linha + '.')})
                ON CONFLICT(dia,empresa,filial,produto,operacao) DO UPDATE SET
                    quantidade=quantidade+excluded.quantidade;
            END''')


def estado_compras(db, empresa, instante):
    estado = db.execute('''SELECT M.origem,D.registros,M.watermark FROM captura M
        JOIN captura_catalogo C ON C.id=M.id AND C.empresa=M.empresa
            AND C.origem=M.origem AND C.watermark=M.watermark AND C.concluido=1
        JOIN conciliacao K ON K.id=M.id AND K.watermark=M.watermark
        JOIN dimensoes D ON D.tabela='tipos_operacoes'
        WHERE M.empresa=? AND M.proximo=M.fim''', (empresa,)).fetchone()
    if not estado:
        raise RelatorioVencido('A base de compras ainda não foi reconciliada')
    origem = datetime.fromisoformat(estado[0])
    if not 0 <= (instante - origem).total_seconds() < VALIDADE.total_seconds():
        raise RelatorioVencido('A base de compras está desatualizada')
    operacoes = {int(codigo): tipo for codigo, tipo in json.loads(estado[1])}
    return estado[2], origem, operacoes


def consultar_compras(diretorio, empresa, produtos_filiais, inicio, fim, instante):
    caminho = (diretorio / f'movimentos-{empresa}.sqlite').resolve()
    try:
        with closing(sqlite3.connect(caminho.as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
            db.execute('BEGIN')
            _, origem, operacoes = estado_compras(db, empresa, instante)
            compras = [(codigo,) for codigo, tipo in operacoes.items() if tipo == 0]
            db.execute('CREATE TEMP TABLE operacoes_compra (codigo INTEGER PRIMARY KEY)')
            db.executemany('INSERT INTO operacoes_compra VALUES (?)', compras)
            db.execute('CREATE TEMP TABLE itens_compra (filial INTEGER,produto INTEGER,PRIMARY KEY(filial,produto)) WITHOUT ROWID')
            db.executemany('INSERT INTO itens_compra VALUES (?,?)', produtos_filiais)
            filiais = ESCOPOS[empresa].filiais
            marcas = ','.join('?' for _ in filiais)
            linhas = db.execute(f'''SELECT substr(M.dia,1,7) AS mes,SUM(M.quantidade)
                FROM giro_compras_diarias M JOIN itens_compra I USING(filial,produto)
                JOIN operacoes_compra O ON O.codigo=M.operacao
                WHERE M.dia>=? AND M.dia<? AND M.empresa IN ({marcas})
                GROUP BY mes HAVING SUM(M.quantidade)<>0 ORDER BY mes''',
                (inicio.date().isoformat(), fim.date().isoformat(), *filiais))
            return [{'mes': mes, 'compras': mil / 1000} for mes, mil in linhas], origem
    except sqlite3.Error as erro:
        raise RelatorioVencido('A base de compras está indisponível') from erro
