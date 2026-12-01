"""Consulta de cotações abertas usada pelo portal autenticado."""
import argparse
from contextlib import closing
from datetime import date, datetime, timezone
import gzip
from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import logging
from pathlib import Path
from threading import BoundedSemaphore
from time import perf_counter
from urllib.parse import parse_qs, urlsplit

from servidor import aceita_gzip, linhas_json
from sincronizar_produtos import conectar

ROTA = '/interno/relatorios/cotacoes-abertas'
ESCOPOS = {'1004': (1, 11), '10041': (2, 252)}
SQL = Path(__file__).with_suffix('.sql').read_text(encoding='utf-8')


def consultar(credencial, tunel, params):
    empresa = params['cod_empresa_bi']
    filial, usuario = ESCOPOS[empresa]
    inicio, fim = (date.fromisoformat(params[k]) for k in ('data_ini', 'data_fim'))
    vendedor = int(params['vendedor']) if 'vendedor' in params else None
    cliente = params.get('cliente', '').strip()
    if fim < inicio or len(cliente) > 7 or (vendedor is not None and vendedor < 0):
        raise ValueError('Filtro inválido')
    origem = datetime.now(timezone.utc)
    with closing(conectar(credencial, empresa, timeout=8, porta_tunel=tunel)) as db, closing(db.cursor()) as cursor:
        cursor.execute(SQL, (inicio, fim, filial, usuario, cliente, cliente or 'Z999999'))
        linhas = cursor.fetchall()
    return [
        {'CodCotacao': pedido, 'NumeroCotacao': pedido, 'DataCotacao': data,
         'CodCliente': codigo, 'NomeCliente': nome, 'CodVendedor': interno or externo,
         'NomeVendedor': (nome_interno if interno else nome_externo) or '',
         'ValorTotal': valor, 'Status': 'aberta', 'Margem': margem,
         'telefone1': telefone1, 'telefone2': telefone2, 'email': email}
        for pedido, data, codigo, nome, interno, externo, nome_interno, nome_externo,
            valor, margem, telefone1, telefone2, email in linhas
        if vendedor is None or vendedor == (interno or externo or 0)
    ], origem


def servidor(token, credencial, tunel, porta, historico=None):
    acesso = ('Bearer ' + token).encode('ascii')
    consultas = BoundedSemaphore(1)

    class Consulta(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def enviar(self, status, dados, *, origem=None, tempo=None):
            corpo = linhas_json(dados).encode('utf-8')
            compactar = origem and aceita_gzip(self.headers.get('Accept-Encoding', ''))
            if compactar:
                corpo = gzip.compress(corpo, compresslevel=3, mtime=0)
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Cache-Control', 'private, no-store')
            self.send_header('Content-Length', str(len(corpo)))
            if compactar:
                self.send_header('Content-Encoding', 'gzip')
            if origem:
                self.send_header('X-Data-As-Of', origem.isoformat())
                self.send_header('Server-Timing', f'sql;dur={tempo:.1f}')
            self.end_headers()
            self.wfile.write(corpo)

        def do_GET(self):
            url = urlsplit(self.path)
            if url.path != ROTA:
                return self.enviar(404, {'code': 'NOT_FOUND'})
            autorizacao = self.headers.get_all('Authorization', [])
            if len(autorizacao) != 1 or not compare_digest(autorizacao[0].encode('latin1'), acesso):
                return self.enviar(401, {'code': 'UNAUTHORIZED'})
            try:
                pares = parse_qs(url.query, keep_blank_values=True, max_num_fields=5)
                if set(pares) - {'cod_empresa_bi', 'data_ini', 'data_fim', 'cliente', 'vendedor', 'historico', 'offset'} or any(
                    len(valores) != 1 for valores in pares.values()
                ):
                    raise ValueError('Filtro desconhecido ou repetido')
                params = {chave: valores[0] for chave, valores in pares.items()}
                if 'historico' in params:
                    if params['historico'] != '1' or set(params) - {'historico', 'cod_empresa_bi', 'offset'}:
                        raise ValueError('Filtro histórico inválido')
                    if historico is None:
                        return self.enviar(503, {'code': 'DATA_UNAVAILABLE'})
                    empresa = params['cod_empresa_bi']
                    if empresa not in ESCOPOS:
                        raise ValueError('Empresa inválida')
                    offset = int(params.get('offset', 0))
                    if offset < 0:
                        raise ValueError('Página inválida')
                    from cotacoes_historico import pagina
                    inicio = perf_counter()
                    try:
                        dados = pagina(historico / f'cotacoes-{empresa}.sqlite', empresa, offset)
                    except (OSError, ValueError):
                        return self.enviar(503, {'code': 'DATA_UNAVAILABLE'})
                    origem = dados.pop('origem')
                    return self.enviar(200, dados, origem=origem, tempo=(perf_counter() - inicio) * 1000)
                if 'offset' in params:
                    raise ValueError('Página sem consulta histórica')
                with consultas:
                    inicio = perf_counter()
                    dados, origem = consultar(credencial, tunel, params)
                    tempo = (perf_counter() - inicio) * 1000
            except (KeyError, ValueError):
                return self.enviar(422, {'code': 'INVALID_FILTER'})
            except Exception as erro:
                logging.warning('Falha na consulta de cotações: %s', type(erro).__name__)
                return self.enviar(503, {'code': 'DATA_UNAVAILABLE'})
            self.enviar(200, dados, origem=origem, tempo=tempo)

    return ThreadingHTTPServer(('127.0.0.1', porta), Consulta)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--porta', type=int, default=8336)
    parser.add_argument('--tunel', type=int, required=True)
    parser.add_argument('--token-file', type=Path, required=True)
    parser.add_argument('--sql', type=Path, required=True)
    parser.add_argument('--historico', type=Path)
    args = parser.parse_args()
    with servidor(args.token_file.read_text(encoding='ascii').strip(), args.sql, args.tunel, args.porta, args.historico) as api:
        api.serve_forever()
