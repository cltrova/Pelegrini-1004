"""Armazena as parcelas por documento e mantém os totais do dia e do mês."""
from calendar import monthrange
from collections import defaultdict
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, localcontext
import json
import sqlite3

from comissoes_apuracao import Fato, TotalDiario, apurar
from comissoes_rsys import filiais
from historico import RelatorioVencido, VALIDADE


def preparar(base):
    base.executescript('''
        CREATE TABLE IF NOT EXISTS estado (
            id INTEGER PRIMARY KEY CHECK (id=1), empresa TEXT NOT NULL, identidade TEXT NOT NULL,
            watermark INTEGER NOT NULL, origem TEXT NOT NULL, reconciliado INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS progresso (
            filial INTEGER PRIMARY KEY, proximo TEXT, ultimo TEXT
        );
        CREATE TABLE IF NOT EXISTS fatos (
            tipo INTEGER NOT NULL, filial INTEGER NOT NULL, controle INTEGER NOT NULL,
            documento INTEGER NOT NULL, dia TEXT NOT NULL, vendedor INTEGER NOT NULL,
            operacao INTEGER NOT NULL, valores TEXT NOT NULL,
            PRIMARY KEY(tipo,filial,controle,documento)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS totais (
            filial INTEGER NOT NULL, granularidade TEXT NOT NULL, periodo TEXT NOT NULL,
            tipo INTEGER NOT NULL, vendedor INTEGER NOT NULL, operacao INTEGER NOT NULL, valores TEXT NOT NULL,
            PRIMARY KEY(filial,granularidade,periodo,tipo,vendedor,operacao)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS cadastros (
            id INTEGER PRIMARY KEY CHECK (id=1), metas TEXT NOT NULL, itens TEXT NOT NULL,
            vendedores TEXT NOT NULL, operacoes TEXT NOT NULL
        );
    ''')


def estado_atual(base):
    consulta = base.execute('SELECT empresa,identidade,watermark,origem,reconciliado FROM estado')
    linha = consulta.fetchone()
    return dict(zip((campo[0] for campo in consulta.description), linha)) if linha else None


def _json(valores):
    return json.dumps(valores, ensure_ascii=False, default=str, separators=(',', ':'))


def _total(valores):
    return TotalDiario(*(Decimal(v) for v in json.loads(valores)))


def _chaves(fato):
    dia = fato.dia.isoformat()
    for gr, periodo in (('D', dia), ('M', dia[:7])):
        yield (fato.filial, gr, periodo, fato.tipo, fato.vendedor, fato.operacao)


def aplicar_fatos(base, excluir, atualizar):
    """Atualiza os documentos e as duas granularidades na transação do chamador."""
    if not base.in_transaction:
        raise ValueError('A atualização de comissões exige uma transação local')
    novos = {fato.chave: fato for fato in atualizar}
    predicado = 'tipo=? AND filial=? AND controle=? AND documento=?'
    afetados = defaultdict(TotalDiario)

    with localcontext() as contexto:
        contexto.prec = 80
        for chave in set(excluir) | novos.keys():
            antigo = base.execute(f'SELECT dia,vendedor,operacao,valores FROM fatos WHERE {predicado}', chave).fetchone()
            if antigo:
                dia, vendedor, operacao, valores = antigo
                removido = TotalDiario(*(-v for v in _total(valores).valores()))
                for grupo in _chaves(Fato(*chave, date.fromisoformat(dia), vendedor, operacao, removido)):
                    afetados[grupo].somar(removido)
            novo = novos.get(chave)
            if novo is None:
                base.execute(f'DELETE FROM fatos WHERE {predicado}', chave)
            else:
                base.execute('INSERT OR REPLACE INTO fatos VALUES (?,?,?,?,?,?,?,?)',
                             (*chave, novo.dia.isoformat(), novo.vendedor, novo.operacao, _json(novo.total.valores())))
                for grupo in _chaves(novo):
                    afetados[grupo].somar(novo.total)

        grupo_sql = 'filial=? AND granularidade=? AND periodo=? AND tipo=? AND vendedor=? AND operacao=?'
        for grupo, diferenca in afetados.items():
            anterior = base.execute(f'SELECT valores FROM totais WHERE {grupo_sql}', grupo).fetchone()
            if anterior:
                diferenca.somar(_total(anterior[0]))
            valores = diferenca.valores()
            if any(valores):
                base.execute('INSERT OR REPLACE INTO totais VALUES (?,?,?,?,?,?,?)', (*grupo, _json(valores)))
            else:
                base.execute(f'DELETE FROM totais WHERE {grupo_sql}', grupo)


def gravar_cadastros(base, metas, vendedores, operacoes):
    cabecalhos, itens = metas
    base.execute('INSERT OR REPLACE INTO cadastros VALUES (1,?,?,?,?)',
                 (_json(cabecalhos), _json(itens), _json(list(vendedores.items())), _json(list(operacoes.items()))))


def _intervalos(inicio, fim):
    primeiro_dia = inicio.replace(day=1)
    fim_do_mes = fim.replace(day=monthrange(fim.year, fim.month)[1])
    try:
        primeiro = primeiro_dia if inicio.day == 1 else (
            primeiro_dia + timedelta(days=monthrange(inicio.year, inicio.month)[1]))
        ultimo = fim.replace(day=1) if fim == fim_do_mes else (
            fim.replace(day=1) - timedelta(days=1)).replace(day=1)
    except OverflowError:
        yield 'D', inicio.isoformat(), fim.isoformat()
        return
    if primeiro > ultimo:
        yield 'D', inicio.isoformat(), fim.isoformat()
        return
    if inicio < primeiro:
        yield 'D', inicio.isoformat(), (primeiro - timedelta(days=1)).isoformat()
    yield 'M', primeiro.isoformat()[:7], ultimo.isoformat()[:7]
    ultimo_dia = ultimo.replace(day=monthrange(ultimo.year, ultimo.month)[1])
    if ultimo_dia < fim:
        yield 'D', (ultimo_dia + timedelta(days=1)).isoformat(), fim.isoformat()


def consultar(arquivo, empresa, inicio, fim, *, agora=None, filial=None, **opcoes):
    escopo = filiais(empresa, filial)
    if type(inicio) is not date or type(fim) is not date or inicio > fim:
        raise ValueError('Período inválido para comissões')
    agora = agora or datetime.now(timezone.utc)
    try:
        with closing(sqlite3.connect(arquivo.resolve().as_uri() + '?mode=ro', uri=True, timeout=3)) as base:
            base.execute('BEGIN')
            estado = estado_atual(base)
            if not estado or estado['empresa'] != empresa or not estado['reconciliado']:
                raise RelatorioVencido('As comissões ainda aguardam reconciliação')
            origem = datetime.fromisoformat(estado['origem'])
            if not 0 <= (agora - origem).total_seconds() < VALIDADE.total_seconds():
                raise RelatorioVencido('As comissões aguardam atualização')
            cadastro = base.execute('SELECT metas,itens,vendedores,operacoes FROM cadastros').fetchone()
            if cadastro is None:
                raise RelatorioVencido('Cadastro de comissões incompleto')
            cabecalhos, itens, vendedores, operacoes = map(json.loads, cadastro)
            operacoes = {int(codigo): int(tipo) for codigo, tipo in operacoes if tipo is not None}
            totais = defaultdict(TotalDiario)
            marcador = ','.join('?' for _ in escopo)
            with localcontext() as contexto:
                contexto.prec = 80
                for granularidade, primeiro, ultimo in _intervalos(inicio, fim):
                    consulta = base.execute(f'''SELECT filial,periodo,tipo,vendedor,operacao,valores FROM totais
                        WHERE filial IN ({marcador}) AND granularidade=? AND periodo BETWEEN ? AND ?''',
                        (*escopo, granularidade, primeiro, ultimo))
                    for f, periodo, tipo, vendedor, op, valores in consulta:
                        if operacoes.get(op) == tipo:
                            dia = date.fromisoformat(periodo + '-01' if granularidade == 'M' else periodo)
                            totais[dia, f, vendedor].somar(_total(valores))
            metas = (
                [(f, cod, desc, datetime.fromisoformat(ini) if ini else None,
                  datetime.fromisoformat(final) if final else None, dias)
                 for f, cod, desc, ini, final, dias in cabecalhos],
                [(f, cod, vend, seq, Decimal(valor), Decimal(margem)) for f, cod, vend, seq, valor, margem in itens],
            )
            dados = apurar(empresa, inicio, fim, totais, metas, dict(vendedores), filial=filial, **opcoes)
    except sqlite3.DatabaseError as exc:
        raise RelatorioVencido('A réplica de comissões não respondeu') from exc
    return {'dados': dados, 'origem': origem, 'versao': str(estado['watermark'])}
