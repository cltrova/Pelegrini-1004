"""Materializa na VPS a abertura de todo o histórico da Carteira."""
from contextlib import closing
from datetime import date, datetime, timezone
import json
from pathlib import Path
import sqlite3
from tempfile import NamedTemporaryFile
from zoneinfo import ZoneInfo

from carregar_pedidos_faturados import estado_atual
from estoque_rsys import ESCOPOS
from historico import RelatorioVencido, VALIDADE


INICIO = date(1753, 1, 1)
FUSO = ZoneInfo('America/Sao_Paulo')


def _arquivo(diretorio, empresa, filial):
    return diretorio / f'carteira-historica-{empresa}-{filial}.json'


def _ler(arquivo, fim, identidade):
    try:
        cache = json.loads(arquivo.read_bytes())
        if cache['fim'] == fim.isoformat() and cache['identidade'] == identidade:
            cache['origem'] = datetime.fromisoformat(cache['origem'])
            return cache
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def obter(diretorio, empresa, filial, fim, identidade, agora):
    cache = _ler(_arquivo(diretorio, empresa, filial), fim, identidade)
    if cache and 0 <= (agora - cache['origem']).total_seconds() < VALIDADE.total_seconds():
        return cache
    return None


def preparar(diretorio, empresa, filial, fim):
    from consulta_pedidos_faturados import consultar

    origem = diretorio / f'faturados-{empresa}-{filial}.sqlite'
    if not origem.is_file():
        return
    with closing(sqlite3.connect(origem.as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
        estado = estado_atual(db)
    if not estado or not estado['reconciliada'] or estado['proximo'] is not None:
        return
    identidade = estado['identidade']
    versao = f"{identidade}:{estado['watermark']}@{estado['origem']}"
    arquivo = _arquivo(diretorio, empresa, filial)
    cache = _ler(arquivo, fim, identidade)
    if cache and cache['versao'] == versao:
        return
    if cache and cache['versao'].rsplit('@', 1)[0] == versao.rsplit('@', 1)[0]:
        cache.update(origem=estado['origem'], versao=versao)
    else:
        try:
            cache = consultar(diretorio, empresa, filial, inicio=INICIO, fim=fim,
                              visao='clientes', usar_preparada=False)
        except RelatorioVencido:
            return
        if not cache['versao'].startswith(f'{identidade}:'):
            return
        cache.update(fim=fim.isoformat(), identidade=identidade, origem=cache['origem'].isoformat())
    with NamedTemporaryFile('w', encoding='utf-8', dir=diretorio, delete=False) as tmp:
        caminho = Path(tmp.name)
        try:
            json.dump(cache, tmp, ensure_ascii=False, separators=(',', ':'), default=str)
            tmp.flush()
            caminho.replace(arquivo)
        finally:
            caminho.unlink(missing_ok=True)


if __name__ == '__main__':
    from argparse import ArgumentParser

    parser = ArgumentParser(description=__doc__)
    parser.add_argument('diretorio', type=Path)
    options = parser.parse_args()
    fim = datetime.now(timezone.utc).astimezone(FUSO).date()
    for empresa, escopo in ESCOPOS.items():
        for filial in escopo.filiais:
            preparar(options.diretorio.resolve(), empresa, filial, fim)
