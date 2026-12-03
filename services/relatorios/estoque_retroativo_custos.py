"""Localiza o custo de fornecedor e a última entrada apta ao custo médio."""
from decimal import Decimal
import json


_ESCOPO_CUSTO = 'tipo=1 AND produto_custo IS NOT NULL'
_CAMPOS_MEDIO = ('empresa_estoque,produto_custo,data,lancamento,empresa,operacao,'
                 'custo_medio,ultimo_custo,ultimo_custo_real,fator')


def _entrada_custo(prefixo=''):
    return (f'{prefixo}tipo=1 AND {prefixo}produto_custo IS NOT NULL AND {prefixo}empresa_estoque IS NOT NULL '
            f'AND ({prefixo}afeta_estoque=1 OR (CAST({prefixo}atendida AS NUMERIC)=0 '
            f'AND CAST({prefixo}unitario AS NUMERIC)=0 AND CAST({prefixo}valor_total AS NUMERIC)>0))')


def preparar_custos(destino):
    with destino:
        destino.execute('BEGIN IMMEDIATE')
        if _preparado(destino):
            return
        destino.execute(f'''CREATE INDEX IF NOT EXISTS movimento_custo_data ON movimentos
            (empresa_estoque,produto_custo,data DESC,lancamento DESC) WHERE {_ESCOPO_CUSTO}''')
        destino.execute('CREATE TABLE operacoes_custo_medio (operacao INTEGER PRIMARY KEY)')
        destino.execute('''CREATE TABLE custos_medios (
            filial INTEGER, produto INTEGER, data TEXT, lancamento INTEGER, empresa INTEGER,
            operacao INTEGER NOT NULL, medio TEXT, ultimo TEXT, ultimo_real TEXT, fator TEXT,
            PRIMARY KEY(filial,produto,data,lancamento,empresa)) WITHOUT ROWID''')
        destino.execute('CREATE INDEX custos_medios_movimento ON custos_medios(lancamento,empresa)')
        refs = destino.execute("SELECT registros FROM dimensoes WHERE tabela='operacoes'").fetchone()
        if not refs:
            raise ValueError('Operações de custo médio ainda não foram copiadas')
        atualizar_operacoes_custo(destino, json.loads(refs[0]))
        novos = ','.join('NEW.' + campo for campo in _CAMPOS_MEDIO.split(','))
        destino.execute(f'''CREATE TRIGGER custo_medio_inserir AFTER INSERT ON movimentos
            WHEN {_entrada_custo('NEW.')} AND NEW.operacao IN (SELECT operacao FROM operacoes_custo_medio)
            BEGIN INSERT INTO custos_medios VALUES ({novos}); END''')
        destino.execute('''CREATE TRIGGER custo_medio_excluir AFTER DELETE ON movimentos
            WHEN OLD.tipo=1 BEGIN
                DELETE FROM custos_medios WHERE lancamento=OLD.lancamento AND empresa=OLD.empresa;
            END''')


def _preparado(destino):
    return destino.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='custos_medios'").fetchone()


def atualizar_operacoes_custo(destino, operacoes):
    if not _preparado(destino):
        return
    validas = {int(codigo) for codigo, flag in operacoes if flag is not None and int(flag) == 1}
    anteriores = {codigo for codigo, in destino.execute('SELECT operacao FROM operacoes_custo_medio')}
    removidas, adicionadas = anteriores - validas, validas - anteriores
    if removidas:
        destino.execute('DELETE FROM custos_medios WHERE operacao IN (SELECT value FROM json_each(?))',
                        (json.dumps(sorted(removidas)),))
        destino.executemany('DELETE FROM operacoes_custo_medio WHERE operacao=?', ((codigo,) for codigo in removidas))
    if adicionadas:
        destino.execute(f'''INSERT INTO custos_medios SELECT {_CAMPOS_MEDIO} FROM movimentos
            WHERE {_entrada_custo()} AND operacao IN (SELECT value FROM json_each(?))''',
                        (json.dumps(sorted(adicionadas)),))
        destino.executemany('INSERT INTO operacoes_custo_medio VALUES (?)', ((codigo,) for codigo in adicionadas))


def _decimal(valor):
    return Decimal(valor) if valor is not None else None


def _custos(entrada, fornecedor):
    if not entrada:
        return _decimal(fornecedor), None, None, None
    medio, ultimo, ultimo_real, fator = map(_decimal, json.loads(entrada))
    return (_decimal(fornecedor), medio, ultimo * fator if ultimo is not None and fator is not None else None,
            ultimo_real * fator if ultimo_real is not None and fator is not None else None)


def custos_historicos(destino, filial, filial_custo, data, produtos):
    if not produtos:
        return {}
    consulta = destino.execute(f'''SELECT CAST(P.value AS INTEGER),
        (SELECT custo_fornecedor FROM movimentos INDEXED BY movimento_custo_data
         WHERE {_ESCOPO_CUSTO} AND empresa_estoque=:filial AND produto_custo=P.value AND data<=:data
         ORDER BY data DESC,lancamento DESC LIMIT 1),
        (SELECT json_array(medio,ultimo,ultimo_real,fator) FROM custos_medios
         WHERE filial=:filial_custo AND produto=P.value AND data<=:data
         ORDER BY data DESC,lancamento DESC LIMIT 1)
        FROM json_each(:produtos) P''', dict(filial=filial, filial_custo=filial_custo,
            data=data.isoformat(timespec='microseconds'), produtos=json.dumps(produtos)))
    return {produto: _custos(entrada, fornecedor) for produto, fornecedor, entrada in consulta}


def custos_fornecedor_por_mes(destino, filial, produtos):
    consulta = destino.execute(f'''SELECT produto,mes,custo FROM (
        SELECT produto_custo AS produto,substr(data,1,7) AS mes,custo_fornecedor AS custo,
            row_number() OVER (
                PARTITION BY produto_custo,substr(data,1,7) ORDER BY data DESC,lancamento DESC
            ) AS linha
        FROM movimentos INDEXED BY movimento_custo_data
        WHERE {_ESCOPO_CUSTO} AND empresa_estoque=?
            AND produto_custo IN (SELECT value FROM json_each(?))
    ) WHERE linha=1''', (filial, json.dumps(list(produtos))))
    return ((produto, mes, _decimal(custo)) for produto, mes, custo in consulta)
