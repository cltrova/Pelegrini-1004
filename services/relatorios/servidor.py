"""Consulta por um gateway interno que já autorizou a empresa e o usuário."""
from datetime import date, datetime, timezone
from collections import OrderedDict
import gzip
import json
from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from os import fstat
from re import fullmatch
from shutil import copyfileobj
from tempfile import TemporaryDirectory
from threading import BoundedSemaphore, Event, Lock
from time import monotonic, perf_counter
from urllib.parse import parse_qs, urlsplit

from historico import FILIAIS, RelatorioVencido, VALIDADE, VersaoTrocada, linhas_json
from produtos_painel import ABAS, ORDENS_RECEITA
from exportacoes_receita import ExportacoesReceita


ROTA = '/interno/relatorios/vendas-perdidas'
ROTA_PRODUTOS = '/interno/relatorios/produtos'
ROTA_GRAFO = '/interno/relatorios/grafo-carteira'
ROTA_EXPORTACOES_RECEITA = '/interno/relatorios/exportacoes-receita'
ROTA_ESTOQUE_ASSISTENTE = '/interno/relatorios/estoque-assistente'
ROTA_ESTOQUE = '/interno/relatorios/estoque'
ROTA_ESTOQUE_RETROATIVO = '/interno/relatorios/estoque-retroativo'
ROTA_DISTRIBUIDORES = '/interno/relatorios/distribuidores'
ROTA_DRE = '/interno/relatorios/dre'
ROTA_RESULTADO_DFC = '/interno/relatorios/resultado-dfc'
ROTA_PATRIMONIO_DFC = '/interno/relatorios/patrimonio-dfc'
ROTA_PEDIDOS_ABERTOS = '/interno/relatorios/pedidos-abertos'
ROTA_PEDIDOS_FATURADOS = '/interno/relatorios/pedidos-faturados'
ROTA_COMISSOES = '/interno/relatorios/comissoes'
ROTA_RESUMO = '/interno/relatorios/resumo-financeiro'
ROTA_PRODUTIVIDADE = '/interno/relatorios/produtividade'
FILTROS_PRODUTIVIDADE = {'cod_empresa_bi','cod_empresa','data_ini','data_fim','visao','offset','limit','versao'}
PARAMETROS = {'cod_empresa_bi', 'inicio', 'fim', 'offset', 'limit', 'versao'}
FILTROS_PAINEL = {'painel', 'vendedores', 'busca', 'busca_top', 'marca', 'tipo', 'codigo', 'movimento',
                 'ordem', 'direcao', 'cliente', 'tipo_base', 'mes_grafico'}
FILTROS_ESTOQUE = {'cod_empresa','recorte','painel', 'cod_empresa_bi', 'periodo_meses', 'marca', 'grupo', 'filial'}
FILTROS_ESTOQUE_RETROATIVO = {'cod_empresa_bi', 'cod_empresa', 'data_estoque'}
FILTROS_DISTRIBUIDORES = {'cod_empresa_bi', 'inicio', 'fim', 'marcas', 'operacao_de', 'operacao_ate',
                        'transferencias', 'pedidos_abertos', 'imputar_transferencia_venda', 'versao', 'formato'}
FILTROS_DRE = {'cod_empresa_bi', 'cod_empresa', 'inicio', 'fim'}
FILTROS_RESUMO = PARAMETROS | {'cod_empresa', 'visao', 'busca', 'status', 'anos', 'meses', 'cliente',
                             'venc_inicio', 'venc_fim', 'ordem', 'direcao', 'classificacao', 'atraso', 'filial_recorte',
                             'gatilhos'}
RECORTE_CARTEIRA = {'status', 'atraso', 'venc_inicio', 'venc_fim', 'filial_recorte'}
FILTROS_CARTEIRA = (PARAMETROS - {'inicio', 'fim'}) | RECORTE_CARTEIRA | {
    'cod_empresa', 'visao', 'busca', 'classificacao', 'ordem', 'direcao'}
FILTROS_COBRANCA = (PARAMETROS - {'inicio', 'fim'}) | {'cod_empresa', 'visao', 'gatilhos'}
FILTROS_PEDIDOS_ABERTOS = {'cod_empresa_bi', 'cod_empresa', 'inicio', 'fim', 'operacao_de', 'operacao_ate'}
FILTROS_PEDIDOS_FATURADOS = PARAMETROS | {'cod_empresa', 'visao', 'vendedores', 'movimento'}
FILTROS_COMISSOES = FILTROS_PEDIDOS_ABERTOS | {'cod_meta', 'vendedor_inicial', 'vendedor_final',
    'deduzir_devolucao', 'calcula_st', 'exibir_margem', 'dias_uteis'}


class CacheEstoque:
    """Compartilha consultas iguais e limita o trabalho simultâneo na VPS."""
    def __init__(self, simultaneas=2, capacidade=64):
        self._lock = Lock()
        self._ativos = {}
        self._resultados = OrderedDict()
        self._limite = BoundedSemaphore(simultaneas)
        self._capacidade = capacidade

    def obter(self, chave, calcular, *, renovar=False, ttl=None):
        while True:
            with self._lock:
                salvo = self._resultados.get(chave)
                if salvo and not renovar:
                    ate, resultado = salvo
                    idade = (datetime.now(timezone.utc) - resultado['origem']).total_seconds()
                    if monotonic() < ate and 0 <= idade < VALIDADE.total_seconds():
                        self._resultados.move_to_end(chave)
                        return resultado
                    del self._resultados[chave]
                evento = self._ativos.get(chave)
                lider = evento is None
                if lider:
                    evento = self._ativos[chave] = Event()
            if not lider:
                if not evento.wait(4):
                    raise RelatorioVencido('Consulta de estoque ocupada')
                renovar = False
                continue
            adquiriu = False
            try:
                adquiriu = self._limite.acquire(timeout=2)
                if not adquiriu:
                    raise RelatorioVencido('Consulta de estoque ocupada')
                resultado = calcular()
                with self._lock:
                    duracao = ttl if ttl is not None else (10 if any(chave[2:]) else 60)
                    self._resultados[chave] = (monotonic() + duracao, resultado)
                    self._resultados.move_to_end(chave)
                    while len(self._resultados) > self._capacidade:
                        self._resultados.popitem(last=False)
                return resultado
            finally:
                if adquiriu:
                    self._limite.release()
                with self._lock:
                    self._ativos.pop(chave, None)
                    evento.set()


def analisar_giro(cache, base, meses, filtros, fontes, *, renovar=False):
    from giro_chevrolet import primeira_pagina

    chave = (base, 'giro', meses, json.dumps(filtros, sort_keys=True))
    return cache.obter(chave, lambda: primeira_pagina(base, filtros=filtros, meses=meses,
        fontes_analise=fontes), renovar=renovar, ttl=45 if renovar else None)


def filtros_painel(params):
    aba = params['painel']
    if aba not in ABAS or 'vendedor' in params:
        raise ValueError('Painel de Produtos inválido')
    vendedores = json.loads(params.get('vendedores', '[]'))
    busca, marca, codigo = (params.get(k, '') for k in ('busca', 'marca', 'codigo'))
    busca_top = params.get('busca_top', '')
    tipo = int(params.get('tipo', '2'))
    movimento = int(params['movimento']) if 'movimento' in params else None
    filtros_receita = params.keys() & {'ordem', 'direcao', 'tipo_base'}
    ordem, direcao = params.get('ordem', 'data_faturamento'), params.get('direcao', 'desc')
    cliente = params.get('cliente', '').strip()
    tipo_base = int(params['tipo_base']) if 'tipo_base' in params else None
    mes_grafico = params.get('mes_grafico')
    if mes_grafico is not None:
        if aba not in ('dashboard', 'dashboard-detalhes') or not fullmatch(r'[0-9]{4}-[0-9]{2}', mes_grafico):
            raise ValueError('Mês de referência inválido')
        date.fromisoformat(mes_grafico + '-01')
    if (not isinstance(vendedores, list) or len(vendedores) > 64 or
            any(not isinstance(v, str) or not 0 < len(v.strip()) <= 64 for v in vendedores) or
            len(busca) > 160 or len(busca_top) > 160 or len(marca) > 200 or len(codigo) > 64 or tipo not in (1, 2)
            or movimento not in (None, 1, 2) or (busca_top and aba != 'top')
            or (filtros_receita and aba != 'receita') or ordem not in ORDENS_RECEITA or direcao not in ('asc', 'desc')
            or tipo_base not in (None, 1, 2) or len(cliente) > 64
            or ('cliente' in params and aba not in ('receita', 'dashboard', 'dashboard-vendedor', 'dashboard-detalhes'))
            or (aba == 'receita' and params.keys() & {'marca', 'tipo', 'codigo'})
            or (aba in ('dashboard', 'dashboard-detalhes') and params.keys() & {'busca', 'marca', 'tipo', 'codigo'})
            or (aba == 'dashboard-detalhes' and mes_grafico is None)
            or (aba == 'dashboard-vendedor' and (not fullmatch(r'[0-9]{1,10}', codigo)
                or params.keys() & {'busca', 'marca', 'tipo'}))
            or (aba == 'produto' and not codigo)):
        raise ValueError('Filtro do painel de Produtos inválido')
    return dict(aba=aba, vendedores=[v.strip() for v in vendedores],
                busca=busca, busca_top=busca_top, marca=marca, tipo=tipo, codigo=codigo, movimento=movimento,
                ordem=ordem, direcao=direcao, cliente=cliente, tipo_base=tipo_base, mes_grafico=mes_grafico)


def data(texto):
    if texto is None:
        return None
    valor = date.fromisoformat(texto)
    if valor.isoformat() != texto:
        raise ValueError('Data fora do formato ISO')
    return valor


def aceita_gzip(header):
    for encoding in header.lower().split(','):
        name, *parameters = encoding.strip().split(';')
        if name.strip() == 'gzip':
            return all(float(p.partition('=')[2]) > 0 for p in parameters if p.strip().startswith('q='))
    return False


def consultar_comissoes(bases, empresa, inicio, fim, params):
    from consulta_pedidos_abertos import totais_por_vendedor
    from comissoes_replica import consultar

    inteiros = ('filial', 'cod_meta', 'vendedor_inicial', 'vendedor_final', 'dias_uteis')
    opcoes = {chave: int(params[campo]) for chave in inteiros
              if (campo := ('cod_empresa' if chave == 'filial' else chave)) in params}
    for chave in ('deduzir_devolucao', 'calcula_st', 'exibir_margem'):
        if chave in params:
            if params[chave] not in ('true', 'false'):
                raise ValueError('Opção de comissão inválida')
            opcoes[chave] = params[chave] == 'true'
    comissoes, pedidos = bases
    agora = datetime.now(timezone.utc)
    resultado = consultar(comissoes / f'comissoes-{empresa}.sqlite', empresa, inicio, fim, agora=agora, **opcoes)
    pendentes = totais_por_vendedor(pedidos, empresa, opcoes.get('filial'), inicio, fim, agora=agora,
        operacao_de=int(params.get('operacao_de', 0)), operacao_ate=int(params.get('operacao_ate', 99999)))
    for linha in resultado['dados']:
        linha['PedidosEmAberto'] = pendentes['dados']['por_vendedor'].get(str(linha['Vendedor']), '0.00')
    resultado['origem'] = min(resultado['origem'], pendentes['origem'])
    resultado['versao'] += '|' + pendentes['versao']
    return resultado


def servidor(bases, token, porta, *, produtos=None, estoque=None, cache_estoque=None, produtividade=None, central=None,
             retroativo=None, dre=None, pedidos_abertos=None, comissoes=None, resumo=None, diagnosticos=None,
             pedidos_faturados=None, exportacoes_receita=None, giro_compras=None, cache_analise_giro=None,
             distribuidores=None, grafo=None, produtos_recentes=None):
    if len(token) < 32 or not token.isascii():
        raise ValueError('Configure o segredo do gateway interno')
    esperado = ('Bearer ' + token).encode('ascii')
    consultas = BoundedSemaphore(10)
    consultas_retroativo = BoundedSemaphore(1)
    consultas_resumo = BoundedSemaphore(2)
    consultas_faturados = BoundedSemaphore(1)
    cache_estoque = cache_estoque or CacheEstoque()
    cache_central = CacheEstoque(simultaneas=1) if central is not None else None
    fontes_giro = (central, giro_compras) if central is not None and giro_compras is not None else None
    if fontes_giro and cache_analise_giro is None:
        cache_analise_giro = CacheEstoque(simultaneas=1)
    cache_assistente = CacheEstoque(simultaneas=1) if estoque is not None and fontes_giro else None
    cache_distribuidores = CacheEstoque(simultaneas=1, capacidade=3) if distribuidores is not None else None
    rotas = {ROTA: bases}
    if distribuidores is not None:
        rotas[ROTA_DISTRIBUIDORES] = {'1004': distribuidores}
    if produtividade is not None:
        rotas[ROTA_PRODUTIVIDADE] = {'10041': produtividade}
    if produtos is not None:
        rotas[ROTA_PRODUTOS] = produtos
    if grafo is not None:
        rotas[ROTA_GRAFO] = dict.fromkeys(FILIAIS, grafo)
    if estoque is not None:
        rotas[ROTA_ESTOQUE] = estoque
        if cache_assistente is not None:
            rotas[ROTA_ESTOQUE_ASSISTENTE] = estoque
    if any(base is not None for base in (retroativo, dre, pedidos_abertos, comissoes, resumo, pedidos_faturados)):
        from estoque_rsys import ESCOPOS
    if retroativo is not None:
        rotas[ROTA_ESTOQUE_RETROATIVO] = dict.fromkeys(ESCOPOS, retroativo)
    if dre is not None:
        rotas[ROTA_DRE] = dict.fromkeys(ESCOPOS, dre)
        rotas[ROTA_RESULTADO_DFC] = rotas[ROTA_DRE]
        rotas[ROTA_PATRIMONIO_DFC] = rotas[ROTA_DRE]
    if pedidos_abertos is not None:
        rotas[ROTA_PEDIDOS_ABERTOS] = dict.fromkeys(ESCOPOS, pedidos_abertos)
    if pedidos_faturados is not None:
        rotas[ROTA_PEDIDOS_FATURADOS] = dict.fromkeys(ESCOPOS, pedidos_faturados)
    if comissoes is not None:
        rotas[ROTA_COMISSOES] = dict.fromkeys(ESCOPOS, comissoes)
    if resumo is not None:
        rotas[ROTA_RESUMO] = dict.fromkeys(ESCOPOS, resumo)

    class Consulta(BaseHTTPRequestHandler):
        timeout = 5

        def log_message(self, *_args):
            return

        def enviar(self, codigo, payload, *, origem=None, versao=None, tempo=None, validade=VALIDADE):
            body = linhas_json(payload).encode('utf-8')
            try:
                comprimir = len(body) >= 2048 and aceita_gzip(self.headers.get('Accept-Encoding', ''))
            except ValueError:
                comprimir = False
            if comprimir:
                body = gzip.compress(body, compresslevel=3, mtime=0)
            if origem and datetime.now(timezone.utc) - origem >= validade:
                self.enviar(503, {'code': 'DATA_UNAVAILABLE'})
                return
            self.send_response(codigo)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Cache-Control', 'private, no-store')
            self.send_header('Vary', 'Accept-Encoding')
            if comprimir:
                self.send_header('Content-Encoding', 'gzip')
            if origem:
                self.send_header('X-Data-As-Of', origem.isoformat())
                self.send_header('X-Data-Version', versao)
            if tempo is not None:
                self.send_header('Server-Timing', f'local;dur={tempo:.1f}')
            if codigo in (429, 503):
                self.send_header('Retry-After', '5')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def autorizacao_valida(self):
            autorizacao = self.headers.get_all('Authorization') or []
            return len(autorizacao) == 1 and compare_digest(autorizacao[0].encode('latin1'), esperado)

        def do_POST(self):
            url = urlsplit(self.path)
            if url.path != ROTA_EXPORTACOES_RECEITA:
                self.enviar(405, {'code': 'METHOD_NOT_ALLOWED'})
                return
            self.exportacao_receita(url, iniciar=True)

        def exportacao_receita(self, url, *, iniciar=False):
            if exportacoes_receita is None or produtos is None:
                self.enviar(404, {'code': 'NOT_FOUND'})
                return
            if not self.autorizacao_valida():
                self.enviar(401, {'code': 'UNAUTHORIZED'})
                return
            usuarios = self.headers.get_all('X-Relatorio-Usuario') or []
            uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
            if len(usuarios) != 1 or not fullmatch(uuid, usuarios[0]):
                self.enviar(401, {'code': 'UNAUTHORIZED'})
                return
            dono = usuarios[0]
            aceitos = {'cod_empresa_bi', 'exportacao'} | (
                FILTROS_PAINEL | {'inicio', 'fim', 'versao'} if iniciar else {'baixar'})
            try:
                pares = parse_qs(url.query, keep_blank_values=True, max_num_fields=len(aceitos))
                if set(pares) - aceitos or any(len(valores) != 1 for valores in pares.values()):
                    raise ValueError('Filtros da exportação inválidos')
                params = {key: valores[0] for key, valores in pares.items()}
                empresa = params.get('cod_empresa_bi')
                chave = params.get('exportacao', '')
                if empresa not in produtos:
                    raise ValueError('Empresa inválida')
                if iniciar:
                    if chave != 'iniciar' or params.get('painel') != 'receita' or not 0 < len(params.get('versao', '')) <= 128:
                        raise ValueError('Escopo da exportação inválido')
                    inicio, fim = data(params.get('inicio')), data(params.get('fim'))
                    if inicio and fim and inicio > fim:
                        raise ValueError('Período inválido')
                    opcoes = filtros_painel(params)
                    filtros = {k: opcoes[k] for k in ('vendedores','cliente','tipo_base','busca','movimento','ordem','direcao')}
                elif not fullmatch(uuid, chave) or params.get('baixar', '1') != '1':
                    raise ValueError('Exportação inválida')
            except (TypeError, ValueError):
                self.enviar(422, {'code': 'INVALID_FILTER'})
                return

            if iniciar:
                base = produtos[empresa]
                if base is None:
                    self.enviar(503, {'code': 'DATA_UNAVAILABLE'})
                    return
                identidade = json.dumps([params.get('inicio'), params.get('fim'), params['versao'], filtros], sort_keys=True)
                tarefa = exportacoes_receita.iniciar(dono, empresa, identidade,
                    lambda destino: base.exportar_receita(destino, inicio, fim, versao=params['versao'], **filtros))
                self.enviar(202, tarefa) if tarefa else self.enviar(429, {'code': 'EXPORT_LIMIT'})
                return

            baixar = 'baixar' in params
            tarefa, arquivo = exportacoes_receita.consultar(dono, empresa, chave, baixar=baixar)
            if tarefa is None:
                self.enviar(404, {'code': 'NOT_FOUND'})
            elif arquivo is None:
                self.enviar(409 if baixar else 200, tarefa)
            else:
                with arquivo:
                    self.send_response(200)
                    self.send_header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
                    self.send_header('Cache-Control', 'private, no-store')
                    self.send_header('Content-Disposition', 'attachment; filename="receita-pelegrini.xlsx"')
                    self.send_header('Content-Length', str(fstat(arquivo.fileno()).st_size))
                    self.end_headers()
                    try:
                        copyfileobj(arquivo, self.wfile, length=256*1024)
                    except (BrokenPipeError, ConnectionResetError, TimeoutError):
                        pass

        def do_GET(self):
            url = urlsplit(self.path)
            if url.path == ROTA_EXPORTACOES_RECEITA:
                self.exportacao_receita(url)
                return
            if url.path not in rotas:
                self.enviar(404, {'code': 'NOT_FOUND'})
                return
            if not self.autorizacao_valida():
                self.enviar(401, {'code': 'UNAUTHORIZED'})
                return
            try:
                filtros = (FILTROS_DISTRIBUIDORES if url.path == ROTA_DISTRIBUIDORES else
                           FILTROS_COMISSOES if url.path == ROTA_COMISSOES else
                           FILTROS_RESUMO if url.path == ROTA_RESUMO else
                           FILTROS_PEDIDOS_ABERTOS if url.path == ROTA_PEDIDOS_ABERTOS else
                           FILTROS_PEDIDOS_FATURADOS if url.path == ROTA_PEDIDOS_FATURADOS else
                           FILTROS_PRODUTIVIDADE if url.path == ROTA_PRODUTIVIDADE else FILTROS_ESTOQUE if url.path == ROTA_ESTOQUE else
                           FILTROS_ESTOQUE_RETROATIVO if url.path == ROTA_ESTOQUE_RETROATIVO else
                           FILTROS_DRE if url.path in (ROTA_DRE, ROTA_RESULTADO_DFC, ROTA_PATRIMONIO_DFC) else
                           PARAMETROS | {'vendedor', 'visao'} | FILTROS_PAINEL if url.path == ROTA_PRODUTOS else
                           {'cod_empresa_bi'} if url.path in (ROTA_ESTOQUE_ASSISTENTE, ROTA_GRAFO) else PARAMETROS)
                aceita_central = url.path == ROTA_ESTOQUE and central is not None
                pares = parse_qs(url.query, keep_blank_values=True, max_num_fields=256 if aceita_central else len(filtros))
                pagina_central = aceita_central and pares.get('painel') == ['central']
                if not pagina_central and (set(pares) - filtros or any(len(v) != 1 for v in pares.values())):
                    raise ValueError('Filtro desconhecido ou repetido')
                params = {key: value[0] for key, value in pares.items()}
                meses = int(params.get('periodo_meses', 3))
                giro = url.path == ROTA_ESTOQUE and 'painel' in params and not pagina_central
                periodos_giro = {'1004': (0, 3, 6, 12), '10041': (0, 3)}
                if giro and (params['painel'] != 'giro'
                        or meses not in periodos_giro.get(params.get('cod_empresa_bi'), ())
                        or set(params) - {'cod_empresa_bi','painel','periodo_meses','recorte'}):
                    raise ValueError('Recorte de Giro inválido')
                if 'recorte' in params and (not giro or len(params['recorte'])>8192):
                    raise ValueError('Recorte inválido')
                if giro:
                    from giro_chevrolet import validar_filtros
                    filtros_giro = validar_filtros(json.loads(params.get('recorte','{}')))
                if url.path == ROTA_ESTOQUE and meses not in (0, 3, 6, 12):
                    raise ValueError('Período de estoque inválido')
                inicio, fim = data(params.get('inicio')), data(params.get('fim'))
                offset, limit = int(params.get('offset', 0)), int(params.get('limit', 50))
                if offset > 2_147_483_647:
                    raise ValueError('Página muito grande')
                versao = params.get('versao')
                extra = {}
                painel = url.path == ROTA_PRODUTOS and 'painel' in params
                if url.path == ROTA_PRODUTOS and 'visao' in params:
                    if params['visao'] != 'linhas' or params.keys() & (FILTROS_PAINEL - {'cliente'}):
                        raise ValueError('Visão de Produtos inválida')
                    extra['somente_linhas'] = True
                    if 'cliente' in params:
                        extra['cliente'] = params['cliente']
                if painel:
                    extra = filtros_painel(params)
                elif url.path == ROTA_PRODUTOS and params.keys() & (FILTROS_PAINEL - extra.keys()):
                    raise ValueError('Informe o painel de Produtos')
                elif 'vendedor' in params:
                    vendedor = int(params['vendedor'])
                    if not 0 <= vendedor <= 2_147_483_647:
                        raise ValueError('Vendedor inválido')
                    extra['vendedor'] = vendedor
            except ValueError:
                self.enviar(422, {'code': 'INVALID_FILTER'})
                return
            empresa = params.get('cod_empresa_bi')
            if empresa not in rotas[url.path]:
                self.enviar(403, {'code': 'FORBIDDEN'})
                return
            base = rotas[url.path][empresa]
            if url.path == ROTA_GRAFO:
                from grafo_carteira import VALIDADE_GRAFO

                try:
                    resultado = base.obter(empresa)
                except RelatorioVencido:
                    self.enviar(503, {'code': 'DATA_UNAVAILABLE'})
                else:
                    self.enviar(200, resultado['dados'], origem=resultado['origem'],
                                versao=resultado['versao'], validade=VALIDADE_GRAFO)
                return
            recorte = (produtos_recentes.get(empresa)
                       if produtos_recentes is not None and url.path == ROTA_PRODUTOS and painel else None)
            if base is None and recorte is None:
                self.enviar(503, {'code': 'DATA_UNAVAILABLE'})
                return
            diagnostico_pronto = (diagnosticos is not None and url.path == ROTA_RESUMO
                                  and params.get('visao') == 'diagnostico' and 1 <= limit <= 500
                                  and not set(params) - {'cod_empresa_bi', 'cod_empresa', 'visao', 'limit', 'versao'})
            carteira_pronta = diagnosticos is not None and url.path == ROTA_RESUMO and params.get('visao') == 'clientes'
            leitura_pronta = diagnostico_pronto or (carteira_pronta and not params.keys() & RECORTE_CARTEIRA)
            limite_consulta = (consultas_retroativo if url.path == ROTA_ESTOQUE_RETROATIVO else
                               consultas_faturados if url.path == ROTA_PEDIDOS_FATURADOS else
                               consultas_resumo if url.path == ROTA_RESUMO and not leitura_pronta
                               else consultas)
            espera = 0.3 if url.path == ROTA_PEDIDOS_FATURADOS else 0
            if not limite_consulta.acquire(timeout=espera):
                self.enviar(503, {'code': 'DATA_UNAVAILABLE'})
                return
            try:
                start = perf_counter()
                resultado_recente = False
                if url.path == ROTA_PRODUTIVIDADE:
                    from produtividade.consulta import consultar as consultar_produtividade
                    filial = params.get('cod_empresa')
                    if filial not in ('2','3'):
                        raise ValueError('Informe uma filial da Chevrolet')
                    dados = consultar_produtividade(base, int(filial), params.get('data_ini'), params.get('data_fim'),
                        params.get('visao','resumo'), offset, limit, versao)
                    resultado = {'dados': dados, 'origem': datetime.fromisoformat(dados['origem_dados']), 'versao': dados['versao']}
                elif url.path == ROTA_ESTOQUE_RETROATIVO:
                    from estoque_retroativo_consulta import consultar as consultar_retroativo
                    filial = int(params['cod_empresa']) if 'cod_empresa' in params else None
                    resultado = consultar_retroativo(base, empresa, data(params.get('data_estoque')), filial)
                elif url.path == ROTA_DISTRIBUIDORES:
                    from distribuidores_estoque import MARCAS
                    from distribuidores_relatorio import consultar as consultar_distribuidores
                    opcoes = {nome: params.get(nome, padrao) for nome, padrao in (
                        ('transferencias', 'false'), ('pedidos_abertos', 'true'), ('imputar_transferencia_venda', 'false')
                    )}
                    if any(valor not in ('true', 'false') for valor in opcoes.values()):
                        raise ValueError('Opção de Distribuidores inválida')
                    formato = params.get('formato', 'registros')
                    if formato not in ('registros', 'compacto'):
                        raise ValueError('Formato de Distribuidores inválido')
                    marcas = tuple(params['marcas'].split(',')) if 'marcas' in params else MARCAS
                    chave = (base, 'distribuidores',
                             tuple(sorted((k,v) for k,v in params.items() if k not in ('versao', 'formato'))))
                    resultado = cache_distribuidores.obter(chave, lambda: consultar_distribuidores(
                        *base[:2], inicio, fim, marcas=marcas, operacao_de=int(params.get('operacao_de', '0')),
                        operacao_ate=int(params.get('operacao_ate', '99999')), instante=datetime.now(timezone.utc),
                        fontes_estoque=base[2:] or None,
                        **{nome: valor == 'true' for nome, valor in opcoes.items()}))
                    if versao and versao != resultado['versao']:
                        raise VersaoTrocada('Abra o relatório com as fontes atuais')
                    if formato == 'compacto':
                        registros = resultado['dados']
                        colunas = list(registros[0]) if registros else []
                        resultado = {**resultado, 'dados': {
                            'colunas': colunas, 'linhas': [list(registro.values()) for registro in registros],
                        }}
                elif url.path in (ROTA_DRE, ROTA_RESULTADO_DFC):
                    from dre_contabil import consultar as consultar_dre
                    filial = int(params['cod_empresa']) if 'cod_empresa' in params else None
                    resultado = consultar_dre(base, empresa, filial, inicio=inicio, fim=fim,
                                               somente_resultado=url.path == ROTA_RESULTADO_DFC)
                elif url.path == ROTA_PATRIMONIO_DFC:
                    from dre_contabil import consultar_patrimonio
                    filial = int(params['cod_empresa']) if 'cod_empresa' in params else None
                    resultado = consultar_patrimonio(base, empresa, filial, inicio=inicio, fim=fim)
                elif url.path == ROTA_PEDIDOS_ABERTOS:
                    from consulta_pedidos_abertos import totais_por_vendedor
                    filial = int(params['cod_empresa']) if 'cod_empresa' in params else None
                    resultado = totais_por_vendedor(base, empresa, filial, inicio, fim,
                        operacao_de=int(params.get('operacao_de', 0)), operacao_ate=int(params.get('operacao_ate', 99999)))
                elif url.path == ROTA_PEDIDOS_FATURADOS:
                    from consulta_pedidos_faturados import consultar
                    if 'cod_empresa' not in params:
                        raise ValueError('Informe a filial física dos pedidos faturados')
                    resultado = consultar(base, empresa, int(params['cod_empresa']), inicio=inicio, fim=fim,
                                          limite=limit, offset=offset, versao=versao, visao=params.get('visao', 'lista'),
                                          vendedores=json.loads(params.get('vendedores', '[]')),
                                          movimento=int(params['movimento']) if 'movimento' in params else None)
                elif url.path == ROTA_COMISSOES:
                    resultado = consultar_comissoes(base, empresa, inicio, fim, params)
                elif url.path == ROTA_RESUMO:
                    from resumo_financeiro import GATILHOS, VISOES_COBRANCA, consultar as consultar_resumo
                    filial = int(params['cod_empresa']) if 'cod_empresa' in params else None
                    visao = params.get('visao', 'resumo')
                    if diagnostico_pronto:
                        resultado = diagnosticos.obter(empresa, filial, versao=versao)
                    elif carteira_pronta:
                        if params.keys() - FILTROS_CARTEIRA:
                            raise ValueError('Filtro da carteira inválido')
                        resultado = diagnosticos.clientes(empresa, filial, versao=versao, limite=limit, offset=offset,
                            busca=params.get('busca', ''), classificacao=params.get('classificacao', 'TODOS'),
                            filial_recorte=int(params['filial_recorte']) if 'filial_recorte' in params else None,
                            situacao=params.get('status', 'todos'), atraso=params.get('atraso', 'todos'),
                            venc_inicio=data(params.get('venc_inicio')), venc_fim=data(params.get('venc_fim')),
                            ordem=params.get('ordem', 'totalAVencer'), direcao=params.get('direcao', 'desc'))
                    else:
                        if params.keys() & {'classificacao', 'atraso', 'filial_recorte'}:
                            raise ValueError('Filtro exclusivo da carteira')
                        if ((visao in VISOES_COBRANCA and params.keys() - FILTROS_COBRANCA)
                                or ('gatilhos' in params and visao != 'cobranca')):
                            raise ValueError('Filtro exclusivo da fila de cobranças')
                        resultado = consultar_resumo(*base, empresa, filial, inicio=inicio, fim=fim,
                            visao=visao, limite=limit, inicio_pagina=offset, versao=versao,
                            busca=params.get('busca', ''), status=params.get('status', 'todos'),
                            anos=params['anos'].split(',') if 'anos' in params else (),
                            meses=params['meses'].split(',') if 'meses' in params else (),
                            venc_inicio=data(params.get('venc_inicio')), venc_fim=data(params.get('venc_fim')),
                            ordem=params.get('ordem', 'documento'), direcao=params.get('direcao', 'desc'),
                            cliente=params.get('cliente', ''), gatilhos=(params['gatilhos'].split(',') if params['gatilhos'] else ())
                                if 'gatilhos' in params else GATILHOS)
                elif url.path == ROTA_ESTOQUE_ASSISTENTE:
                    from estoque_assistente import consultar as consultar_assistente
                    resultado = cache_assistente.obter((base, 'assistente'),
                        lambda: consultar_assistente(base, *fontes_giro))
                elif pagina_central:
                    from central_estoque import consultar_central, ler_filtros
                    filtros_central = ler_filtros(pares, empresa)
                    chave = (base, 'central', tuple(sorted((k, tuple(v)) for k, v in pares.items())))
                    resultado = cache_central.obter(chave, lambda: consultar_central(base, central, filtros_central))
                elif giro:
                    from giro_chevrolet import primeira_pagina
                    analise = filtros_giro.get('analise', False)
                    if analise and not fontes_giro:
                        raise RelatorioVencido('A análise do Giro ainda não está disponível')
                    if analise:
                        resultado = analisar_giro(cache_analise_giro, base, meses, filtros_giro, fontes_giro)
                    else:
                        resultado = cache_estoque.obter((base, 'giro', meses, params.get('recorte','')),
                            lambda: primeira_pagina(base, filtros=filtros_giro, meses=meses))
                elif url.path == ROTA_ESTOQUE:
                    from estoque_painel import consultar_visao_geral
                    marca, grupo, filial = (params.get(k, '') for k in ('marca', 'grupo', 'filial'))
                    cod_filial = int(params['cod_empresa']) if 'cod_empresa' in params else None
                    resultado = cache_estoque.obter((base, (meses, cod_filial), marca, grupo, filial),
                        lambda: consultar_visao_geral(base, meses, marca=marca, grupo=grupo, filial=filial, cod_filial=cod_filial))
                else:
                    try:
                        if base is None:
                            raise RelatorioVencido('A réplica ainda está carregando')
                        consultar = base.consultar_painel if painel else base.consultar
                        resultado = consultar(inicio, fim, offset, limit, versao=versao, **extra)
                    except RelatorioVencido:
                        if recorte is None:
                            raise
                        resultado = recorte.consultar_painel(inicio, fim, offset, limit, versao=versao, **extra)
                        resultado_recente = True
                elapsed = (perf_counter() - start) * 1000
            except ValueError:
                self.enviar(422, {'code': 'INVALID_FILTER'})
            except VersaoTrocada:
                self.enviar(409, {'code': 'VERSION_CHANGED'})
            except RelatorioVencido:
                self.enviar(503, {'code': 'DATA_UNAVAILABLE'})
            else:
                validade = VALIDADE
                if resultado_recente:
                    from produtos_recente import VALIDADE_RECENTE
                    validade = VALIDADE_RECENTE
                elif (url.path == ROTA_PEDIDOS_FATURADOS and params.get('visao') == 'clientes'
                        and resultado['dados'].get('atualizando') is True):
                    from preparar_carteira_historica import VALIDADE_EM_ATUALIZACAO
                    validade = VALIDADE_EM_ATUALIZACAO
                self.enviar(200, resultado['dados'] if url.path in (
                            ROTA_ESTOQUE, ROTA_ESTOQUE_ASSISTENTE, ROTA_ESTOQUE_RETROATIVO, ROTA_DISTRIBUIDORES, ROTA_PRODUTIVIDADE, ROTA_DRE,
                            ROTA_PEDIDOS_ABERTOS, ROTA_PEDIDOS_FATURADOS, ROTA_COMISSOES, ROTA_RESULTADO_DFC,
                            ROTA_PATRIMONIO_DFC, ROTA_RESUMO) else resultado,
                            origem=resultado['origem'], versao=resultado['versao'], tempo=elapsed,
                            validade=validade)
            finally:
                limite_consulta.release()

    return ThreadingHTTPServer(('127.0.0.1', porta), Consulta)


def main():
    import argparse
    from contextlib import ExitStack, closing
    import logging
    from pathlib import Path
    from os import getenv
    from historico import Historico

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--diretorio', type=Path, required=True)
    parser.add_argument('--token-file', type=Path, required=True)
    parser.add_argument('--porta', type=int, default=8328)
    parser.add_argument('--produtos-sql-credencial', type=Path,
                        help='Abre as bases de Produtos e ativa a atualização incremental')
    parser.add_argument('--produtos-porta-tunel', type=int)
    parser.add_argument('--somente-produtos', action='store_true')
    parser.add_argument('--estoque-diretorio', type=Path)
    parser.add_argument('--estoque-sql-credencial', type=Path)
    parser.add_argument('--estoque-porta-tunel', type=int)
    parser.add_argument('--estoque-central-diretorio', type=Path)
    parser.add_argument('--giro-compras-diretorio', type=Path)
    parser.add_argument('--somente-estoque', action='store_true')
    parser.add_argument('--somente-estoque-retroativo', action='store_true')
    parser.add_argument('--distribuidores-estoque', type=Path)
    parser.add_argument('--distribuidores-movimentos', type=Path)
    parser.add_argument('--distribuidores-fontes-estoque', nargs=2, type=Path, metavar=('CENTRAL', 'RETROATIVO'))
    parser.add_argument('--preparar-distribuidores', nargs=4, type=Path,
                        metavar=('DESTINO', 'CENTRAL', 'ESTOQUE', 'TITULOS'))
    parser.add_argument('--somente-dre', action='store_true')
    parser.add_argument('--comissoes-pedidos-diretorio', type=Path)
    parser.add_argument('--resumo-pedidos-diretorio', type=Path)
    parser.add_argument('--somente-pedidos-abertos', action='store_true')
    parser.add_argument('--somente-pedidos-faturados', action='store_true')
    parser.add_argument('--somente-produtividade', action='store_true')
    options = parser.parse_args()
    if options.preparar_distribuidores and not (options.somente_produtos and options.produtos_sql_credencial):
        parser.error('O preparo de Distribuidores usa o serviço de Produtos')
    if options.distribuidores_estoque or options.distribuidores_movimentos:
        if not (options.distribuidores_estoque and options.distribuidores_movimentos):
            parser.error('Informe as duas fontes preparadas de Distribuidores')
        fontes = (options.distribuidores_estoque, options.distribuidores_movimentos,
                  *(options.distribuidores_fontes_estoque or ()))
        with servidor({}, options.token_file.read_text(encoding='ascii').strip(), options.porta,
                      distribuidores=fontes) as api:
            api.serve_forever()
        return
    if options.resumo_pedidos_diretorio:
        from resumo_vigente import DiagnosticosVigentes

        fontes = (options.diretorio, options.resumo_pedidos_diretorio)
        with (DiagnosticosVigentes(*fontes, preparar_carteira=True) as diagnosticos,
              servidor({}, options.token_file.read_text(encoding='ascii').strip(), options.porta,
                       resumo=fontes, diagnosticos=diagnosticos) as api):
            api.serve_forever()
        return
    if options.comissoes_pedidos_diretorio:
        with servidor({}, options.token_file.read_text(encoding='ascii').strip(), options.porta,
                      comissoes=(options.diretorio, options.comissoes_pedidos_diretorio)) as api:
            api.serve_forever()
        return
    if options.somente_pedidos_abertos:
        with servidor({}, options.token_file.read_text(encoding='ascii').strip(), options.porta,
                      pedidos_abertos=options.diretorio) as api:
            api.serve_forever()
        return
    if options.somente_pedidos_faturados:
        with servidor({}, options.token_file.read_text(encoding='ascii').strip(), options.porta,
                      pedidos_faturados=options.diretorio) as api:
            api.serve_forever()
        return
    if options.somente_dre:
        with servidor({}, options.token_file.read_text(encoding='ascii').strip(), options.porta,
                      dre=options.diretorio) as api:
            api.serve_forever()
        return
    if options.somente_estoque_retroativo:
        with servidor({}, options.token_file.read_text(encoding='ascii').strip(), options.porta,
                      retroativo=options.diretorio) as api:
            api.serve_forever()
        return
    if options.somente_produtividade:
        with servidor({}, options.token_file.read_text(encoding='ascii').strip(), options.porta,
                      produtividade=options.diretorio) as api:
            api.serve_forever()
        return
    if options.somente_produtos and not options.produtos_sql_credencial:
        parser.error('--somente-produtos exige --produtos-sql-credencial')
    if bool(options.estoque_diretorio) != bool(options.estoque_sql_credencial):
        parser.error('Estoque exige diretório e credencial SQL')
    if options.somente_estoque and (not options.estoque_diretorio or options.somente_produtos):
        parser.error('--somente-estoque exige a configuração de estoque')
    if options.estoque_central_diretorio and not options.estoque_diretorio:
        parser.error('Central exige a réplica de movimentos de estoque')
    if options.giro_compras_diretorio and not options.estoque_central_diretorio:
        parser.error('A análise do Giro exige o catálogo da Central')
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    with ExitStack() as cleanup:
        bases = {} if options.somente_produtos or options.somente_estoque else {
            empresa: cleanup.enter_context(closing(Historico(options.diretorio, empresa, filial)))
            for empresa, filial in FILIAIS.items()
        }
        produtos = produtos_recentes = None
        grafo = None
        if options.produtos_sql_credencial:
            from grafo_carteira import atualizar_grafo
            from produtos import Produtos
            from sincronizar_produtos import executar_atualizacoes

            produtos = dict.fromkeys(FILIAIS)

            def abrir_base(empresa):
                return Produtos.abrir_se_confirmado(options.diretorio, empresa)

            cleanup.enter_context(executar_atualizacoes(produtos, options.produtos_sql_credencial,
                                                        porta_tunel=options.produtos_porta_tunel,
                                                        abrir_base=abrir_base))
            grafo = cleanup.enter_context(atualizar_grafo(produtos, options.produtos_sql_credencial,
                                                         options.produtos_porta_tunel))
            pasta_recente = getenv('PELEGRINI_PRODUTOS_RECENTE_DIR')
            if pasta_recente:
                from produtos_recente import carregar_mes
                produtos_recentes = cleanup.enter_context(carregar_mes(Path(pasta_recente), produtos,
                                                                        options.produtos_sql_credencial,
                                                                        options.produtos_porta_tunel))
            if options.preparar_distribuidores:
                from distribuidores_atualizacao import atualizar_distribuidores

                cleanup.enter_context(atualizar_distribuidores(produtos, *options.preparar_distribuidores))
        estoque = None
        cache_estoque = CacheEstoque()
        cache_analise_giro = CacheEstoque(simultaneas=1)
        if options.estoque_diretorio:
            from sincronizar_estoque_movimentos import executar_atualizacoes_estoque
            from estoque_painel import consultar_visao_geral

            def preparar_abertura(base):
                from estoque_rsys import ESCOPOS
                principal = ESCOPOS[base.empresa].filiais[0]
                cache_estoque.obter((base, (0, principal), '', '', ''),
                    lambda: consultar_visao_geral(base, 0, cod_filial=principal), renovar=True)
                if base.empresa == '1004' and options.giro_compras_diretorio:
                    analisar_giro(cache_analise_giro, base, 0, {'analise': True, 'limite': 1},
                        (options.estoque_central_diretorio, options.giro_compras_diretorio), renovar=True)

            estoque = dict.fromkeys(FILIAIS)
            cleanup.enter_context(executar_atualizacoes_estoque(estoque, options.estoque_diretorio,
                options.estoque_sql_credencial, porta_tunel=options.estoque_porta_tunel,
                preparar_abertura=preparar_abertura))
        exportacoes_receita = None
        if produtos is not None:
            pasta_exportacoes = cleanup.enter_context(TemporaryDirectory(prefix='exportacoes-receita.', dir=options.diretorio))
            exportacoes_receita = ExportacoesReceita(pasta_exportacoes)
        with servidor(bases, options.token_file.read_text(encoding='ascii').strip(), options.porta,
                      produtos=produtos, estoque=estoque, cache_estoque=cache_estoque, grafo=grafo,
                      produtos_recentes=produtos_recentes,
                      central=options.estoque_central_diretorio, exportacoes_receita=exportacoes_receita,
                      giro_compras=options.giro_compras_diretorio, cache_analise_giro=cache_analise_giro) as api:
            api.serve_forever()


if __name__ == '__main__':
    main()
