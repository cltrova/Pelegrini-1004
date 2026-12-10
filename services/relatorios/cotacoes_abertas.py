"""Consulta de cotações abertas usada pelo portal autenticado."""
import argparse
from contextlib import closing
from datetime import date, datetime, timezone
import gzip
from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import logging
from pathlib import Path
from re import fullmatch
from shutil import copyfileobj
import sqlite3
from tempfile import SpooledTemporaryFile
from threading import BoundedSemaphore
from time import perf_counter
from urllib.parse import parse_qs, urlsplit

from servidor import aceita_gzip, linhas_json
from sincronizar_produtos import conectar

ROTA = '/interno/relatorios/cotacoes-abertas'
ROTA_PERDAS = '/interno/relatorios/vendas-perdidas'
ESCOPOS = {'1004': (1, 11), '10041': (2, 252)}
SQL = Path(__file__).with_suffix('.sql').read_text(encoding='utf-8')
# Compartilha os critérios de cotação aberta e as restrições do usuário RSYS com a lista.
_inicio_filtros = SQL.index('from  Pedidos P')
SQL_DETALHE = (
    'SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 1000;\n'
    + SQL[:SQL.index('SELECT P.CodPedido,')]
    + '''DECLARE @pedido int = %s;
        SELECT Q.ValorTotalPedido, M.NumLancamento, M.CodProduto, M.Descricao,
               M.QuantAtendida, M.ValorUnitario, M.ValorTotal
        FROM dbo.Pedidos Q
        LEFT JOIN dbo.MovEstoque M ON M.Empresa=Q.Empresa AND M.CodPedido=Q.CodPedido
        WHERE Q.Empresa=@filial AND Q.CodPedido=@pedido AND EXISTS (SELECT 1
    '''
    + SQL[_inicio_filtros:SQL.index('Order by\n')].replace(
        'where (P.TipoPedido = 2)', 'where P.CodPedido = @pedido AND (P.TipoPedido = 2)', 1)
    + ') ORDER BY M.NumSeqItem, M.NumLancamento OPTION (MAXDOP 1, RECOMPILE);'
)


def filtros_periodo(params):
    empresa = params['cod_empresa_bi']
    filial, usuario = ESCOPOS[empresa]
    inicio, fim = (date.fromisoformat(params[k]) for k in ('data_ini', 'data_fim'))
    vendedor = int(params['vendedor']) if 'vendedor' in params else None
    cliente = params.get('cliente', '').strip()
    if fim < inicio or len(cliente) > 7 or (vendedor is not None and vendedor < 0):
        raise ValueError('Filtro inválido')
    return empresa, filial, usuario, inicio, fim, vendedor, cliente


def consultar(credencial, tunel, params):
    empresa, filial, usuario, inicio, fim, vendedor, cliente = filtros_periodo(params)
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


def consultar_detalhe(credencial, tunel, empresa, pedido):
    filial, usuario = ESCOPOS[empresa]
    with closing(conectar(credencial, empresa, timeout=3, porta_tunel=tunel)) as db, closing(db.cursor()) as cursor:
        cursor.execute(SQL_DETALHE, (None, None, filial, usuario, '', 'Z999999', pedido))
        linhas = cursor.fetchall()
    if not linhas:
        return None
    return {
        'cod_empresa_bi': empresa, 'numero_cotacao': str(pedido), 'valor_total': linhas[0][0],
        'itens': [
            {'id': lancamento, 'codigo': str(codigo).strip() if codigo is not None else '',
             'descricao': (descricao or '').strip(), 'quantidade': quantidade,
             'valor_unitario': unitario, 'valor_total': total}
            for _, lancamento, codigo, descricao, quantidade, unitario, total in linhas
            if lancamento is not None
        ],
    }


def servidor(token, credencial, tunel, porta, historico=None, vendas_perdidas=None):
    acesso = ('Bearer ' + token).encode('ascii')
    consultas = BoundedSemaphore(1)
    detalhes = BoundedSemaphore(2)

    class Consulta(BaseHTTPRequestHandler):
        timeout = 8

        def log_message(self, *_args):
            pass

        def cabecalhos(self, status, tamanho, *, origem=None, tempo=None, compactar=False):
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Cache-Control', 'private, no-store')
            self.send_header('Content-Length', str(tamanho))
            if compactar:
                self.send_header('Content-Encoding', 'gzip')
            if origem:
                self.send_header('X-Data-As-Of', origem.isoformat())
                self.send_header('Server-Timing', f'cotacoes;dur={tempo:.1f}')
            self.end_headers()

        def enviar(self, status, dados, *, origem=None, tempo=None):
            corpo = linhas_json(dados).encode('utf-8')
            compactar = origem and aceita_gzip(self.headers.get('Accept-Encoding', ''))
            if compactar:
                corpo = gzip.compress(corpo, compresslevel=3, mtime=0)
            self.cabecalhos(status, len(corpo), origem=origem, tempo=tempo, compactar=compactar)
            self.wfile.write(corpo)

        def enviar_periodo(self, params, perdas=False):
            if perdas:
                from vendas_perdidas_historico import gravar_periodo
                pasta, prefixo = vendas_perdidas, 'perdas'
            else:
                from cotacoes_historico import gravar_periodo
                pasta, prefixo = historico, 'cotacoes'
            empresa, _, _, inicio, fim, vendedor, cliente = filtros_periodo(params)
            if not consultas.acquire(timeout=1):
                return self.enviar(503, {'code': 'DATA_UNAVAILABLE'})
            try:
                comeco = perf_counter()
                compactar = aceita_gzip(self.headers.get('Accept-Encoding', ''))
                arquivo = pasta / f'{prefixo}-{empresa}.sqlite'
                with SpooledTemporaryFile(max_size=1024 * 1024) as corpo:
                    try:
                        if compactar:
                            with gzip.GzipFile(fileobj=corpo, mode='wb', compresslevel=3, mtime=0) as destino:
                                origem = gravar_periodo(arquivo, empresa, inicio, fim, vendedor, cliente, destino)
                        else:
                            origem = gravar_periodo(arquivo, empresa, inicio, fim, vendedor, cliente, corpo)
                    except (OSError, ValueError, sqlite3.Error):
                        return self.enviar(503, {'code': 'DATA_UNAVAILABLE'})
                    self.cabecalhos(200, corpo.tell(), origem=origem, compactar=compactar,
                                    tempo=(perf_counter() - comeco) * 1000)
                    corpo.seek(0)
                    copyfileobj(corpo, self.wfile, length=64 * 1024)
            except (BrokenPipeError, ConnectionResetError, TimeoutError):
                pass
            finally:
                consultas.release()

        def enviar_detalhe(self, params):
            if set(params) != {'cod_empresa_bi', 'cotacao'} or params['cod_empresa_bi'] not in ESCOPOS:
                raise ValueError('Filtro de cotação inválido')
            numero = params['cotacao']
            if not fullmatch(r'[1-9][0-9]{0,9}', numero) or int(numero) > 2_147_483_647:
                raise ValueError('Número de cotação inválido')
            if credencial is None or tunel is None or not detalhes.acquire(blocking=False):
                return self.enviar(503, {'code': 'DATA_UNAVAILABLE'})
            try:
                inicio = perf_counter()
                dados = consultar_detalhe(credencial, tunel, params['cod_empresa_bi'], int(numero))
                if dados is None:
                    return self.enviar(404, {'code': 'NOT_FOUND'})
                return self.enviar(200, dados, origem=datetime.now(timezone.utc),
                                   tempo=(perf_counter() - inicio) * 1000)
            finally:
                detalhes.release()

        def do_GET(self):
            url = urlsplit(self.path)
            if url.path not in (ROTA, ROTA_PERDAS):
                return self.enviar(404, {'code': 'NOT_FOUND'})
            autorizacao = self.headers.get_all('Authorization', [])
            if len(autorizacao) != 1 or not compare_digest(autorizacao[0].encode('latin1'), acesso):
                return self.enviar(401, {'code': 'UNAUTHORIZED'})
            try:
                pares = parse_qs(url.query, keep_blank_values=True, max_num_fields=5)
                if set(pares) - {'cod_empresa_bi', 'data_ini', 'data_fim', 'cliente', 'vendedor', 'historico', 'offset', 'cotacao'} or any(
                    len(valores) != 1 for valores in pares.values()
                ):
                    raise ValueError('Filtro desconhecido ou repetido')
                params = {chave: valores[0] for chave, valores in pares.items()}
                if url.path == ROTA_PERDAS:
                    if {'historico', 'offset', 'cotacao'} & params.keys():
                        raise ValueError('Filtro inválido para Vendas Perdidas')
                    if vendas_perdidas is None:
                        return self.enviar(503, {'code': 'DATA_UNAVAILABLE'})
                    return self.enviar_periodo(params, perdas=True)
                if 'cotacao' in params:
                    return self.enviar_detalhe(params)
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
                if historico is not None:
                    return self.enviar_periodo(params)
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
    parser.add_argument('--tunel', type=int)
    parser.add_argument('--token-file', type=Path, required=True)
    parser.add_argument('--sql', type=Path)
    parser.add_argument('--historico', type=Path)
    parser.add_argument('--vendas-perdidas', type=Path)
    args = parser.parse_args()
    if args.historico is None and (args.sql is None or args.tunel is None):
        parser.error('Configure a réplica local ou a credencial e o túnel SQL.')
    with servidor(args.token_file.read_text(encoding='ascii').strip(), args.sql, args.tunel, args.porta,
                  args.historico, args.vendas_perdidas) as api:
        api.serve_forever()
