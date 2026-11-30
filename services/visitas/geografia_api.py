"""API de Geografia com escopo e projeções distintos para Comercial e vendedor."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

from auth import PortalBearer, chave_filial, portal_account, portal_gerencia, portal_roles
from geografia_calc import GeoAnalysis, seller_geography
from geografia_rsys import EMPRESAS, FonteGeografiaIndisponivel, data_iso, ler_snapshot

router = APIRouter(prefix="/api/geografia")
GeoCompany = Literal["1004", "10041"]
GeoKind = Literal["clientes", "vendas", "oportunidades"]
GeoKey = Annotated[str, StringConstraints(min_length=1, max_length=160, strip_whitespace=True)]
Selecao = Annotated[list[GeoKey], Field(max_length=600)]
SORT_FIELDS = {"", "nome", "cidade", "uf", "pais", "venda", "data", "documento", "tipo", "ultimaCompra", "diasSemCompra", "situacao"}


def agora_sp():
    return datetime.now(ZoneInfo("America/Sao_Paulo")).date()


class GeoFilters(BaseModel):
    model_config = ConfigDict(extra="forbid")
    start: str | None
    end: str
    level: Literal["regiao", "uf", "cidade", "pais"] = "regiao"
    metric: Literal["venda", "compradores", "carteira", "inativos"] = "venda"
    countries: Selecao = Field(default_factory=list)
    regions: Selecao = Field(default_factory=list)
    states: Selecao = Field(default_factory=list)
    cities: Selecao = Field(default_factory=list)
    clients: Selecao = Field(default_factory=list)
    salespeople: Selecao = Field(default_factory=list)
    owners: Selecao = Field(default_factory=list)
    sellerType: Literal["all", "internal", "external"] = "all"
    ownerType: Literal["all", "internal", "external"] = "all"
    sellerStatus: Literal["all", "active", "inactive"] = "all"
    ownerStatus: Literal["all", "active", "inactive"] = "all"

    @model_validator(mode="after")
    def periodo_coerente(self):
        if not data_iso(self.end) or not date(1900, 1, 1) <= date.fromisoformat(self.end) <= agora_sp():
            raise ValueError("Informe uma data final válida até hoje.")
        if self.start is not None and (not data_iso(self.start) or not "1900-01-01" <= self.start <= self.end):
            raise ValueError("A data inicial deve ser anterior ou igual à data final.")
        return self


class Consulta(BaseModel):
    model_config = ConfigDict(extra="forbid")
    empresa: GeoCompany
    filters: GeoFilters


class Resumo(Consulta):
    locality: GeoKey | None = None


class Registros(Consulta):
    kind: GeoKind
    page: int = Field(default=1, ge=1, le=100000)
    search: str = Field(default="", max_length=160)
    sort: str = ""
    descending: bool = False
    locality: GeoKey | None = None
    opportunity: Literal["semCompra", "inativos90", "inativos180"] | None = None

    @field_validator("sort")
    @classmethod
    def coluna_valida(cls, value):
        if value not in SORT_FIELDS:
            raise ValueError("Coluna de ordenação inválida.")
        return value


def empresas_geografia(credentials: PortalBearer, *, gerencial):
    if not credentials:
        raise HTTPException(401, "Sessão do portal obrigatória.")
    token = credentials.credentials
    user_id, _ = portal_account(token)
    perfis = set(portal_roles(user_id, token))
    if gerencial and "master" in perfis:
        return EMPRESAS
    if gerencial and "gerencial" not in perfis:
        raise HTTPException(403, "A Geografia gerencial exige perfil Gerencial ou Master.")
    if not gerencial and ("vendedor" not in perfis or perfis & {"master", "gerencial"}):
        raise HTTPException(403, "Esta consulta de Geografia é exclusiva do perfil Vendedor.")
    empresa, filiais, _ = portal_gerencia(user_id, token)
    permitidas = {chave_filial(empresa, filial) for filial in filiais}
    resultado = tuple(codigo for codigo in EMPRESAS if codigo in permitidas)
    if not resultado:
        raise HTTPException(403, "Seu usuário não possui empresa liberada para a Geografia.")
    return resultado


def empresas_gerencia(credentials: PortalBearer):
    return empresas_geografia(credentials, gerencial=True)


def empresas_vendedor(credentials: PortalBearer):
    return empresas_geografia(credentials, gerencial=False)


Gerencia = Annotated[tuple[str, ...], Depends(empresas_gerencia)]
Vendedor = Annotated[tuple[str, ...], Depends(empresas_vendedor)]


def snapshot(empresa, fim):
    try:
        return ler_snapshot(empresa, fim)
    except FonteGeografiaIndisponivel as error:
        raise HTTPException(503, str(error)) from None


def recorte(consulta, empresas, *, locality=None):
    if consulta.empresa not in empresas:
        raise HTTPException(403, "Seu usuário não possui acesso à empresa consultada.")
    return GeoAnalysis(snapshot(consulta.empresa, consulta.filters.end), consulta.filters.model_dump(), locality=locality)


@router.post("/gerencial/resumo")
def resumo(consulta: Resumo, empresas: Gerencia):
    return recorte(consulta, empresas, locality=consulta.locality).summary()


@router.post("/gerencial/serie")
def serie(consulta: Consulta, empresas: Gerencia):
    return recorte(consulta, empresas).series()


@router.post("/gerencial/opcoes")
def opcoes(consulta: Consulta, empresas: Gerencia):
    return recorte(consulta, empresas).options()


def filtrar_registros(consulta, empresas, page_size):
    return recorte(consulta, empresas).records(
        consulta.kind, search=consulta.search, sort=consulta.sort, descending=consulta.descending,
        page=consulta.page, page_size=page_size, locality=consulta.locality, opportunity=consulta.opportunity,
    )


@router.post("/gerencial/registros")
def registros(consulta: Registros, empresas: Gerencia):
    return filtrar_registros(consulta, empresas, 50)


@router.post("/gerencial/exportacao")
def exportacao(consulta: Registros, empresas: Gerencia):
    return filtrar_registros(consulta, empresas, None)


def cadastrar_carteira_vendedor(empresas, fim):
    def ler(empresa):
        return snapshot(empresa, fim)

    if len(empresas) == 1:
        fontes = [ler(empresas[0])]
    else:
        with ThreadPoolExecutor(max_workers=len(empresas)) as executor:
            fontes = list(executor.map(ler, empresas))

    clientes = {}
    movimentos = []
    for fonte in fontes:
        cobertura = fonte["cobertura"]
        if not (cobertura.get("historico_completo") and cobertura.get("cadastro_completo") and cobertura.get("completa")
                and (cobertura.get("fim") or "") >= fim and cobertura.get("cidades") is None):
            raise HTTPException(503, "A cobertura fiscal ou cadastral da carteira ainda não está completa.")
        movimentos.extend(fonte["movimentos"])
        for cliente in fonte["clientes"]:
            anterior = clientes.get(cliente["id"])
            if not anterior or (cliente.get("atualizadoEm") or "") > (anterior.get("atualizadoEm") or ""):
                clientes[cliente["id"]] = cliente
    return {"clientes": list(clientes.values()), "movimentos": movimentos, "municipios": fontes[0]["municipios"]}


def projetar_vendedor(result):
    def contagens(rows):
        return [{"key": item["key"], "label": item["label"], "value": item["value"]} for item in rows]

    return {
        "total": result["total"],
        "states": contagens(result["states"]),
        "cities": contagens(result["cities"]),
        "cityMap": contagens(result.get("cityMap", result["cities"])),
        "cityTotal": result["cityTotal"],
        "items": [{"id": item["id"], "nome": item["nome"]} for item in result["items"]],
    }


@router.get("/vendedor")
def consultar_vendedor(
    empresas: Vendedor,
    uf: Annotated[str | None, Query(pattern=r"^[A-Z]{2}$")] = None,
    cidade: Annotated[str | None, Query(max_length=160)] = None,
    page: Annotated[int, Query(ge=1, le=100000)] = 1,
    search: Annotated[str, Query(max_length=160)] = "",
):
    if cidade and not uf:
        raise HTTPException(422, "Selecione a UF da cidade.")
    fim = agora_sp().isoformat()
    base = cadastrar_carteira_vendedor(empresas, fim)
    return projetar_vendedor(seller_geography(base, uf=uf, cidade=cidade, page=page, search=search))
