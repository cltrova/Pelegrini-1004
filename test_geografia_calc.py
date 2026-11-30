import unittest
from datetime import date, timedelta
from decimal import Decimal

from services.visitas.geografia_calc import GeoAnalysis, seller_geography


BH = {"ibge": "3106200", "cidade": "Belo Horizonte", "uf": "MG"}
UBERLANDIA = {"ibge": "3170206", "cidade": "Uberlândia", "uf": "MG"}
RIO = {"ibge": "3304557", "cidade": "Rio de Janeiro", "uf": "RJ"}


def person(identifier, name=None, kind="internal", status="active"):
    return {"id": identifier, "nome": name or identifier, "tipo": kind, "situacao": status}


def client(identifier, name=None, town=BH, country="BR", owners=(), **extra):
    geography = town or {"uf": None, "cidade": None, "ibge": None}
    return {"id": identifier, "nome": name or identifier, "pais": country,
            "responsaveis": list(owners), **geography, **extra}


def movement(doc, customer, value, day="2024-03-10", *, company="1004", kind="venda",
             channel="regular", sellers=()):
    return {"empresa": company, "tipo": kind, "documento": doc, "data": day,
            "cliente_id": customer, "valor": value, "canal": channel,
            "vendedores": list(sellers)}


def dataset(clients=(), movements=(), towns=(BH, UBERLANDIA, RIO), **coverage):
    return {"clientes": list(clients), "movimentos": list(movements), "municipios": list(towns),
            "cobertura": {"inicio": "2022-01-01", "fim": "2024-12-31", "completa": True,
                          "cadastro_completo": True, "historico_completo": True,
                          "cidades": None, **coverage}}


def analysis(data, **filters):
    return GeoAnalysis(data, {"start": "2024-03-01", "end": "2024-03-31", "level": "cidade",
                              "metric": "venda", **filters})


def keyed(rows):
    return {row["key"]: row for row in rows}


class FiscalTest(unittest.TestCase):
    def test_signed_net_and_positive_sales_documents_across_companies(self):
        data = dataset([client("a"), client("b")], [
            movement("42", "a", Decimal("100.10")), movement("42", "a", -100.10),
            movement("42", "b", 40, company="10041"), movement("42", "b", 20, company="10041"),
            movement("42", "b", -10, company="10041", kind="devolucao"),
            movement("positive", "b", 10.2), movement("negative", "a", -5),
            movement("signed", "a", 2, kind="devolucao"),
        ])
        geo = analysis(data)
        self.assertEqual(geo.summary()["kpis"], {"venda": 57.2, "compradores": 1,
                         "ticket": 28.6, "cidades": 1, "localidades": 1, "carteira": 1})
        rows = geo.records("vendas", page_size=None)["items"]
        self.assertEqual(len({row["id"] for row in rows}), 6)
        self.assertEqual(sorted(row["venda"] for row in rows), [-10, -5, 0, 2, 10.2, 60])
        self.assertEqual(analysis(data, metric="compradores").records("clientes")["total"], 1)

    def test_marketplace_requires_evidence_and_unknown_returns_count_by_document(self):
        data = dataset([client("a")], [
            movement("A", "a", 100), movement("M", "a", 1000, channel="mercado_livre"),
            movement("ret-inc", "a", -50, kind="devolucao", channel="mercado_livre"),
            movement("ret-inc", "a", -10, kind="devolucao", channel="nao_classificado"),
            movement("ret-inc", "a", -10, kind="devolucao", channel="nao_classificado"),
            movement("ret-inc", "a", -5, company="10041", kind="devolucao", channel="nao_classificado"),
            movement("M", "a", -8, kind="devolucao"),
        ])
        geo = analysis(data)
        self.assertEqual(geo.summary()["kpis"]["venda"], 67)
        self.assertEqual(geo.summary()["unknownReturns"], 2)
        self.assertEqual(geo.records("vendas", search="ret-inc")["total"], 2)

    def test_customer_identity_uses_only_real_ids_and_keeps_history_outside_the_roster(self):
        roster = [client("a", "Mesmo nome"), client("a", "Mesmo nome"), client("b", "Mesmo nome")]
        data = dataset(roster, [movement("A", "a", 10), movement("H", "legacy-551", 20),
                                movement("B", "", 30), movement("R", "b", -1, kind="devolucao")])
        geo = analysis(data, level="pais")
        self.assertEqual(geo.summary()["kpis"]["carteira"], 1)
        self.assertEqual(geo.summary()["kpis"]["compradores"], 2)
        self.assertEqual(geo.summary()["kpis"]["venda"], 59)
        self.assertEqual(geo.summary()["locations"], [{"key": "BR", "label": "BR", "value": 9}])
        self.assertEqual(geo.records("clientes", search="legacy")["items"][0]["pais"], None)
        self.assertEqual(geo.records("clientes", search="Mesmo nome")["total"], 2)
        self.assertEqual(analysis(data, metric="carteira").records("clientes")["total"], 1)

    def test_city_and_state_indicators_count_buyers_and_do_not_depend_on_map_level(self):
        data = dataset([client("a"), client("b", town=RIO), client("c", town=UBERLANDIA)], [
            movement("a", "a", 20), movement("b", "b", 40),
            movement("c", "c", -3, kind="devolucao"),
        ])
        summary = analysis(data, level="regiao", metric="venda").summary()
        self.assertEqual(len(summary["locations"]), 1)
        self.assertEqual((summary["kpis"]["cidades"], summary["kpis"]["localidades"]), (2, 2))


class FacetsTest(unittest.TestCase):
    def setUp(self):
        self.owner = person("O", "Responsável", kind="external")
        self.other = person("OUTRO")
        self.ana = person("A", "Ana", kind="internal")
        self.bia = person("B", "Bia", kind="external")
        self.inactive = person("I", "Inativo", status="inactive")
        self.data = dataset([
            client("a", owners=[self.owner]), client("b", town=UBERLANDIA, owners=[self.owner]),
            client("c", town=RIO, owners=[self.other]), client("d", owners=[self.ana]),
        ], [movement("1", "a", 100, sellers=[self.ana]),
            movement("2", "b", 200, sellers=[self.bia, self.inactive]),
            movement("3", "c", 400, sellers=[self.bia]),
            movement("4", "d", 800, sellers=[self.other]),
            movement("5", "a", -99, kind="devolucao")])

    def test_or_within_dimensions_and_seller_owner_intersection(self):
        geo = analysis(self.data, regions=["Sudeste", "Sul"], states=["MG", "RJ"],
                       clients=["a", "b", "c", "d"], salespeople=["A", "B"],
                       owners=["O"], sellerStatus="active", ownerType="external")
        self.assertEqual(geo.summary()["kpis"]["venda"], 300)
        self.assertEqual(geo.summary()["kpis"]["carteira"], 2)
        self.assertEqual(analysis(self.data, salespeople=["B"], sellerType="internal",
                                  sellerStatus="inactive").summary()["kpis"]["venda"], 0)
        self.assertEqual(analysis(self.data, owners=["A"], salespeople=["A"]).summary()["kpis"]["venda"], 0)

    def test_options_recompute_with_all_other_dimensions_and_person_types(self):
        options = analysis(self.data, countries=["BR"], states=["MG"], owners=["O"],
                           ownerType="external", salespeople=["A"], sellerStatus="active").options()
        self.assertEqual(set(options), {"countries", "regions", "states", "cities", "clients",
                                       "salespeople", "owners"})
        self.assertEqual(set(keyed(options["salespeople"])), {"A", "B"})
        self.assertEqual(set(keyed(options["owners"])), {"O"})
        self.assertEqual(set(keyed(options["cities"])), {BH["ibge"]})
        self.assertEqual(set(keyed(options["clients"])), {"a"})
        other = analysis(self.data, regions=["Sudeste"], states=["MG"],
                         cities=[RIO["ibge"], BH["ibge"]]).options()
        self.assertEqual(set(keyed(other["states"])), {"MG", "RJ"})
        self.assertEqual(set(keyed(other["cities"])), {BH["ibge"], UBERLANDIA["ibge"]})

    def test_catalog_reconciles_city_codes_and_stable_keys_do_not_merge_countries(self):
        def outside(name):
            return {"ibge": None, "cidade": name, "uf": None}

        clients = [client("a", town={**UBERLANDIA, "ibge": None, "cidade": " uberlandia "}),
                   client("b", town=outside("São   José"), country="UY"),
                   client("c", town=outside("Sao Jose"), country="UY"),
                   client("d", town=outside("São José"), country="AR"),
                   client("e", town=None, country=None)]
        movements = [movement(row["id"], row["id"], 1) for row in clients]
        data = dataset(clients, movements)
        by_city = analysis(data).summary()["locations"]
        self.assertEqual(keyed(by_city)[UBERLANDIA["ibge"]]["label"], "Uberlândia")
        self.assertEqual(sorted(row["value"] for row in by_city), [1, 1, 2])
        other = analysis(dataset(clients[::-1], movements[::-1])).summary()["locations"]
        self.assertEqual(set(keyed(by_city)), set(keyed(other)))
        self.assertEqual(set(keyed(analysis(data, level="pais").summary()["locations"])), {"AR", "BR", "UY"})


class CoverageAndOpportunitiesTest(unittest.TestCase):
    def test_never_billed_uses_buyers_in_the_covered_period(self):
        data = dataset([client("a"), client("b", town=UBERLANDIA)], [
            movement("old", "a", 10, "2023-01-10"),
            movement("future", "b", 20, "2024-04-01"),
            movement("return", "b", -2, kind="devolucao"),
        ], cidades=[BH["ibge"], RIO["ibge"]])
        geo = analysis(data)
        self.assertEqual(geo.summary()["coverage"], "partial")
        self.assertTrue(geo.summary()["neverBilledVerified"])
        self.assertEqual(geo.summary()["mapCoverage"], {"all": False, "keys": [BH["ibge"], RIO["ibge"]]})
        self.assertEqual([row["key"] for row in geo.summary()["neverBilled"]], [BH["ibge"], RIO["ibge"]])
        self.assertEqual([row["key"] for row in analysis(data, start=None).summary()["neverBilled"]], [RIO["ibge"]])
        selected = analysis(data, cities=[RIO["ibge"]]).summary()
        self.assertEqual(selected["coverage"], "complete")
        self.assertEqual(selected["mapCoverage"], {"all": False, "keys": [RIO["ibge"]]})
        self.assertEqual([row["key"] for row in selected["neverBilled"]], [RIO["ibge"]])
        self.assertEqual(analysis(data, start="2021-12-30").summary()["neverBilled"], [])
        for flags in ({"completa": False}, {"cidades": []}, {"fim": "2024-03-22"}):
            with self.subTest(flags=flags):
                without_proof = {**data, "cobertura": {**data["cobertura"], **flags}}
                result = analysis(without_proof).summary()
                self.assertFalse(result["neverBilledVerified"])
                self.assertEqual(result["neverBilled"], [])
        data["cobertura"]["historico_completo"] = False
        self.assertEqual(analysis(data, start=None).summary()["neverBilled"], [])
        self.assertEqual([row["key"] for row in analysis(data).summary()["neverBilled"]], [BH["ibge"], RIO["ibge"]])

    def test_inactivity_uses_last_positive_sale_as_of_end_and_separate_history_flag(self):
        end = date(2024, 3, 31)
        last90 = (end - timedelta(days=90)).isoformat()
        last91 = (end - timedelta(days=91)).isoformat()
        last181 = (end - timedelta(days=181)).isoformat()
        data = dataset([client("90"), client("91"), client("181"), client("new"), client("never")], [
            movement("90", "90", 10, last90), movement("91", "91", 10, last91),
            movement("181", "181", 10, last181),
            movement("new", "new", 20), movement("outside", "90", 50, "2024-04-01"),
            movement("recent-return", "181", -3, kind="devolucao"),
            movement("legacy", "former", 50, last181),
        ])
        geo = analysis(data, metric="inativos")
        result = geo.summary()
        self.assertEqual(result["opportunities"]["inativos90"], 2)
        self.assertEqual(result["opportunities"]["inativos180"], 1)
        self.assertEqual(result["opportunities"]["semCompra"], 4)
        self.assertEqual(result["kpis"]["carteira"], 4)
        self.assertEqual(result["locations"][0]["value"], 2)
        rows = geo.records("oportunidades", opportunity="inativos180")["items"]
        self.assertEqual([(row["id"], row["ultimaCompra"], row["diasSemCompra"]) for row in rows],
                         [("181", last181, 181)])
        self.assertEqual(analysis(data).records("clientes", opportunity="inativos90")["total"], 2)
        data["cobertura"]["historico_completo"] = False
        partial = analysis(data, metric="inativos").summary()
        self.assertEqual((partial["coverage"], partial["opportunities"]["inativos90"]), ("partial", None))
        self.assertIsNone(partial["kpis"]["carteira"])
        self.assertEqual(partial["opportunities"]["semCompra"], 4)

    def test_declines_require_a_comparable_positive_base_and_support_drilldown(self):
        data = dataset([client("a"), client("b", town=RIO), client("c", town=UBERLANDIA)], [
            movement("a-old", "a", 100, "2023-03-10"), movement("a-new", "a", 60),
            movement("b-old", "b", 20, "2023-03-10"),
            movement("c-old", "c", -10, "2023-03-10", kind="devolucao"),
        ])
        geo = analysis(data)
        falls = keyed(geo.summary()["opportunities"]["declines"])
        self.assertEqual((falls[BH["ibge"]]["value"], falls[BH["ibge"]]["delta"],
                          falls[BH["ibge"]]["percent"]), (60, -40, -40))
        self.assertEqual(falls[RIO["ibge"]]["percent"], -100)
        self.assertEqual(set(falls), {BH["ibge"], RIO["ibge"]})
        rows = geo.records("clientes", locality=RIO["ibge"])["items"]
        self.assertEqual([row["id"] for row in rows], ["b"])
        data["cobertura"]["inicio"] = "2023-03-11"
        self.assertEqual(analysis(data).summary()["opportunities"]["declines"], [])

    def test_leap_day_partial_months_and_unavailable_ranges(self):
        data = dataset([client("a")], [
            movement("current", "a", 40, "2024-02-29"), movement("previous", "a", 20, "2023-02-28"),
            movement("excluded", "a", 900, "2023-03-01"),
        ])
        series = analysis(data, start="2024-02-29", end="2024-02-29").series()
        self.assertEqual(series["kind"], "bar")
        self.assertEqual(series["change"], 100)
        self.assertEqual([(row["key"], row["current"], row["previous"], row["partial"])
                          for row in series["points"]], [("2024-02-29", 40, 20, False)])
        both = analysis(data, start="2024-02-28", end="2024-02-29").series()
        self.assertEqual([row["previous"] for row in both["points"]], [20, None])
        self.assertEqual(both["change"], 100)
        past = analysis(data, start="2021-01-01", end="2021-01-31")
        self.assertEqual(past.summary()["coverage"], "unavailable")
        self.assertIsNone(past.series()["points"][0]["current"])
        incomplete = {**data, "cobertura": {**data["cobertura"], "inicio": "2023-02-28"}}
        series = analysis(incomplete, start="2024-02-10", end="2024-03-01").series()
        self.assertEqual(series["kind"], "line")
        self.assertEqual(series["points"][0]["previous"], 20)
        self.assertEqual(series["points"][1]["previous"], 900)
        self.assertTrue(all(row["partial"] for row in series["points"]))
        self.assertIsNone(series["change"])
        history = analysis(data, start=None).series()
        self.assertEqual(history["kind"], "line")
        self.assertEqual((history["points"][0]["key"], history["points"][-1]["key"]), ("2022-01", "2024-03"))
        self.assertIsNone(history["change"])

    def test_series_tracks_fiscal_sales_independent_of_map_metric(self):
        data = dataset([client("a"), client("b")], [
            movement("one", "a", 10, "2024-02-10"), movement("two", "a", 10),
            movement("three", "b", 10, "2023-02-10"),
        ])
        series = analysis(data, start="2024-02-01", metric="compradores").series()
        self.assertEqual([row["current"] for row in series["points"]], [10, 10])
        self.assertEqual(series["change"], 100)
        self.assertEqual(series, analysis(data, start="2024-02-01", metric="carteira").series())

    def test_civil_comparison_cuts_previous_months_on_the_same_boundary(self):
        data = dataset([client("a")], [
            movement("one", "a", 50, "2024-12-20"), movement("two", "a", 40, "2025-01-05"),
            movement("prior", "a", 30, "2023-12-20"), movement("prior-2", "a", 15, "2024-01-05"),
            movement("outside", "a", 500, "2024-01-06"),
            movement("outside-2", "a", 500, "2023-12-19"),
        ], fim="2025-12-31")
        series = analysis(data, start="2024-12-20", end="2025-01-05").series()
        self.assertEqual(series["kind"], "line")
        self.assertEqual(series["change"], 100)
        self.assertEqual([(row["key"], row["current"], row["previous"], row["partial"])
                          for row in series["points"]], [("2024-12", 50, 30, True), ("2025-01", 40, 15, True)])


class RecordsAndSellerTest(unittest.TestCase):
    def test_records_and_export_share_search_sort_filters_and_optional_metadata(self):
        data = dataset([client("a", "Álvaro", clienteRef="A-1", atualizadoEm="2024-03-16T08:00:00"),
                        client("b", "Alvaro", clienteRef="B-1"), client("c", "Zélia", town=RIO)], [
            movement("nf-1", "a", 10), movement("nf-2", "b", 20), movement("nf-3", "c", 30),
        ])
        geo = analysis(data)
        query = {"search": " alVARO ", "sort": "venda", "descending": True, "locality": BH["ibge"]}
        self.assertEqual(geo.records("clientes", page=2, page_size=1, **query)["items"][0]["id"], "a")
        exported = geo.export("clientes", **query)
        self.assertEqual(exported, geo.records("clientes", page=8, page_size=None, **query))
        self.assertEqual(exported["total"], 2)
        self.assertEqual([row["clienteRef"] for row in exported["items"]], ["B-1", "A-1"])
        self.assertEqual(exported["items"][1]["atualizadoEm"], "2024-03-16T08:00:00")
        self.assertEqual(geo.records("vendas", search="nf-1")["items"][0]["clienteRef"], "A-1")
        self.assertEqual(geo.records("clientes", page=99)["items"], [])
        self.assertEqual(seller_geography(data, uf="MG", cidade=BH["ibge"])["items"][0],
                         {"id": "a", "nome": "Álvaro"})

    def test_read_methods_leave_the_dataset_and_later_results_intact(self):
        data = dataset([client("a", owners=[person("O")])], [movement("nt", "a", 10)])
        geo = analysis(data)
        result = geo.summary()
        result["locations"][0]["value"] = -100
        geo.records("clientes")["items"][0]["nome"] = "Outro"
        self.assertEqual(geo.summary()["locations"][0]["value"], 10)
        self.assertEqual(geo.options()["clients"], [{"key": "a", "label": "a"}])
        self.assertEqual(data["clientes"][0]["responsaveis"], [person("O")])

    def test_seller_city_map_is_unpaged_and_name_search_counts_people(self):
        towns = [{"ibge": f"31{i:05d}", "cidade": f"Município {i:02d}", "uf": "MG"} for i in range(1, 24)]
        clients = [client(f"p{i:02d}", f"Pessoa {i:02d}", town=town)
                   for i, town in enumerate(towns[:21])]
        for i in range(24):
            clients.append(client(f"ana-{i:02d}", f"Ána {i:02d}", town=towns[0], clienteRef="privado"))
        served = [*clients, client("rj", town=RIO)]
        sales = [movement(row["id"], row["id"], 10, "2023-05-10") for row in served]
        data = dataset([*served, clients[0], client("prospect", town=towns[-1])],
                       sales, towns=[*towns, RIO])
        all_states = seller_geography(data)
        self.assertEqual(all_states["total"], 46)
        self.assertEqual(keyed(all_states["states"])["MG"]["value"], 45)
        uf = seller_geography(data, uf="MG", page=2)
        self.assertEqual((uf["total"], len(uf["cities"]), uf["cityTotal"]), (45, 1, 21))
        self.assertEqual(len(uf["cityMap"]), 23)
        self.assertEqual(keyed(uf["cityMap"])[towns[-1]["ibge"]]["value"], 0)
        city_search = seller_geography(data, uf="MG", search=" municipio 01 ")
        self.assertEqual((city_search["cityTotal"], city_search["total"], city_search["items"]), (1, 45, []))
        self.assertEqual(city_search["cities"], [keyed(uf["cityMap"])[towns[0]["ibge"]]])
        selected = seller_geography(data, uf="MG", cidade=towns[0]["ibge"], page=2, search="ana")
        self.assertEqual((selected["total"], selected["cityTotal"], len(selected["items"])), (45, 24, 4))
        self.assertEqual(selected["items"][0], {"id": "ana-20", "nome": "Ána 20"})
        self.assertEqual(selected["cityMap"], uf["cityMap"])

    def test_seller_only_served_through_today_and_no_names_without_both_geo_keys(self):
        today = date.today()
        future = (today + timedelta(days=1)).isoformat()
        customers = [client("served", "Úrsula"), client("remote", "Úrsula", town=RIO),
                     client("future"), client("marketplace"), client("zero"), client("returned")]
        data = dataset(customers, [
            movement("serv-1", "served", 20, today.isoformat(), sellers=[person("s1", kind="external")]),
            movement("serv-2", "remote", 50, sellers=[person("s2", status="inactive")]),
            movement("future", "future", 30, future),
            movement("ml", "marketplace", 100, channel="mercado_livre"),
            movement("zero", "zero", 100), movement("zero", "zero", -100),
            movement("return", "returned", -3, kind="devolucao", channel="nao_classificado"),
        ])
        overview = seller_geography(data, cidade=BH["ibge"], search="ursula")
        self.assertEqual((overview["total"], overview["cityTotal"], overview["items"]), (2, 0, []))
        selected = seller_geography(data, uf="MG", cidade=BH["ibge"], search="ursula")
        self.assertEqual((selected["total"], selected["cityTotal"], selected["cities"]), (1, 1, []))
        self.assertEqual(selected["items"], [{"id": "served", "nome": "Úrsula"}])
        none = seller_geography(data, uf="MG", cidade=RIO["ibge"], page=30)
        self.assertEqual((none["total"], none["cityTotal"], none["items"]), (1, 0, []))

    def test_seller_global_list_keeps_total_for_clients_without_an_openable_city(self):
        opaque = {"ibge": None, "cidade": "Localidade fora da malha", "uf": "MG"}
        data = dataset([client("bh"), client("opaque", town=opaque), client("abroad", town=opaque, country="UY")],
                       [movement(key, key, 10) for key in ("bh", "opaque", "abroad")])
        overview = seller_geography(data)
        self.assertEqual((overview["total"], overview["cityTotal"], overview["items"]), (3, 1, []))
        self.assertEqual([row["key"] for row in overview["cities"]], [BH["ibge"]])
        state = seller_geography(data, uf="MG", search="fora da malha")
        self.assertEqual(state["cityTotal"], 1)
        names = seller_geography(data, uf="MG", cidade=state["cities"][0]["key"])
        self.assertEqual(names["items"], [{"id": "opaque", "nome": "opaque"}])


if __name__ == "__main__":
    unittest.main()
