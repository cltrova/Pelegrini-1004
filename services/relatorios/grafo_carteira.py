"""Grafo gerencial a partir do cadastro do RSYS e da réplica comercial de Produtos."""
from calendar import monthrange
from collections import defaultdict
from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
import logging
from threading import Event, Thread
from time import monotonic
from unicodedata import combining, normalize
from zoneinfo import ZoneInfo

from historico import RelatorioVencido
from produtos_painel import FATOS
from sincronizar_produtos import conectar

VALIDADE_GRAFO = timedelta(minutes=10)
CADASTRO = """SELECT E.Codigo, E.NomeFantasia, E.RazaoSocial, A.Nome, E.Segmento, C.Nome, C.CodEstado
    FROM dbo.Entidades E LEFT JOIN dbo.Cidades C ON C.Codigo=E.CodCidade
    LEFT JOIN dbo.Atividades A ON A.Codigo=E.CodAtividade OPTION (MAXDOP 1)"""


def periodo_carteira(hoje):
    ano = hoje.year - 1
    dia = min(hoje.day, monthrange(ano, hoje.month)[1])
    return hoje.replace(year=ano, day=dia) + timedelta(days=1), hoje


def texto(valor):
    return ' '.join(str(valor or '').split())


def chave_grupo(nome):
    return ''.join(c for c in normalize('NFKD', nome.casefold()) if not combining(c))


def centavos(valor):
    return int((valor * 100).to_integral_value(rounding=ROUND_HALF_UP))


def ler_cadastro(credencial, tunel, empresa):
    with closing(conectar(credencial, empresa, timeout=12, porta_tunel=tunel)) as db, closing(db.cursor()) as cur:
        cur.execute(CADASTRO)
        return {texto(codigo): (fantasia, razao, atividade, segmento, cidade, uf)
                for codigo, fantasia, razao, atividade, segmento, cidade, uf in cur}


def montar_grafo(empresa, inicio, fim, movimentos, cadastro):
    por_cliente = defaultdict(list)
    for linha in movimentos:
        por_cliente[linha[0]].append(linha)
    clientes, grupos, conexoes = [], {}, []
    faturamento_grupo = defaultdict(Decimal)

    def ligar(cliente_id, tipo, nome, valor):
        grupo_id = f'{tipo}:{chave_grupo(nome)}'
        if grupo_id not in grupos:
            grupos[grupo_id] = {'id': grupo_id, 'tipo': tipo, 'nome': nome, 'quantidadeClientes': 0}
        grupos[grupo_id]['quantidadeClientes'] += 1
        faturamento_grupo[grupo_id] += valor
        conexoes.append({'clienteId': cliente_id, 'grupoId': grupo_id, 'faturamentoCentavos': centavos(valor)})

    for codigo, linhas in por_cliente.items():
        ultimas_compras = [linha[3] for linha in linhas if linha[3] is not None]
        if not ultimas_compras:
            continue
        ultima = max(ultimas_compras)
        id_cliente = f'cliente:{codigo}'
        fantasia, razao, atividade, segmento, cidade, uf = cadastro.get(codigo, ('',) * 6)
        cidade = texto(cidade)
        uf = texto(uf).upper()
        localidade = f'{cidade} · {uf or "UF não informada"}' if cidade else 'Cidade não informada'
        nome_fiscal = next((texto(linha[4]) for linha in linhas if linha[3] == ultima and texto(linha[4])), '')
        faturamento = sum((linha[2] for linha in linhas), Decimal(0))
        clientes.append({'id': id_cliente, 'codigo': codigo, 'nome': texto(fantasia) or texto(razao) or nome_fiscal or codigo,
                         'razaoSocial': texto(razao) or nome_fiscal,
                         'ultimaCompra': ultima.isoformat(), 'faturamentoCentavos': centavos(faturamento)})
        ligar(id_cliente, 'segmento', texto(atividade) or texto(segmento) or 'Segmento não informado', faturamento)
        ligar(id_cliente, 'cidade', localidade, faturamento)
        marcas = {}
        for _, marca, receita, compra, _ in linhas:
            nome = texto(marca)
            chave = chave_grupo(nome)
            if chave and chave != 'sem marca':
                rotulo, valor, comprou = marcas.get(chave, (nome, Decimal(0), False))
                marcas[chave] = (nome if compra is not None and not comprou else rotulo,
                                 valor + receita, comprou or compra is not None)
        for marca, receita, comprou in marcas.values():
            if comprou:
                ligar(id_cliente, 'marca', marca, receita)

    for id_grupo, grupo in grupos.items():
        grupo['faturamentoCentavos'] = centavos(faturamento_grupo[id_grupo])
    return {'empresa': empresa, 'periodo': {'inicio': inicio.isoformat(), 'fim': fim.isoformat()},
            'clientes': clientes, 'grupos': list(grupos.values()), 'conexoes': conexoes}


class GrafoCarteira:
    def __init__(self):
        self._mapas = {}

    def obter(self, empresa):
        resultado = self._mapas.get(empresa)
        if not resultado or not timedelta(0) <= datetime.now(timezone.utc) - resultado['origem'] < VALIDADE_GRAFO:
            raise RelatorioVencido('O mapa da carteira aguarda uma leitura vigente')
        return resultado

    def atualizar(self, base, cadastro, hoje):
        inicio, fim = periodo_carteira(hoje)
        with closing(base._db.cursor()) as db:
            db.begin()
            try:
                versao, origem = base._validar_painel(db, None)
                linhas = db.execute(f'''
                    SELECT trim(cod_cliente), chave_marca, sum(receita),
                           max(dia) FILTER (WHERE tipo=2), arg_max(cliente,dia) FILTER (WHERE tipo=2)
                    FROM {FATOS}
                    WHERE elegivel AND dia BETWEEN ? AND ? AND nullif(trim(cod_cliente),'') IS NOT NULL
                    GROUP BY 1,2 ORDER BY 1,2''', [inicio, fim]).fetchall()
            finally:
                db.rollback()
        dados = montar_grafo(base.empresa, inicio, fim, linhas, cadastro)
        self._mapas[base.empresa] = {'dados': dados, 'origem': origem, 'versao': versao}


@contextmanager
def atualizar_grafo(bases, credencial, tunel):
    cache = GrafoCarteira()
    parar = Event()
    cadastros = {}
    zona = ZoneInfo('America/Sao_Paulo')

    def preparar():
        while not parar.is_set():
            intervalo = 150
            for empresa, base in tuple(bases.items()):
                if parar.is_set():
                    return
                if base is None:
                    intervalo = 15
                    continue
                try:
                    cadastro, ate = cadastros.get(empresa, (None, 0))
                    if monotonic() >= ate:
                        cadastro = ler_cadastro(credencial, tunel, empresa)
                        cadastros[empresa] = cadastro, monotonic() + 900
                    cache.atualizar(base, cadastro, datetime.now(zona).date())
                except Exception as erro:
                    logging.warning('Grafo da carteira %s aguarda atualização: %s', empresa, type(erro).__name__)
                    intervalo = 30
            parar.wait(intervalo)

    worker = Thread(target=preparar, name='grafo-carteira', daemon=True)
    worker.start()
    try:
        yield cache
    finally:
        parar.set()
        worker.join()
