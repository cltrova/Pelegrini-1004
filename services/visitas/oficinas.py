"""Catálogo de oficinas e classificação pelo histórico da filial."""
import re
import unicodedata
from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field


CNPJ = re.compile(r"[A-Z0-9]{12}[0-9]{2}")
CNPJ_NO_TEXTO = re.compile(
    r"\b(?:[A-Z0-9]{2}[.\s][A-Z0-9]{3}[.\s][A-Z0-9]{3}[/\s][A-Z0-9]{4}[-\s][0-9]{2}|[A-Z0-9]{12}[0-9]{2})\b",
    re.IGNORECASE | re.ASCII,
)
CAMINHO_CATALOGO = Path(__file__).with_name("catalogo_oficinas.json")
Situacao = Literal["visitada", "sem_visita", "a_conferir"]
FiltroSituacao = Literal["todas", "visitada", "sem_visita", "a_conferir"]


class CoberturaCatalogo(BaseModel):
    uf: str = Field(pattern=r"^[A-Z]{2}$")
    cidade: str = Field(min_length=1)
    competencia: str = Field(pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$")
    fonte: str


class Estabelecimento(BaseModel):
    cnpj: str = Field(pattern=f"^{CNPJ.pattern}$")
    nome_fantasia: str
    razao_social: str = Field(min_length=1)
    bairro: str


class CatalogoReceita(CoberturaCatalogo):
    oficinas: list[Estabelecimento] = Field(min_length=1)


class OficinaCadastro(BaseModel):
    id: str
    cnpj: str | None
    nome: str
    razao_social: str | None = None
    bairro: str | None = None
    nome_cadastrado: str | None = None
    origem: Literal["receita", "historico"]


class Oficina(OficinaCadastro):
    status: Situacao
    ultima_visita: date | None


class PaginaCadastroOficinas(BaseModel):
    catalogo: CoberturaCatalogo
    bairros: list[str]
    oficinas: list[OficinaCadastro]
    total: int


class PaginaOficinas(PaginaCadastroOficinas):
    oficinas: list[Oficina]


@dataclass(frozen=True)
class VisitaRegistrada:
    id: int
    cnpj: str
    nome: str
    cidade: str
    data: date


def carregar_catalogo():
    arquivo = CAMINHO_CATALOGO.stat()
    return catalogo_em_cache(CAMINHO_CATALOGO, (arquivo.st_ino, arquivo.st_mtime_ns, arquivo.st_size))


@lru_cache(maxsize=1)
def catalogo_em_cache(caminho: Path, _revisao: tuple[int, int, int]):
    catalogo = CatalogoReceita.model_validate_json(caminho.read_text(encoding="utf-8"))
    if len({row.cnpj for row in catalogo.oficinas}) != len(catalogo.oficinas):
        raise ValueError("Catálogo com CNPJs duplicados.")
    return catalogo.model_dump()


def normalizar_texto(value: str) -> str:
    decomposed = unicodedata.normalize("NFD", value.casefold())
    plain = "".join(char for char in decomposed if not unicodedata.combining(char))
    return " ".join(re.findall(r"[a-z0-9]+", plain))


def normalizar_documento(value: str) -> str:
    return re.sub(r"[./\s-]", "", value).upper()


def digito_verificador(base: str) -> str:
    # Os pesos se repetem de 2 a 9, da direita para a esquerda. Letras usam ASCII menos 48.
    resto = sum((ord(char) - 48) * (index % 8 + 2) for index, char in enumerate(reversed(base))) % 11
    return str(0 if resto < 2 else 11 - resto)


def cnpj_valido(documento: str) -> bool:
    if not CNPJ.fullmatch(documento) or len(set(documento)) == 1:
        return False
    base = documento[:12]
    primeiro = digito_verificador(base)
    return documento[12:] == primeiro + digito_verificador(base + primeiro)


def registrar_mais_recente(indice, chave, visita):
    atual = indice.get(chave)
    if atual is None or (visita.data, visita.id) > (atual.data, atual.id):
        indice[chave] = visita


def classificar_oficinas(catalogo, rows) -> list[Oficina]:
    municipio, uf = catalogo["cidade"], catalogo["uf"]
    nomes_municipio = {normalizar_texto(municipio), normalizar_texto(f"{municipio} {uf}")}
    visitas_exatas: dict[str, VisitaRegistrada] = {}
    visitas_locais: dict[str, VisitaRegistrada] = {}
    pendencias: dict[str, VisitaRegistrada] = {}
    for row in rows:
        visita = VisitaRegistrada(*row)
        documento = normalizar_documento(visita.cnpj)
        local = normalizar_texto(visita.cidade) in nomes_municipio
        if cnpj_valido(documento):
            registrar_mais_recente(visitas_exatas, documento, visita)
            if local:
                registrar_mais_recente(visitas_locais, documento, visita)
        elif local:
            registrar_mais_recente(pendencias, normalizar_texto(visita.nome), visita)

    oficinas = []
    documentos_receita = set()
    pendencias_sinalizadas = set()
    for empresa in catalogo["oficinas"]:
        cnpj = empresa["cnpj"]
        documentos_receita.add(cnpj)
        nome = empresa["nome_fantasia"] or empresa["razao_social"]
        aliases = {normalizar_texto(nome), normalizar_texto(empresa["razao_social"])}
        pendencias_possiveis = aliases.intersection(pendencias)
        visita = visitas_exatas.get(cnpj)
        if visita:
            status = "visitada"
        elif pendencias_possiveis:
            status = "a_conferir"
            pendencias_sinalizadas.update(pendencias_possiveis)
        else:
            status = "sem_visita"
        oficinas.append(Oficina(id=cnpj, cnpj=cnpj, nome=nome, razao_social=empresa["razao_social"],
                                nome_cadastrado=visita.nome if visita and visita.nome != nome else None,
                                bairro=empresa["bairro"] or None, status=status,
                                ultima_visita=visita.data if visita else None, origem="receita"))

    for cnpj, visita in visitas_locais.items():
        if cnpj not in documentos_receita:
            oficinas.append(Oficina(id=cnpj, cnpj=cnpj, nome=visita.nome, status="visitada",
                                    ultima_visita=visitas_exatas[cnpj].data, origem="historico"))
    for nome, visita in pendencias.items():
        if nome not in pendencias_sinalizadas:
            oficinas.append(Oficina(id=f"historico-{visita.id}", cnpj=None, nome=visita.nome,
                                    status="a_conferir", ultima_visita=None, origem="historico"))
    return oficinas


def filtrar_oficinas(oficinas: list[Oficina], busca: str, status: FiltroSituacao, bairro: str = "") -> list[Oficina]:
    termos = normalizar_texto(busca).split()
    bairro = bairro.strip()
    bairro_normalizado = normalizar_texto(bairro)
    compacto = normalizar_documento(busca)
    documentos = {normalizar_documento(doc) for doc in CNPJ_NO_TEXTO.findall(busca)}
    documentos.add(compacto)
    documentos_exatos = {doc for doc in documentos if cnpj_valido(doc)}
    documento_parcial = compacto if (re.fullmatch(r"[A-Z0-9]+", compacto)
                                    and any(char.isdigit() for char in compacto)) else ""

    resultados = []
    for oficina in oficinas:
        if status != "todas" and oficina.status != status:
            continue
        if bairro and (not bairro_normalizado or normalizar_texto(oficina.bairro or "") != bairro_normalizado):
            continue
        if documentos_exatos:
            if oficina.cnpj not in documentos_exatos:
                continue
        elif busca and not (documento_parcial and oficina.cnpj and documento_parcial in oficina.cnpj):
            nomes = (normalizar_texto(nome) for nome in (oficina.nome, oficina.razao_social, oficina.nome_cadastrado) if nome)
            if not termos or not any(all(termo in nome for termo in termos) for nome in nomes):
                continue
        resultados.append(oficina)
    return sorted(resultados, key=lambda row: (normalizar_texto(row.nome), row.id))


def catalogo_cobre(catalogo, uf: str | None, cidade: str | None) -> bool:
    municipio, estado = catalogo["cidade"], catalogo["uf"]
    return ((not uf or uf.strip().upper() == estado)
            and (not cidade or normalizar_texto(cidade) in {normalizar_texto(municipio), normalizar_texto(f"{municipio} {estado}")}))


def pagina_oficinas(catalogo, rows, busca: str, status: FiltroSituacao, offset: int, limit: int, *, bairro: str = ""):
    resultados = filtrar_oficinas(classificar_oficinas(catalogo, rows), busca.strip(), status, bairro)
    cobertura = {key: catalogo[key] for key in CoberturaCatalogo.model_fields}
    por_nome = {}
    for oficina in catalogo["oficinas"]:
        nome = oficina["bairro"].strip()
        chave = normalizar_texto(nome)
        if chave:
            por_nome.setdefault(chave, nome)
    bairros = [por_nome[chave] for chave in sorted(por_nome)]
    return {"catalogo": cobertura, "bairros": bairros, "oficinas": resultados[offset:offset + limit], "total": len(resultados)}


def pagina_busca_oficinas(catalogo, rows, busca: str, offset: int, limit: int, *, bairro: str = "") -> PaginaCadastroOficinas:
    return PaginaCadastroOficinas.model_validate(pagina_oficinas(catalogo, rows, busca, "todas", offset, limit, bairro=bairro))
