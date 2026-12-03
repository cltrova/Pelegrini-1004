"""Rota de Oficinas para instalações onde o RSYS fornece o histórico por HTTP."""
import logging
import os
import re
from contextlib import closing
from datetime import date
from http.client import HTTPConnection, HTTPException as HTTPClientError
from time import monotonic
from typing import Annotated, Literal
from urllib.parse import urlencode

from fastapi import Cookie, FastAPI, Header, HTTPException, Query
from pydantic import BaseModel, Field, StrictInt, ValidationError

from oficinas import (FiltroSituacao, PaginaCadastroOficinas, PaginaOficinas, carregar_catalogo, catalogo_cobre,
                      pagina_busca_oficinas, pagina_oficinas)


HISTORICO_LIMITE = 100
HISTORICO_TIMEOUT = 22
VISITAS_API_PORT = int(os.getenv("VISITAS_API_PORT", "15005"))
# Uma página pode conter os textos de avaliação de todos os relatórios.
HISTORICO_MAX_BYTES = 24 * 1024 * 1024
COOKIE_VISITAS = "pelegrini_visitas"
Empresa = Literal["1004", "10041"]
Filial = Literal["chevrolet", "transmissao"]
Escopo = Literal["gerencia", "meus"]
app = FastAPI(title="Pelegrini — Oficinas", docs_url=None, redoc_url=None, openapi_url=None)
logger = logging.getLogger(__name__)


class RelatorioHistorico(BaseModel):
    id: int = Field(gt=0)
    cnpj: str
    nome_cliente: str
    cidade: str
    data_visita: date
    cod_empresa_bi: Empresa
    filial_id: Filial


class PaginaHistorico(BaseModel):
    relatorios: list[RelatorioHistorico] = Field(max_length=HISTORICO_LIMITE)
    total: StrictInt = Field(ge=0)


class FilialSessao(BaseModel):
    cod_empresa_bi: Empresa
    filial_id: Filial


class SessaoVisitas(BaseModel):
    perfil: Literal["visitador", "gerencial"]
    filiais: list[FilialSessao]
    troca_senha_pendente: bool


class HistoricoInconsistente(Exception):
    pass


@app.middleware("http")
async def resposta_privada(request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["Vary"] = "Authorization, Cookie"
    return response


def consultar_rsys(caminho: str, credencial: dict[str, str], prazo: float, max_bytes: int) -> bytes:
    restante = prazo - monotonic()
    if restante <= 0:
        raise TimeoutError
    with closing(HTTPConnection("127.0.0.1", VISITAS_API_PORT, timeout=min(10, restante))) as conexao:
        conexao.request("GET", caminho, headers={**credencial, "Accept": "application/json"})
        resposta = conexao.getresponse()
        if resposta.status == 401:
            raise HTTPException(401, "Autenticação obrigatória.")
        if resposta.status == 403:
            raise HTTPException(403, "Acesso à filial ou aos relatórios de visitas não autorizado.")
        if resposta.status != 200:
            raise HTTPClientError(f"API de Visitas respondeu HTTP {resposta.status}.")
        corpo = resposta.read(max_bytes + 1)
    if len(corpo) > max_bytes or monotonic() > prazo:
        raise HTTPClientError("Resposta da API de Visitas excedeu o limite.")
    return corpo


def consultar_pagina(empresa: Empresa, filial: Filial, credencial: str, offset: int, prazo: float,
                     escopo: Escopo = "gerencia") -> PaginaHistorico:
    consulta = urlencode({"escopo": escopo, "cod_empresa_bi": empresa, "filial_id": filial,
                         "offset": offset, "limit": HISTORICO_LIMITE})
    headers = {"Authorization": credencial} if escopo == "gerencia" else {"Cookie": f"{COOKIE_VISITAS}={credencial}"}
    corpo = consultar_rsys(f"/operacional/visitas/relatorios?{consulta}", headers, prazo, HISTORICO_MAX_BYTES)
    return PaginaHistorico.model_validate_json(corpo)


def verificar_sessao_visitador(empresa: Empresa, filial: Filial, token: str, prazo: float):
    corpo = consultar_rsys("/operacional/visitas/sessao", {"Cookie": f"{COOKIE_VISITAS}={token}"}, prazo, 16 * 1024)
    sessao = SessaoVisitas.model_validate_json(corpo)
    if sessao.perfil != "visitador" or sessao.troca_senha_pendente:
        raise HTTPException(403, "Use uma sessão ativa de visitador para buscar oficinas.")
    autorizada = "10041" if filial == "chevrolet" else "1004"
    if (filial == "transmissao" and empresa != autorizada
            or FilialSessao(cod_empresa_bi=autorizada, filial_id=filial) not in sessao.filiais):
        raise HTTPException(403, "Acesso à filial selecionada não autorizado.")


def carregar_historico(empresa: Empresa, filial: Filial, credencial: str, prazo: float, escopo: Escopo):
    primeira = consultar_pagina(empresa, filial, credencial, 0, prazo, escopo)
    empresas = {"1004", "10041"} if filial == "chevrolet" else {empresa}
    rows = []
    ids = set()
    anterior = None
    for offset in range(0, max(primeira.total, 1), HISTORICO_LIMITE):
        pagina = consultar_pagina(empresa, filial, credencial, offset, prazo, escopo) if offset else primeira
        if pagina.total != primeira.total or len(pagina.relatorios) != min(HISTORICO_LIMITE, primeira.total - offset):
            raise HistoricoInconsistente
        for relatorio in pagina.relatorios:
            ordem = (relatorio.data_visita, relatorio.id)
            if relatorio.id in ids or (anterior is not None and ordem >= anterior):
                raise HistoricoInconsistente
            anterior = ordem
            ids.add(relatorio.id)
            if relatorio.filial_id == filial and relatorio.cod_empresa_bi in empresas:
                rows.append((relatorio.id, relatorio.cnpj, relatorio.nome_cliente, relatorio.cidade, relatorio.data_visita))
            elif escopo == "gerencia":
                raise HistoricoInconsistente
    return rows


def historico_consistente(empresa: Empresa, filial: Filial, credencial: str, prazo: float, escopo: Escopo):
    try:
        return carregar_historico(empresa, filial, credencial, prazo, escopo)
    except HistoricoInconsistente:
        # Uma nova visita pode alterar as páginas durante a consulta.
        return carregar_historico(empresa, filial, credencial, prazo, escopo)


def catalogo_da_regiao(uf, cidade):
    try:
        catalogo = carregar_catalogo()
    except (OSError, ValueError):
        logger.error("Catálogo de oficinas indisponível.")
        raise HTTPException(503, "Não foi possível carregar o catálogo de oficinas.") from None
    if not catalogo_cobre(catalogo, uf, cidade):
        raise HTTPException(422, f"O catálogo de oficinas cobre {catalogo['cidade']} - {catalogo['uf']}.")
    return catalogo


@app.get("/operacional/visitas/oficinas", response_model=PaginaOficinas)
def listar_oficinas(
    cod_empresa_bi: Empresa,
    filial_id: Filial,
    authorization: Annotated[str | None, Header()] = None,
    uf: Annotated[str | None, Query(max_length=2)] = None,
    cidade: Annotated[str | None, Query(max_length=200)] = None,
    bairro: Annotated[str, Query(max_length=200)] = "",
    busca: Annotated[str, Query(max_length=200)] = "",
    status: FiltroSituacao = "todas",
    offset: Annotated[int, Query(ge=0, le=2147483647)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
):
    if not authorization:
        raise HTTPException(401, "Autenticação obrigatória.")

    try:
        rows = historico_consistente(cod_empresa_bi, filial_id, authorization, monotonic() + HISTORICO_TIMEOUT, "gerencia")
    except (OSError, HTTPClientError, ValidationError, HistoricoInconsistente):
        logger.warning("Histórico de Visitas indisponível para a consulta de Oficinas.")
        raise HTTPException(503, "Não foi possível consultar o histórico das oficinas.") from None

    return pagina_oficinas(catalogo_da_regiao(uf, cidade), rows, busca, status, offset, limit, bairro=bairro)


@app.get("/operacional/visitas/oficinas/busca", response_model=PaginaCadastroOficinas)
def buscar_oficinas(
    cod_empresa_bi: Empresa,
    filial_id: Filial,
    token: Annotated[str | None, Cookie(alias=COOKIE_VISITAS)] = None,
    uf: Annotated[str | None, Query(max_length=2)] = None,
    cidade: Annotated[str | None, Query(max_length=200)] = None,
    bairro: Annotated[str, Query(max_length=200)] = "",
    busca: Annotated[str, Query(max_length=200)] = "",
    offset: Annotated[int, Query(ge=0, le=2147483647)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
):
    if not token or not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        raise HTTPException(401, "Autenticação obrigatória.")
    prazo = monotonic() + HISTORICO_TIMEOUT
    try:
        verificar_sessao_visitador(cod_empresa_bi, filial_id, token, prazo)
        catalogo = catalogo_da_regiao(uf, cidade)
        rows = historico_consistente(cod_empresa_bi, filial_id, token, prazo, "meus")
    except (OSError, HTTPClientError, ValidationError, HistoricoInconsistente):
        logger.warning("Consulta do visitador indisponível na API de Visitas.")
        raise HTTPException(503, "Não foi possível consultar as oficinas.") from None
    return pagina_busca_oficinas(catalogo, rows, busca, offset, limit, bairro=bairro)
