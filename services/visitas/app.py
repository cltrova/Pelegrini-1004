"""API de relatórios de visitas com contas internas no SQL Server."""
import json
import logging
import sqlite3
from contextlib import closing
from datetime import date
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Path, Query
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

from auth import Empresa, Filial, Identity, chave_filial, identity, router
from database import DatabaseError, connect
from exclusoes import filtrar_excluidos, registrar_exclusao
from oficinas import FiltroSituacao, PaginaOficinas, carregar_catalogo, catalogo_cobre, pagina_oficinas
from geografia_api import router as geografia_router
from visitadores import router as visitadores_router

app = FastAPI(title="Pelegrini — Relatórios de visitas")
app.include_router(router)
app.include_router(visitadores_router)
app.include_router(geografia_router)
Texto = Annotated[str, StringConstraints(max_length=200)]
Avaliacao = tuple[Annotated[str, StringConstraints(max_length=3000)], ...]
ITENS = {"Atendimento", "Entrega", "Preço", "Prazo"}


class Visita(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    cod_empresa_bi: Empresa
    filial_id: Filial
    nome_cliente: Annotated[str, StringConstraints(min_length=1, max_length=200)]
    data_visita: date
    cnpj: str = Field(max_length=24)
    cidade: Texto
    cep: Annotated[str, StringConstraints(max_length=9)] = ""
    logradouro: Texto = ""
    numero: Texto = ""
    complemento: Texto = ""
    bairro: Texto = ""
    segmento: Texto
    diesel: Texto
    responsaveis_compras: Texto
    funcao: Texto
    avaliacoes: dict[str, Avaliacao]

    @field_validator("data_visita", mode="before")
    @classmethod
    def data_calendario(cls, value):
        if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
            raise ValueError("Use AAAA-MM-DD.")
        return value

    @field_validator("avaliacoes")
    @classmethod
    def quatro_itens(cls, value):
        if value.keys() != ITENS or any(len(values) != 3 for values in value.values()):
            raise ValueError("Preencha os três textos de Atendimento, Entrega, Preço e Prazo.")
        return value


class Relatorio(Visita):
    id: str
    visitador_nome: str


class Pagina(BaseModel):
    relatorios: list[Relatorio]
    total: int


class Gravado(BaseModel):
    id: str


@app.exception_handler(RequestValidationError)
async def invalid_request(_request, error):
    return JSONResponse(
        status_code=422,
        content={"detail": [{"loc": item["loc"], "msg": item["msg"]} for item in error.errors()]},
    )


@app.middleware("http")
async def prevent_cache(request, call_next):
    if (request.method in ("POST", "DELETE")
            and request.headers.get("sec-fetch-site") in ("same-site", "cross-site")):
        response = JSONResponse(status_code=403, content={"detail": "Origem da requisição não autorizada."})
    else:
        response = await call_next(request)
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["Vary"] = "Cookie, Authorization"
    return response


CurrentUser = Annotated[Identity, Depends(identity)]


def check_branch(user, company, branch):
    key = chave_filial(company, branch)
    if not key or branch not in user.branches or chave_filial(user.company, branch) != key:
        raise HTTPException(403, "Acesso à empresa ou filial não autorizado.")


def filtro_gerencia(user: Identity, company: Empresa | None, branch: Filial | None) -> tuple[list[str], list[str]]:
    if "gerencial" not in user.roles or not user.commercial:
        raise HTTPException(403, "Perfil gerencial obrigatório.")
    if not company or not branch:
        raise HTTPException(422, "Informe cod_empresa_bi e filial_id.")
    check_branch(user, company, branch)
    if branch == "chevrolet":
        return ["filial_id = %s", "cod_empresa_bi IN ('1004', '10041')"], [branch]
    return ["filial_id = %s", "cod_empresa_bi = %s"], [branch, company]

CAMPOS_ENDERECO = ("cep", "logradouro", "numero", "complemento", "bairro")
CHAVE_ENDERECO = "_endereco"

COLUNAS = (
    "cod_empresa_bi", "filial_id", "nome_cliente", "data_visita", "cnpj", "cidade",
    "segmento", "diesel", "responsaveis_compras", "funcao", "avaliacoes",
)


@app.post("/operacional/visitas/relatorios", response_model=Gravado, status_code=201)
def criar(relatorio: Visita, user: CurrentUser):
    if "visitador" not in user.roles:
        raise HTTPException(403, "Perfil de visitador obrigatório.")
    check_branch(user, relatorio.cod_empresa_bi, relatorio.filial_id)
    dados = relatorio.model_dump(mode="json")
    endereco = {campo: dados[campo] for campo in CAMPOS_ENDERECO}
    if any(endereco.values()):
        dados["avaliacoes"][CHAVE_ENDERECO] = endereco
    dados["avaliacoes"] = json.dumps(dados["avaliacoes"], ensure_ascii=False)
    try:
        with closing(connect()) as db:
            cursor = db.cursor()
            cursor.execute(
                "INSERT INTO dbo.RelatoriosVisitas (visitador_id, visitador_nome, "
                + ", ".join(COLUNAS) + ") OUTPUT INSERTED.id VALUES ("
                + ", ".join(["%s"] * (2 + len(COLUNAS))) + ")",
                (user.id, user.name, *(dados[key] for key in COLUNAS)),
            )
            id_, = cursor.fetchone()
            db.commit()
    except DatabaseError:
        logging.getLogger(__name__).error("Falha na gravação do relatório de visita no SQL Server.")
        raise HTTPException(503, "Não foi possível confirmar a gravação do relatório.") from None
    return {"id": str(id_)}


@app.get("/operacional/visitas/relatorios", response_model=Pagina)
def listar(
    user: CurrentUser,
    escopo: Literal["meus", "gerencia"],
    cod_empresa_bi: Empresa | None = None,
    filial_id: Filial | None = None,
    cliente: Annotated[str | None, Query(max_length=200)] = None,
    visitador: Annotated[str | None, Query(max_length=200)] = None,
    inicio: date | None = None,
    fim: date | None = None,
    offset: Annotated[int, Query(ge=0, le=2147483647)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
):
    if inicio and fim and inicio > fim:
        raise HTTPException(422, "A data inicial deve ser anterior ou igual à final.")
    if escopo == "meus":
        if "visitador" not in user.roles:
            raise HTTPException(403, "Perfil de visitador obrigatório.")
        conditions = ["visitador_id = %s"]
        params = [user.id]
    else:
        conditions, params = filtro_gerencia(user, cod_empresa_bi, filial_id)
    for col, term in (("nome_cliente", cliente), ("visitador_nome", visitador)):
        if term and term.strip():
            conditions.append(f"CHARINDEX(%s COLLATE Latin1_General_100_CI_AI, {col} COLLATE Latin1_General_100_CI_AI) > 0")
            params.append(term.strip())
    for op, day in ((">=", inicio), ("<=", fim)):
        if day:
            conditions.append(f"data_visita {op} %s")
            params.append(day)
    try:
        with closing(connect()) as db:
            cur = db.cursor()
            filtrar_excluidos(cur, conditions)
            where = " WHERE " + " AND ".join(conditions)
            columns = ("id", "visitador_nome", *COLUNAS)
            cur.execute(
                "SET NOCOUNT ON; SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;"
                "SELECT COUNT_BIG(*) FROM dbo.RelatoriosVisitas" + where + ";"
                "SELECT " + ", ".join(columns) + " FROM dbo.RelatoriosVisitas" + where
                + " ORDER BY data_visita DESC, id DESC OFFSET %s ROWS FETCH NEXT %s ROWS ONLY",
                (*params, *params, offset, limit),
            )
            total, = cur.fetchone()
            if not cur.nextset():
                raise DatabaseError("A página de relatórios não foi retornada.")
            rows = cur.fetchall()
            db.commit()
    except (DatabaseError, sqlite3.Error):
        logging.getLogger(__name__).error("Falha ao consultar relatórios de visitas.")
        raise HTTPException(503, "Não foi possível consultar os relatórios.") from None
    reports = []
    for row in rows:
        report = dict(zip(columns, row))
        avaliacoes = json.loads(report["avaliacoes"])
        endereco = avaliacoes.pop(CHAVE_ENDERECO, {})
        report.update({campo: endereco.get(campo, "") for campo in CAMPOS_ENDERECO})
        report.update(id=str(report["id"]), data_visita=report["data_visita"].isoformat(),
                      avaliacoes=avaliacoes)
        reports.append(report)
    return {"relatorios": reports, "total": total}


@app.delete("/operacional/visitas/relatorios/{relatorio_id}", status_code=204)
def excluir(relatorio_id: Annotated[int, Path(ge=1, le=9223372036854775807)], user: CurrentUser):
    if "visitador" not in user.roles:
        raise HTTPException(403, "Perfil de visitador obrigatório.")
    try:
        with closing(connect()) as db:
            cursor = db.cursor()
            cursor.execute("SELECT id FROM dbo.RelatoriosVisitas WHERE id = %s AND visitador_id = %s",
                           (relatorio_id, user.id))
            if not cursor.fetchone():
                raise HTTPException(404, "Relatório não encontrado.")
        registrar_exclusao(relatorio_id, user.id)
    except (DatabaseError, sqlite3.Error):
        logging.getLogger(__name__).error("Falha ao registrar exclusão de relatório de visita.")
        raise HTTPException(503, "Não foi possível excluir o relatório.") from None
    return Response(status_code=204)


@app.get("/operacional/visitas/oficinas", response_model=PaginaOficinas)
def listar_oficinas(
    user: CurrentUser,
    cod_empresa_bi: Empresa,
    filial_id: Filial,
    uf: Annotated[str | None, Query(max_length=2)] = None,
    cidade: Annotated[str | None, Query(max_length=200)] = None,
    bairro: Annotated[str, Query(max_length=200)] = "",
    busca: Annotated[str, Query(max_length=200)] = "",
    status: FiltroSituacao = "todas",
    offset: Annotated[int, Query(ge=0, le=2147483647)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
):
    conditions, params = filtro_gerencia(user, cod_empresa_bi, filial_id)
    try:
        catalogo = carregar_catalogo()
    except (OSError, ValueError):
        logging.getLogger(__name__).error("Catálogo de oficinas indisponível.")
        raise HTTPException(503, "Não foi possível carregar o catálogo de oficinas.") from None
    if not catalogo_cobre(catalogo, uf, cidade):
        raise HTTPException(422, f"O catálogo de oficinas cobre {catalogo['cidade']} - {catalogo['uf']}.")

    try:
        with closing(connect()) as db:
            cur = db.cursor()
            filtrar_excluidos(cur, conditions)
            cur.execute("SELECT id, cnpj, nome_cliente, cidade, data_visita FROM dbo.RelatoriosVisitas WHERE "
                        + " AND ".join(conditions), tuple(params))
            rows = cur.fetchall()
    except (DatabaseError, sqlite3.Error):
        logging.getLogger(__name__).error("Falha ao cruzar oficinas com o histórico de visitas.")
        raise HTTPException(503, "Não foi possível consultar o histórico das oficinas.") from None

    return pagina_oficinas(catalogo, rows, busca, status, offset, limit, bairro=bairro)
