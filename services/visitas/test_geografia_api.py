from datetime import date
from unittest import TestCase
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from geografia_api import router
from geografia_rsys import FonteGeografiaIndisponivel, normalizar_snapshot

HOJE = date(2026, 11, 30)
FILTROS = {"start": "2026-11-01", "end": "2026-11-30"}
HEADERS = {"Authorization": "Bearer sessao.falsa.teste"}


def cliente(ident="pg1", name="Oficina Horizonte", uf="MG", ibge="3170206"):
    return {"id": ident, "nome": name, "pais": "BR", "uf": uf, "cidade": "Uberlândia", "ibge": ibge,
            "cliente_ref": "401", "responsaveis": [], "atualizado_em": "2026-11-22"}


def movimento(doc, value, kind="venda", **extras):
    return {"empresa_erp": 2, "tipo": kind, "documento": doc, "data": "2026-11-10",
            "cliente_id": "pg1", "valor": value, "vendedor_interno": 49, **extras}


def fonte(empresa, movimentos=None, clientes=None):
    return {"contrato": "pelegrini-geografia-v1", "cod_empresa_bi": empresa,
            "clientes": clientes if clientes is not None else [cliente()],
            "movimentos": movimentos if movimentos is not None else [movimento("100", 450)],
            "mercado_livre": {"mapeado": True, "vendedores_internos": ["72"]},
            "cobertura": {"inicio": "2024-01-01", "fim": "2026-11-30",
                          "completa": True, "cadastro_completo": True, "historico_completo": True},
            "municipios": [{"ibge": "3170206", "cidade": "Uberlândia", "uf": "MG"}]}


class FonteRsysGeografiaTest(TestCase):
    def test_canal_usa_id_confirmado_e_retorno_so_e_excluido_quando_vinculado(self):
        rows = [
            movimento("10", 55),
            movimento("11", 100, vendedor_interno_pedido=72),
            movimento("201", -25, "devolucao", origem_vinculada=True, documento_origem="11"),
            movimento("202", -8, "devolucao", documento_origem="11"),
            movimento("203", -4, "devolucao", origem_vinculada=True, vendedor_interno_origem=49),
        ]
        snapshot = normalizar_snapshot(fonte("10041", rows), "10041", FILTROS["end"])
        self.assertEqual([row["canal"] for row in snapshot["movimentos"]],
                         ["regular", "mercado_livre", "mercado_livre", "nao_classificado", "regular"])

    def test_rejeita_empresa_divergente_e_mapeamento_nao_confirmado(self):
        with self.assertRaises(FonteGeografiaIndisponivel):
            normalizar_snapshot(fonte("1004"), "10041", FILTROS["end"])
        sem_mapeamento = {**fonte("10041"), "mercado_livre": {"mapeado": False}}
        with self.assertRaises(FonteGeografiaIndisponivel):
            normalizar_snapshot(sem_mapeamento, "10041", FILTROS["end"])

    def test_preserva_venda_regular_quando_so_uma_linha_informa_o_vendedor(self):
        rows = [movimento("NF", 100), {**movimento("NF", 200), "vendedor_interno": None}]
        snapshot = normalizar_snapshot(fonte("10041", rows), "10041", FILTROS["end"])
        self.assertTrue(snapshot["cobertura"]["completa"])
        self.assertEqual({row["canal"] for row in snapshot["movimentos"]}, {"regular"})


class GeografiaRotasTest(TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(router)
        self.client = TestClient(app)
        self.stack = [patch("geografia_api.agora_sp", return_value=HOJE),
                      patch("geografia_api.portal_account", return_value=("user", "user@local")),
                      patch("geografia_api.portal_roles", return_value=["vendedor"]),
                      patch("geografia_api.portal_gerencia", return_value=("1004", {"transmissao", "chevrolet"}, "v1")),
                      patch("geografia_api.ler_snapshot", side_effect=lambda code, end: normalizar_snapshot(fonte(code), code, end))]
        _, _, self.roles, self.scope, self.read = [entry.start() for entry in self.stack]
        for entry in self.stack:
            self.addCleanup(entry.stop)

    def test_vendedor_recebe_so_metadados_de_localidade_e_identificacao_do_cliente(self):
        result = self.client.get("/api/geografia/vendedor", headers=HEADERS,
                                 params={"uf": "MG", "cidade": "3170206", "empresa": "9999"})
        self.assertEqual(result.status_code, 200, result.text)
        payload = result.json()
        self.assertEqual(payload["total"], 1)
        self.assertEqual(payload["cityTotal"], 1)
        self.assertEqual(payload["items"], [{"id": "pg1", "nome": "Oficina Horizonte"}])
        self.assertEqual(set(payload), {"total", "cityTotal", "states", "cities", "cityMap", "items"})
        self.assertEqual({args.args[0] for args in self.read.call_args_list}, {"1004", "10041"})

    def test_vendedor_nao_pode_consultar_nenhuma_rota_gerencial(self):
        for endpoint in ("resumo", "serie", "opcoes", "registros", "exportacao"):
            with self.subTest(endpoint=endpoint):
                payload = {"empresa": "1004", "filters": FILTROS}
                if endpoint in ("registros", "exportacao"):
                    payload["kind"] = "vendas"
                result = self.client.post(f"/api/geografia/gerencial/{endpoint}", headers=HEADERS, json=payload)
                self.assertEqual(result.status_code, 403)
        self.read.assert_not_called()

    def test_sessao_e_empresa_sao_validadas_antes_da_fonte_fiscal(self):
        for endpoint in ("vendedor", "gerencial/resumo"):
            method = self.client.post if "/" in endpoint else self.client.get
            kwargs = {"json": {"empresa": "10041", "filters": FILTROS}} if "/" in endpoint else {}
            self.assertEqual(method("/api/geografia/" + endpoint, **kwargs).status_code, 401)
        self.roles.return_value = ["gerencial"]
        self.scope.return_value = ("1004", {"transmissao"}, "v1")
        result = self.client.post("/api/geografia/gerencial/resumo", json={"empresa": "10041", "filters": FILTROS}, headers=HEADERS)
        self.assertEqual(result.status_code, 403)
        self.read.assert_not_called()

    def test_cobertura_incompleta_da_carteira_nao_redistribui_contagens(self):
        incomplete = normalizar_snapshot(fonte("10041"), "10041", FILTROS["end"])
        self.scope.return_value = ("1004", {"chevrolet"}, "v1")
        self.read.side_effect = None
        for flag in ({"historico_completo": False}, {"cidades": ["3170206"]}):
            with self.subTest(flag=flag):
                self.read.return_value = {**incomplete, "cobertura": {**incomplete["cobertura"], **flag}}
                self.assertEqual(self.client.get("/api/geografia/vendedor", headers=HEADERS).status_code, 503)

    def test_registros_e_exportacao_respeitam_o_mesmo_recorte(self):
        self.roles.return_value = ["gerencial"]
        query = {"empresa": "10041", "filters": {**FILTROS, "cities": ["3170206"]},
                 "kind": "vendas", "search": "horizonte"}
        mini = self.client.post("/api/geografia/gerencial/registros", json=query, headers=HEADERS)
        export = self.client.post("/api/geografia/gerencial/exportacao", json=query, headers=HEADERS)
        self.assertEqual(mini.status_code, 200, mini.text)
        self.assertEqual(mini.json(), export.json())
        self.assertEqual(mini.json()["total"], 1)

    def test_detalhe_mantem_os_filtros_do_resumo_e_dos_registros(self):
        self.roles.return_value = ["gerencial"]
        request = {"empresa": "10041", "filters": {**FILTROS, "level": "uf", "states": ["SP"]}, "locality": "MG"}
        mini = self.client.post("/api/geografia/gerencial/resumo", json=request, headers=HEADERS)
        rows = self.client.post("/api/geografia/gerencial/registros", json={**request, "kind": "vendas"}, headers=HEADERS)
        self.assertEqual(mini.status_code, 200, mini.text)
        self.assertEqual(rows.status_code, 200, rows.text)
        self.assertEqual(mini.json()["kpis"]["venda"], 0)
        self.assertEqual(rows.json()["total"], 0)
