import json
import unittest
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient

from oficinas import carregar_catalogo
from oficinas_gateway import PaginaHistorico, app


class OficinasGatewayTest(unittest.TestCase):
    rota = "/operacional/visitas/oficinas"
    escopo = {"cod_empresa_bi": "10041", "filial_id": "chevrolet"}
    headers = {"Authorization": "Bearer sessao-teste"}

    def setUp(self):
        self.client = TestClient(app)
        self.oficina = carregar_catalogo()["oficinas"][0]

    def relatorio(self, id_, *, cnpj="", filial="chevrolet"):
        return {"id": str(id_), "cnpj": cnpj, "nome_cliente": "Outra oficina",
                "cidade": "Uberlândia", "filial_id": filial, "cod_empresa_bi": "1004",
                "data_visita": date(2026, 11, 24).isoformat()}

    def test_recusa_pedido_sem_sessao_sem_consultar_historico(self):
        with patch("oficinas_gateway.consultar_pagina") as consultar:
            resposta = self.client.get(self.rota, params=self.escopo)
        self.assertEqual(resposta.status_code, 401)
        self.assertEqual(resposta.headers["Cache-Control"], "private, no-store")
        consultar.assert_not_called()

    def test_cruza_todas_as_paginas_com_a_sessao_original(self):
        paginas = [
            PaginaHistorico.model_validate({"total": 101, "relatorios": [self.relatorio(id_) for id_ in range(101, 1, -1)]}),
            PaginaHistorico.model_validate({"total": 101, "relatorios": [self.relatorio(1, cnpj=self.oficina["cnpj"])]}),
        ]
        with patch("oficinas_gateway.consultar_pagina", side_effect=paginas) as consultar:
            resposta = self.client.get(self.rota, headers=self.headers, params={**self.escopo,
                                        "busca": self.oficina["cnpj"], "status": "visitada"})
        self.assertEqual(resposta.status_code, 200)
        resultado = resposta.json()
        self.assertEqual(resultado["total"], 1)
        self.assertEqual(resultado["oficinas"][0]["status"], "visitada")
        self.assertEqual(resultado["oficinas"][0]["ultima_visita"], "2026-11-24")
        self.assertEqual([call.args[3] for call in consultar.call_args_list], [0, 100])
        self.assertTrue(all(call.args[:3] == ("10041", "chevrolet", "Bearer sessao-teste")
                            for call in consultar.call_args_list))

    def test_historico_incompleto_nao_resulta_em_sem_visita(self):
        pagina = PaginaHistorico.model_validate({"total": 1, "relatorios": []})
        with patch("oficinas_gateway.consultar_pagina", return_value=pagina) as consultar:
            resposta = self.client.get(self.rota, headers=self.headers, params=self.escopo)
        self.assertEqual(resposta.status_code, 503)
        self.assertEqual(consultar.call_count, 2)

    def test_repassa_a_autorizacao_e_respeita_o_bloqueio_do_rsys(self):
        with patch("oficinas_gateway.HTTPConnection") as transporte:
            conexao = transporte.return_value
            conexao.getresponse.return_value = Mock(status=403)
            resposta = self.client.get(self.rota, headers=self.headers, params=self.escopo)
        self.assertEqual(resposta.status_code, 403)
        self.assertNotIn("oficinas", resposta.json())
        self.assertEqual(transporte.call_args.args, ("127.0.0.1", 15005))
        metodo, url = conexao.request.call_args.args
        consulta = urlsplit(url)
        self.assertEqual(metodo, "GET")
        self.assertEqual(consulta.path, "/operacional/visitas/relatorios")
        self.assertEqual(parse_qs(consulta.query), {"escopo": ["gerencia"], "cod_empresa_bi": ["10041"],
                                                   "filial_id": ["chevrolet"], "offset": ["0"], "limit": ["100"]})
        self.assertEqual(conexao.request.call_args.kwargs["headers"]["Authorization"], self.headers["Authorization"])

    def test_dado_de_outra_filial_nao_e_exposto(self):
        pagina = PaginaHistorico.model_validate({"total": 1, "relatorios": [self.relatorio(1, filial="transmissao")]})
        with patch("oficinas_gateway.consultar_pagina", return_value=pagina):
            resposta = self.client.get(self.rota, headers=self.headers, params=self.escopo)
        self.assertEqual(resposta.status_code, 503)

    def test_busca_do_visitador_encaminha_so_a_sessao_da_visita_e_os_proprios_cadastros(self):
        rota_busca = f"{self.rota}/busca"
        self.assertEqual(self.client.get(rota_busca, params=self.escopo).status_code, 401)
        cookie = "pelegrini_visitas=" + "A" * 43
        headers = {"Cookie": f"outro_cookie=segredo; {cookie}"}
        sessao = {"perfil": "visitador", "filiais": [self.escopo], "troca_senha_pendente": False}
        historico = {"total": 2, "relatorios": [
            {**self.relatorio(2, cnpj=self.oficina["cnpj"], filial="transmissao"), "nome_cliente": "Nome de outra filial"},
            {**self.relatorio(1, cnpj=self.oficina["cnpj"]), "nome_cliente": "Nome no meu cadastro"},
        ]}
        with patch("oficinas_gateway.HTTPConnection") as transporte:
            conexao = transporte.return_value
            conexao.getresponse.side_effect = [Mock(status=200, read=Mock(return_value=json.dumps(d).encode()))
                                               for d in (sessao, historico)]
            resposta = self.client.get(rota_busca, params={**self.escopo, "busca": "meu cadastro"}, headers=headers)
        self.assertEqual(resposta.status_code, 200, resposta.text)
        oficina, = resposta.json()["oficinas"]
        self.assertEqual(oficina["nome_cadastrado"], "Nome no meu cadastro")
        self.assertNotIn("status", oficina)
        self.assertEqual(resposta.headers["Cache-Control"], "private, no-store")
        sessao_call, relatorios_call = conexao.request.call_args_list
        self.assertEqual(sessao_call.args[1], "/operacional/visitas/sessao")
        self.assertEqual(parse_qs(urlsplit(relatorios_call.args[1]).query)["escopo"], ["meus"])
        for call in (sessao_call, relatorios_call):
            self.assertEqual(call.kwargs["headers"]["Cookie"], cookie)
            self.assertNotIn("Authorization", call.kwargs["headers"])

    def test_busca_recusa_visitador_com_senha_pendente_sem_consultar_relatorios(self):
        sessao = {"perfil": "visitador", "filiais": [self.escopo], "troca_senha_pendente": True}
        with patch("oficinas_gateway.HTTPConnection") as transporte:
            conexao = transporte.return_value
            conexao.getresponse.return_value = Mock(status=200, read=Mock(return_value=json.dumps(sessao).encode()))
            resposta = self.client.get(f"{self.rota}/busca", params=self.escopo,
                                       headers={"Cookie": "pelegrini_visitas=" + "A" * 43})
        self.assertEqual(resposta.status_code, 403)
        self.assertEqual(conexao.request.call_count, 1)

    def test_busca_recusa_perfil_ou_filial_nao_autorizados(self):
        for perfil, filiais in [("gerencial", [self.escopo]), ("visitador", []),
                                 ("visitador", [{"cod_empresa_bi": "1004", "filial_id": "transmissao"}])]:
            with self.subTest(perfil=perfil, filiais=filiais), patch("oficinas_gateway.HTTPConnection") as transporte:
                sessao = {"perfil": perfil, "filiais": filiais, "troca_senha_pendente": False}
                conexao = transporte.return_value
                conexao.getresponse.return_value = Mock(status=200, read=Mock(return_value=json.dumps(sessao).encode()))
                resposta = self.client.get(f"{self.rota}/busca", params=self.escopo,
                                           headers={"Cookie": "pelegrini_visitas=" + "A" * 43})
                self.assertEqual(resposta.status_code, 403)
                self.assertEqual(conexao.request.call_count, 1)

    def test_busca_por_cnpj_mascarado_e_sessao_expirada(self):
        sessao = {"perfil": "visitador", "filiais": [self.escopo], "troca_senha_pendente": False}
        cnpj = self.oficina["cnpj"]
        mascara = f"{cnpj[:2]}.{cnpj[2:5]}.{cnpj[5:8]}/{cnpj[8:12]}-{cnpj[12:]}"
        with patch("oficinas_gateway.consultar_rsys", side_effect=[
            json.dumps(sessao).encode(), b'{"total":0,"relatorios":[]}',
        ]):
            resposta = self.client.get(f"{self.rota}/busca", params={**self.escopo, "busca": mascara},
                                       headers={"Cookie": "pelegrini_visitas=" + "A" * 43})
        self.assertEqual(resposta.status_code, 200)
        self.assertEqual([row["cnpj"] for row in resposta.json()["oficinas"]], [cnpj])
        self.assertNotIn("ultima_visita", resposta.json()["oficinas"][0])
        with patch("oficinas_gateway.HTTPConnection") as transporte:
            transporte.return_value.getresponse.return_value = Mock(status=401)
            resposta = self.client.get(f"{self.rota}/busca", params=self.escopo,
                                       headers={"Cookie": "pelegrini_visitas=" + "B" * 43})
        self.assertEqual(resposta.status_code, 401)

    def test_bairros_da_cidade_independem_da_pagina_e_filtram_antes_do_offset(self):
        catalogo = {
            **carregar_catalogo(),
            "oficinas": [
                {**self.oficina, "cnpj": "00000000000191", "nome_fantasia": "Oficina Alfa", "bairro": "São Jorge"},
                {**self.oficina, "cnpj": "00000000000272", "nome_fantasia": "Oficina Beta", "bairro": "SAO JORGE"},
                {**self.oficina, "cnpj": "00000000000353", "nome_fantasia": "Oficina Centro", "bairro": "Centro"},
                {**self.oficina, "cnpj": "00000000000434", "nome_fantasia": "Oficina Sem Bairro", "bairro": ""},
            ],
        }
        headers = {"Cookie": "pelegrini_visitas=" + "A" * 43}
        params = {**self.escopo, "cidade": catalogo["cidade"], "uf": catalogo["uf"],
                  "bairro": " sao jorge ", "busca": "oficina", "offset": 1, "limit": 1}
        with (patch("oficinas_gateway.carregar_catalogo", return_value=catalogo),
              patch("oficinas_gateway.verificar_sessao_visitador"),
              patch("oficinas_gateway.historico_consistente", return_value=[])):
            resposta = self.client.get(f"{self.rota}/busca", params=params, headers=headers)
            sem_resultados = self.client.get(self.rota, params={**params, "bairro": "Bairro inexistente"},
                                              headers=self.headers)
        self.assertEqual(resposta.status_code, 200, resposta.text)
        resultado = resposta.json()
        self.assertEqual(resultado["bairros"], ["Centro", "São Jorge"])
        self.assertEqual(resultado["total"], 2)
        self.assertEqual([oficina["nome"] for oficina in resultado["oficinas"]], ["Oficina Beta"])
        self.assertEqual(sem_resultados.status_code, 200, sem_resultados.text)
        self.assertEqual(sem_resultados.json()["total"], 0)
        self.assertEqual(sem_resultados.json()["bairros"], resultado["bairros"])

    def test_catalogo_e_relido_quando_uma_nova_competencia_e_instalada(self):
        original = carregar_catalogo()
        with TemporaryDirectory() as pasta:
            caminho = Path(pasta) / "catalogo_oficinas.json"
            novo = caminho.with_suffix(".tmp")
            primeiro = {**original, "oficinas": [self.oficina]}
            seguinte = {**primeiro, "competencia": "2026-12", "oficinas": [{**self.oficina, "bairro": "Bairro atualizado"}]}
            caminho.write_text(json.dumps(primeiro), encoding="utf-8")
            with patch("oficinas.CAMINHO_CATALOGO", caminho, create=True):
                self.assertEqual(carregar_catalogo()["competencia"], primeiro["competencia"])
                novo.write_text(json.dumps(seguinte), encoding="utf-8")
                novo.replace(caminho)
                self.assertEqual(carregar_catalogo()["competencia"], "2026-12")
                self.assertEqual(carregar_catalogo()["oficinas"][0]["bairro"], "Bairro atualizado")


if __name__ == "__main__":
    unittest.main()
