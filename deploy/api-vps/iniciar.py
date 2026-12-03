"""Inicia a API RSYS na VPS. As conexões vão pelo túnel em loopback."""
import argparse
import asyncio
import json
import os
from pathlib import Path
import re

import pyodbc
import uvicorn
from starlette.responses import JSONResponse


BANCO_PADRAO = 'RSYS2003_CT'


def conectar_pelo_tunel(dados):
    original = pyodbc.connect
    bancos = set(dados['databases'])

    def escapar(valor):
        return '{' + valor.replace('}', '}}') + '}'

    def conectar(dsn, *args, **kwargs):
        indicado = re.search(r'(?:^|;)DATABASE\s*=\s*([^;]+)', dsn, re.IGNORECASE)
        banco = indicado.group(1).strip('{} ') if indicado else BANCO_PADRAO
        if banco not in bancos:
            raise ValueError('Banco fora das filiais permitidas')
        # O túnel SSH já protege o transporte até a rede do RSYS.
        conexao = (
            'DRIVER={FreeTDS};SERVER=127.0.0.1;PORT=15007;TDS_Version=7.4;'
            'Encryption=off;ClientCharset=UTF-8;ApplicationIntent=ReadOnly;'
            f'DATABASE={banco};UID={escapar(dados["user"])};PWD={escapar(dados["password"])};'
            'APP=T2A-Pelegrini-API-VPS;'
        )
        kwargs.setdefault('timeout', 5)
        kwargs['readonly'] = True
        return original(conexao, *args, **kwargs)

    return conectar


def configurar(arquivo):
    dados = json.loads(arquivo.read_text())
    if set(dados['databases']) != {'RSYS2003_CT', 'RSYS2003_PELEGRINI'} or dados['application_intent'].lower() != 'readonly':
        raise ValueError('Escopo da credencial RSYS inválido')
    os.environ.update(
        DB_HOST='127.0.0.1',
        DB_PORT='15007',
        DB_NAME=BANCO_PADRAO,
        DB_USER=dados['user'],
        DB_PASSWORD=dados['password'],
        ODBC_DRIVER='FreeTDS',
    )
    pyodbc.connect = conectar_pelo_tunel(dados)


def limitar_consultas(app):
    sql = asyncio.Semaphore(1)

    @app.middleware('http')
    async def consultar(request, responder):
        if request.method != 'GET':
            return JSONResponse({'detail': 'Método não permitido'}, status_code=405)
        if request.url.path == '/openapi.json':
            return await responder(request)
        try:
            await asyncio.wait_for(sql.acquire(), timeout=5)
        except TimeoutError:
            return JSONResponse({'detail': 'Outra leitura está em andamento'}, status_code=503)
        try:
            return await responder(request)
        finally:
            sql.release()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--porta', type=int, default=18340)
    parser.add_argument('--credencial', type=Path, default=Path('/run/api-credentials/sql.json'))
    parser.add_argument('--inventario', action='store_true')
    args = parser.parse_args()
    if not args.inventario:
        configurar(args.credencial)
    from core.app.main import app

    if args.inventario:
        for rota, metodos in sorted(app.openapi()['paths'].items()):
            print(','.join(sorted(m.upper() for m in metodos if m != 'parameters')), rota)
    else:
        limitar_consultas(app)
        uvicorn.run(app, host='127.0.0.1', port=args.porta, lifespan='off',
                    access_log=False, limit_concurrency=6)
