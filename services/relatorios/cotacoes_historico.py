"""Leitura paginada do histórico conciliado de uma filial."""
from contextlib import closing, contextmanager
from datetime import date, datetime, timezone
from decimal import Decimal
import sqlite3

from cotacoes_abertas import ESCOPOS


@contextmanager
def captura_confirmada(arquivo, empresa, agora):
    filial, _ = ESCOPOS[empresa]
    agora = agora or datetime.now(timezone.utc)
    with closing(sqlite3.connect(arquivo.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        db.execute('BEGIN')
        estado = db.execute('SELECT empresa,filial,versao,origem FROM estado').fetchone()
        progresso = db.execute('SELECT proximo,ultimo FROM progresso').fetchone()
        if not estado or estado[:2] != (empresa, filial) or not progresso or progresso[0] <= progresso[1]:
            raise ValueError('Captura incompleta ou de outra filial')
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='conciliacao' AND type='table'").fetchone():
            raise ValueError('Captura ainda não foi conciliada')
        versao, instante = estado[2:]
        aceite = db.execute('SELECT versao FROM conciliacao').fetchone()
        origem = datetime.fromisoformat(instante)
        if aceite != (versao,) or not 0 <= (agora - origem).total_seconds() < 60:
            raise ValueError('Captura sem confirmação vigente')
        yield db, origem, versao


def gravar_periodo(arquivo, empresa, inicio, fim, vendedor, cliente, destino, *, agora=None):
    # O último dia mantém o corte à meia-noite usado pela consulta do RSYS.
    criterios = ['data >= ?', 'data <= ?']
    valores = [inicio.isoformat(), fim.isoformat() + ' 00:00:00']
    if vendedor is not None:
        criterios.append('COALESCE(NULLIF(vendedor_interno,0),vendedor_externo,0) = ?')
        valores.append(vendedor)
    if cliente:
        criterios.append('RTRIM(cliente) = ? COLLATE NOCASE')
        valores.append(cliente)
    with captura_confirmada(arquivo, empresa, agora) as (db, origem, _):
        linhas = db.execute('''
            SELECT json_object(
                'CodCotacao',CAST(pedido AS TEXT),'NumeroCotacao',CAST(pedido AS TEXT),
                'DataCotacao',REPLACE(data,' ','T'),'CodCliente',cliente,'NomeCliente',nome_cliente,
                'CodVendedor',COALESCE(NULLIF(vendedor_interno,0),vendedor_externo),
                'NomeVendedor',COALESCE(CASE WHEN vendedor_interno <> 0 THEN nome_interno ELSE nome_externo END,''),
                'ValorTotal',valor,'Status','aberta','Margem',margem,
                'telefone1',telefone1,'telefone2',telefone2,'email',email)
            FROM cotacoes WHERE ''' + ' AND '.join(criterios) + ' ORDER BY data,pedido,rowid', valores)
        destino.write(b'[')
        separador = b''
        while lote := linhas.fetchmany(512):
            destino.write(separador + ','.join(linha for linha, in lote).encode('utf-8'))
            separador = b','
        destino.write(b']')
        return origem


def pagina(arquivo, empresa, offset=0, *, agora=None):
    if type(offset) is not int or offset < 0:
        raise ValueError('Página inválida')
    with captura_confirmada(arquivo, empresa, agora) as (db, origem, versao):
        total, inicio, fim = db.execute('SELECT COUNT(*),MIN(data),MAX(data) FROM cotacoes').fetchone()
        db.create_aggregate('soma_exata', 1, Soma)
        valor, = db.execute('SELECT soma_exata(valor) FROM cotacoes').fetchone()
        linhas = db.execute(
            '''SELECT pedido,data,cliente,nome_cliente,vendedor_interno,
                       vendedor_externo,nome_interno,nome_externo,valor,telefone1,telefone2,email
                 FROM cotacoes ORDER BY data,pedido,rowid LIMIT 50 OFFSET ?''', (offset,)
        ).fetchall()
        return {'total': total, 'valor': valor or '0', 'linhas': linhas,
                'primeiro_dia': date.fromisoformat(inicio[:10]) if inicio else None,
                'ultimo_dia': date.fromisoformat(fim[:10]) if fim else None,
                'origem': origem, 'versao': versao}


class Soma:
    def __init__(self):
        self.total = Decimal(0)

    def step(self, valor):
        if valor is not None:
            self.total += Decimal(valor)

    def finalize(self):
        return str(self.total)
