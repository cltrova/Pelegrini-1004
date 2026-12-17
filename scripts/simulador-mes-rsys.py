"""Read the current month through the VPS without updating shared replicas."""
from calendar import monthrange
from contextlib import closing
from datetime import datetime, timedelta
import json
from os import environ
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
from time import sleep
from zoneinfo import ZoneInfo

from pymssql import OperationalError

from carregar_pedidos_faturados import (
    _atualizar_fatos, _gravar_metas, _gravar_pagina, _leitura, preparar,
)
from consulta_pedidos_faturados import consultar
from pedidos_faturados_rsys import ler_paginas
from produtos_rsys import iniciar_snapshot, linhas
from sincronizar_produtos import conectar


def dados_do_mes(empresa, mes_inicio):
    filial = {'1004': 1, '10041': 2}[empresa]
    hoje = datetime.now(ZoneInfo('America/Sao_Paulo')).date()
    inicio = hoje.replace(day=1)
    fim_mes = hoje.replace(day=monthrange(hoje.year, hoje.month)[1])
    fim_exclusivo = hoje + timedelta(days=1)
    if mes_inicio != inicio.isoformat():
        raise ValueError('O recorte precisa ser o mês atual do RSYS')

    def abrir_origem():
        credencial = Path(environ.get('CREDENTIALS_DIRECTORY', '/run/credentials/pelegrini-produtos-vps.service')) / 'sql.json'
        try:
            return conectar(credencial, empresa, timeout=80, porta_tunel=15007)
        except OperationalError as erro:
            # O túnel pode fechar a sessão TDS antes de concluir o login.
            if not erro.args or erro.args[0] not in (20002, 20017):
                raise
        sleep(0.5)
        return conectar(credencial, empresa, timeout=80, porta_tunel=15007)

    with closing(abrir_origem()) as origem, closing(origem.cursor()) as cursor:
        captura, projecao = iniciar_snapshot(cursor, empresa, exigir_ct=False)
        itens = list(linhas(cursor, projecao, filial, inicio=inicio, fim_exclusivo=fim_exclusivo))
        cursor.execute('ROLLBACK')

    with TemporaryDirectory(prefix='pelegrini-meta-mes-') as temporario:
        diretorio = Path(temporario)
        arquivo = diretorio / f'faturados-{empresa}-{filial}.sqlite'
        with closing(sqlite3.connect(arquivo)) as base:
            preparar(base)
            with _leitura(abrir_origem, empresa, None) as (cursor, (identidade, versao, origem_metas)):
                notas = set()
                with base:
                    _gravar_metas(base, cursor, inicio.strftime('%Y-%m'))
                    for pagina in ler_paginas(cursor, empresa, filial, inicio, fim_exclusivo):
                        _gravar_pagina(base, pagina)
                        notas.update((int(linha[2]), int(linha[3])) for linha in pagina)
                    _atualizar_fatos(base, notas)
                    base.execute('INSERT INTO estado VALUES(1,?,?,?,?,?,NULL,?,1)',
                                 (empresa, filial, identidade, versao, origem_metas.isoformat(), hoje.isoformat()))

        metas = consultar(diretorio, empresa, filial, inicio=inicio, fim=fim_mes,
                          visao='metas', agora=origem_metas, usar_preparada=False)

    return {'rows': itens, 'goal': metas['dados'], 'stamp': captura.origem, 'goalStamp': origem_metas}


def serializar(valor):
    return valor.isoformat() if hasattr(valor, 'isoformat') else str(valor)


if __name__ == '__main__':
    print(json.dumps(dados_do_mes(sys.argv[1], sys.argv[2]), default=serializar))
