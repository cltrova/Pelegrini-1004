"""Lê uma base fiscal e cadastral da Geografia no RSYS, com escopo por empresa."""
from datetime import date
from decimal import Decimal, InvalidOperation
from functools import lru_cache
import json
import math
import os
from pathlib import Path
import re
import time
from threading import Lock
from urllib.error import URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

EMPRESAS = ("1004", "10041")
MAX_SNAPSHOT = 48 * 1024 * 1024
_locks = {empresa: Lock() for empresa in EMPRESAS}


class FonteGeografiaIndisponivel(Exception):
    pass


class SemRedirecionamento(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def texto(value, limite=160):
    return value.strip()[:limite] if isinstance(value, str) else ""


def chave(value):
    if type(value) is int:
        return str(value)
    return texto(value)


def codigo_interno(value):
    code = chave(value)
    return str(int(code)) if code and code.isascii() and code.isdecimal() else code


@lru_cache(maxsize=1)
def catalogo_municipios():
    try:
        with Path(__file__).with_name("geografia_municipios.json").open(encoding="utf-8") as arquivo:
            catalogo = json.load(arquivo)
        return catalogo if isinstance(catalogo, list) else []
    except (OSError, ValueError):
        return []


def data_iso(value):
    if isinstance(value, str):
        try:
            return value if date.fromisoformat(value).isoformat() == value else None
        except ValueError:
            return None
    return None


def pessoas(rows):
    if not isinstance(rows, list):
        return []
    return [
        {"id": chave(row["id"]), "nome": texto(row["nome"]),
         "tipo": row.get("tipo"), "situacao": row.get("situacao")}
        for row in rows
        if isinstance(row, dict) and chave(row.get("id")) and texto(row.get("nome"))
    ]


def valor_fiscal(value):
    try:
        decimal = Decimal(str(value))
        parsed = float(decimal)
    except (ValueError, InvalidOperation, OverflowError):
        raise FonteGeografiaIndisponivel("Foram recebidos movimentos fiscais com valores inválidos.") from None
    if not math.isfinite(parsed):
        raise FonteGeografiaIndisponivel("Foram recebidos movimentos fiscais com valores inválidos.")
    return parsed


def normalizar_snapshot(raw, empresa, fim):
    if (not isinstance(raw, dict) or raw.get("contrato") != "pelegrini-geografia-v1"
            or chave(raw.get("cod_empresa_bi")) != empresa
            or not isinstance(raw.get("clientes"), list) or not isinstance(raw.get("movimentos"), list)
            or not isinstance(raw.get("cobertura"), dict)):
        raise FonteGeografiaIndisponivel("O RSYS retornou uma base geográfica incompatível com a empresa.")

    canal = raw.get("mercado_livre")
    if not isinstance(canal, dict) or canal.get("mapeado") is not True or not isinstance(canal.get("vendedores_internos"), list):
        raise FonteGeografiaIndisponivel("O código do canal Mercado Livre precisa ser confirmado no RSYS desta empresa.")
    ids_ml = {codigo_interno(item) for item in canal["vendedores_internos"]}
    if "" in ids_ml or ("0" in ids_ml):
        raise FonteGeografiaIndisponivel("O código do canal Mercado Livre no RSYS é inválido.")

    clientes = {}
    for item in raw["clientes"]:
        if not isinstance(item, dict) or not chave(item.get("id")) or not texto(item.get("nome")):
            raise FonteGeografiaIndisponivel("O RSYS retornou cadastros de cliente sem identificação.")
        if chave(item.get("cod_empresa_bi", empresa)) != empresa:
            raise FonteGeografiaIndisponivel("O cadastro retornado pelo RSYS contém outra empresa.")
        ident = chave(item["id"])
        if ident in clientes:
            raise FonteGeografiaIndisponivel("O RSYS retornou cadastros duplicados para a mesma empresa.")
        uf = texto(item.get("uf")).upper()
        pais = texto(item.get("pais")).upper()
        ibge = chave(item.get("ibge"))
        clientes[ident] = {
            "id": ident, "nome": texto(item["nome"]), "pais": pais if re.fullmatch("[A-Z]{2}", pais) else None,
            "uf": uf if re.fullmatch("[A-Z]{2}", uf) else None, "cidade": texto(item.get("cidade")) or None,
            "ibge": ibge if re.fullmatch(r"[0-9]{7}", ibge) else None,
            "responsaveis": pessoas(item.get("responsaveis")),
            "clienteRef": chave(item.get("cliente_ref")) or None,
            "atualizadoEm": data_iso(item.get("atualizado_em")),
        }

    movimentos = []
    movimento_por_documento = {}
    for item in raw["movimentos"]:
        if not isinstance(item, dict) or chave(item.get("cod_empresa_bi", empresa)) != empresa:
            raise FonteGeografiaIndisponivel("Os movimentos retornados pelo RSYS contêm outra empresa.")
        tipo = item.get("tipo")
        dia = data_iso(item.get("data"))
        empresa_erp = chave(item.get("empresa_erp"))
        documento = chave(item.get("documento"))
        cliente_id = chave(item.get("cliente_id"))
        if tipo not in ("venda", "devolucao") or not all((dia, empresa_erp, documento, cliente_id)) or dia > fim:
            raise FonteGeografiaIndisponivel("O RSYS retornou movimentos fora do contrato fiscal da Geografia.")
        valor = valor_fiscal(item.get("valor"))
        if tipo == "devolucao" and valor > 0:
            raise FonteGeografiaIndisponivel("O RSYS retornou uma devolução sem o sinal fiscal esperado.")
        record = {
            "empresa": f"{empresa}/{empresa_erp}", "tipo": tipo, "documento": documento, "data": dia,
            "cliente_id": cliente_id, "valor": valor, "vendedores": pessoas(item.get("vendedores")),
        }
        if tipo == "venda":
            ids = {codigo_interno(item.get("vendedor_interno")), codigo_interno(item.get("vendedor_interno_pedido"))} - {"", "0"}
            classificado = "mercado_livre" if ids & ids_ml else "regular" if ids or not ids_ml else "nao_classificado"
            doc_key = (empresa_erp, documento)
            anterior = movimento_por_documento.get(doc_key)
            movimento_por_documento[doc_key] = (
                "mercado_livre" if "mercado_livre" in (classificado, anterior)
                else "regular" if "regular" in (classificado, anterior) else "nao_classificado"
            )
        movimentos.append((item, record, empresa_erp))

    for original, record, empresa_erp in movimentos:
        if record["tipo"] == "venda":
            record["canal"] = movimento_por_documento[empresa_erp, record["documento"]]
        else:
            record["canal"] = "nao_classificado"
            if original.get("origem_vinculada") is True:
                id_origem = codigo_interno(original.get("vendedor_interno_origem"))
                doc_origem = chave(original.get("documento_origem"))
                empresa_origem = chave(original.get("empresa_erp_origem")) or empresa_erp
                classificado = movimento_por_documento.get((empresa_origem, doc_origem), "nao_classificado")
                if id_origem in ids_ml or classificado == "mercado_livre":
                    record["canal"] = "mercado_livre"
                elif classificado == "regular" or id_origem not in ("", "0"):
                    record["canal"] = "regular"

    coverage = raw["cobertura"]
    inicio, final = data_iso(coverage.get("inicio")), data_iso(coverage.get("fim"))
    venda_sem_canal = "nao_classificado" in movimento_por_documento.values()
    return {
        "clientes": list(clientes.values()), "movimentos": [record for _, record, _ in movimentos],
        "municipios": catalogo_municipios() or (raw["municipios"] if isinstance(raw.get("municipios"), list) else []),
        "cobertura": {
            "inicio": inicio, "fim": final,
            "completa": bool(inicio and final and inicio <= final and coverage.get("completa") is True and not venda_sem_canal),
            "cadastro_completo": coverage.get("cadastro_completo") is True,
            "historico_completo": coverage.get("historico_completo") is True,
            "cidades": [item for item in coverage["cidades"] if isinstance(item, str)]
            if isinstance(coverage.get("cidades"), list) else None,
        },
    }


@lru_cache(maxsize=4)
def _buscar_snapshot(empresa, fim, _janela):
    url = os.environ.get("GEOGRAFIA_RSYS_URL", "")
    token = os.environ.get("GEOGRAFIA_RSYS_TOKEN", "")
    origem = urlsplit(url)
    if (origem.scheme != "https" or not origem.hostname or origem.username or origem.password
            or origem.query or origem.fragment or not token or "\r" in token or "\n" in token):
        raise FonteGeografiaIndisponivel("A fonte fiscal e cadastral da Inteligência geográfica ainda precisa ser configurada.")
    request = Request(
        f"{url}?{urlencode({'cod_empresa_bi': empresa, 'data_fim': fim})}",
        headers={"Accept": "application/json", "Authorization": f"Bearer {token}"},
        method="GET",
    )
    try:
        with build_opener(SemRedirecionamento()).open(request, timeout=24) as response:
            if response.status != 200 or response.headers.get_content_type() != "application/json":
                raise FonteGeografiaIndisponivel("A fonte RSYS não retornou os dados fiscais da consulta.")
            body = response.read(MAX_SNAPSHOT + 1)
        if len(body) > MAX_SNAPSHOT:
            raise FonteGeografiaIndisponivel("A consulta de Geografia excedeu o limite da integração RSYS.")
        return normalizar_snapshot(json.loads(body), empresa, fim)
    except (URLError, OSError, ValueError):
        raise FonteGeografiaIndisponivel("A fonte RSYS da Inteligência geográfica está indisponível.") from None


def ler_snapshot(empresa, fim):
    if empresa not in EMPRESAS or not data_iso(fim):
        raise FonteGeografiaIndisponivel("O escopo da consulta de Geografia é inválido.")
    with _locks[empresa]:
        return _buscar_snapshot(empresa, fim, int(time.time() // 75))
