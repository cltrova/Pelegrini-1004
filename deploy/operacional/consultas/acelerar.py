"""Extensão da API R18. A autorização HTTP permanece nos handlers originais."""
import calendar as _calendar19
import logging as _logging19
import threading as _thread19
import time as _time19
from datetime import date as _date19, datetime as _datetime19, timedelta as _delta19, timezone as _tz19
from starlette.requests import Request as _Request19
from starlette.responses import Response as _Response19

_stock19_original = _r7_response
_daily19_original = _pd_daily
_get19_original = _r7_cache_get
_put19_original = _r7_cache_put
_fetch19_original = _overview_fetch
_pd_r18_sql = EVENTOS_R19
# Apenas sentenças substituídas por conjuntos vazios na R18.
_empty19 = frozenset(_PD_SQL[k].replace('%s', '?') for k in
                     ('separacao', 'conferencia_status', 'conferencia_leituras', 'relatorio33_guarda')
                     if _PD_SQL[k].strip().upper().startswith('SELECT TOP 0 '))
_local19 = _thread19.local()
_lock19 = _thread19.Lock()
_ready19 = {}
_running19 = {}
_stop19 = _thread19.Event()
_worker19 = None
_log19 = _logging19.getLogger(__name__)
_page19 = 'cod_empresa_bi=10041&formato=pagina&pagina=1&tamanho_pagina=50&ordem=grupo_marca_produto'
_pairs19 = sorted(part.split('=', 1) for part in _page19.split('&'))


def _overview_fetch(bi, sql, params=()):
    if bi == 10041 and sql in _empty19:
        return []
    return _fetch19_original(bi, sql, params)


def _r7_cache_get(key):
    if getattr(_local19, 'fresh', False):
        return None
    return _get19_original(key)


def _r7_cache_put(key, value):
    if not getattr(_local19, 'fresh', False):
        return _put19_original(key, value)


def _month19():
    today = _datetime19.now(_tz19(_delta19(hours=-3))).date()
    return today.replace(day=1), today.replace(day=_calendar19.monthrange(today.year, today.month)[1])


def _calculate19(key):
    response = _Response19()
    _local19.fresh = True
    try:
        if key[0] == 'central':
            # Ambas as listas de opções da R18 têm um TTL próprio de dez minutos.
            with _R11_OPTIONS_LOCK:
                _R11_OPTIONS_CACHE.pop(10041, None)
            with _R15_OPTIONS_LOCK:
                _R15_OPTIONS_CACHE.pop((10041, ()), None)
            request = _Request19({'type': 'http', 'query_string': _page19.encode('ascii')})
            report = _stock19_original(request, response, 10041, 'stock')
        else:
            report = _daily19_original(response, key[1], key[2], 10041, None)
        return dict(report), dict(response.headers)
    finally:
        _local19.fresh = False


def _get_report19(key, refresh=False):
    # No máximo duas respostas pequenas. Uma única leitura por chave mesmo na primeira abertura.
    with _lock19:
        now = _time19.monotonic()
        entry = _ready19.get(key)
        if entry and now - entry[0] < (36 if refresh else 60):
            return entry
        event = _running19.get(key)
        owner = event is None
        if owner:
            event = _running19[key] = _thread19.Event()
    if not owner:
        if not event.wait(24):
            raise _R6Error(503, 'Consulta em preparação')
        with _lock19:
            entry = _ready19.get(key)
            if entry and _time19.monotonic() - entry[0] < 60:
                return entry
        raise _R6Error(503, 'Consulta atual indisponível')
    try:
        start = _time19.monotonic()
        origin = _datetime19.now(_tz19.utc).isoformat()
        report, headers = _calculate19(key)
        if _time19.monotonic() - start >= 60:
            raise _R6Error(503, 'Consulta excedeu a validade da origem')
        report['origem_dados'] = origin
        entry = (start, report, headers)
        with _lock19:
            for old in list(_ready19):
                if old[0] == key[0] and old != key:
                    del _ready19[old]
            _ready19[key] = entry
        return entry
    finally:
        with _lock19:
            _running19.pop(key, None)
            event.set()


def _emit19(key, response):
    _, payload, headers = _get_report19(key)
    for name, value in headers.items():
        if name.lower() in ('vary', 'x-estoque-release', 'x-estoque-consulta-em'):
            response.headers[name] = value
    response.headers['Cache-Control'] = 'private, no-store'
    response.headers['X-Data-As-Of'] = payload['origem_dados']
    return payload


def _pd_daily(response, data_ini, data_fim, cod_empresa_bi, cod_empresa=None):
    if cod_empresa_bi == 10041 and cod_empresa is None and (data_ini, data_fim) == _month19():
        return _emit19(('produtividade', data_ini, data_fim), response)
    return _daily19_original(response, data_ini, data_fim, cod_empresa_bi, cod_empresa)


def _r7_response(request, response, bi, kind, dates=(), cod_empresa=None, detailed=False):
    if (bi == 10041 and kind == 'stock' and not dates and cod_empresa is None and not detailed
            and sorted([k, v] for k, v in request.query_params.multi_items()) == _pairs19):
        return _emit19(('central',), response)
    return _stock19_original(request, response, bi, kind, dates, cod_empresa, detailed)


def _refresh19():
    while not _stop19.is_set():
        for key in [('central',), ('produtividade', *_month19())]:
            if _stop19.is_set():
                return
            try:
                _get_report19(key, refresh=True)
            except Exception:
                _log19.warning('Falha ao preparar %s da Chevrolet', key[0])
        _stop19.wait(4)


def _start19():
    global _worker19
    if _worker19 is None or not _worker19.is_alive():
        _stop19.clear()
        _worker19 = _thread19.Thread(target=_refresh19, name='consultas-chevrolet', daemon=True)
        _worker19.start()


router.add_event_handler('startup', _start19)
router.add_event_handler('shutdown', _stop19.set)

# A definição é conferida no próprio banco antes da substituição. Com outra versão
# da view usamos a consulta integral da R18.
import hashlib as _hash19
_builder19_original = _r7_build_sql


def _r7_build_sql(kind, bi, filters, page, page_size, mode, dates):
    sql, params = _builder19_original(kind, bi, filters, page, page_size, mode, dates)
    if not (getattr(_local19, 'fresh', False) and bi == 10041 and kind == 'stock'
            and page == 1 and mode == 'pagina' and 'SELECT COUNT_BIG(1) total_registros' in sql):
        return sql, params
    definition = _fetch19_original(bi, "SELECT OBJECT_DEFINITION(OBJECT_ID('dbo.ViewCustosProduto')) AS definicao", ())
    if not definition or _hash19.sha256((definition[0]['definicao'] or '').replace('\r\n', '\n').encode()).hexdigest() != '0cc421d768c021cd9325c2ad274daadc92262e981a40d773429adbc0d74cf375':
        return sql, params
    prefix, rest = sql.split('SELECT COUNT_BIG(1) total_registros', 1)
    view = 'LEFT JOIN dbo.ViewCustosProduto VC ON VC.Codigo=P.Codigo AND VC.Empresa=E.Codigo AND VC.FlagPrincipal=1'
    if prefix.count(view) != 1 or '__r8_rownum' in rest:
        return sql, params
    # Na primeira etapa só precisamos do custo médio. Preserva a multiplicidade
    # das listas principais e usa o mesmo EstoqueProduto que a view.
    prefix = prefix.replace(view, '''LEFT JOIN (
        SELECT E2.Codigo, I.CodProduto, I.FlagPrincipal
        FROM dbo.Empresas E2 JOIN dbo.ItemListaPreco I ON I.Empresa=E2.EmpresaListaPreco AND I.FlagPrincipal=1
        LEFT JOIN dbo.ParamControle PC ON PC.Empresa=E2.EmpresaEstoque
        LEFT JOIN dbo.Moedas MO ON MO.Codigo=I.CodMoeda
        WHERE E2.Codigo=E2.EmpresaEstoque AND E2.Codigo IN (2,3)
        ) I ON I.Codigo=E.Codigo AND I.CodProduto=P.Codigo''')
    prefix = prefix.replace('ISNULL(VC.ValorCustoMedio,0)', 'CASE WHEN I.FlagPrincipal=1 THEN ISNULL(EP.ValorCustoMed,0) ELSE 0 END')
    prefix = prefix.replace('ROW_NUMBER() OVER (ORDER BY P.Codigo ASC, E.Codigo ASC) AS __r8_rownum,', '')
    return prefix + 'SELECT COUNT_BIG(1) total_registros' + rest, params

_PD_RELEASE = 'pelegrini-produtividade-chevrolet-20261130-r19'
