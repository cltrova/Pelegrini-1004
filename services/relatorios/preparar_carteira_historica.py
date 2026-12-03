"""Prepara na VPS as consultas comerciais de todo o histórico."""
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3
from tempfile import NamedTemporaryFile
from zoneinfo import ZoneInfo

from carregar_pedidos_faturados import estado_atual, revisao_conteudo
from estoque_rsys import ESCOPOS
from historico import RelatorioVencido, VALIDADE, linhas_json


INICIO = date(1753, 1, 1)
FUSO = ZoneInfo('America/Sao_Paulo')
ARQUIVOS = {'metas': 'metas', 'dashboard': 'dashboard', 'clientes': 'carteira', 'geografia': 'geografia'}
VALIDADE_EM_ATUALIZACAO = timedelta(minutes=5)
CARTEIRA_CHEVROLET = ('10041', 2, 'clientes')


def _arquivo(diretorio, empresa, filial, visao):
    return diretorio / f'{ARQUIVOS[visao]}-historica-{empresa}-{filial}.json'


def _ler(arquivo, fim, identidade):
    try:
        cache = json.loads(arquivo.read_bytes())
        if cache['fim'] == fim.isoformat() and cache['identidade'] == identidade:
            cache['origem'] = datetime.fromisoformat(cache['origem'])
            return cache
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def obter(diretorio, empresa, filial, fim, identidade, agora, visao, *, origem_atual=None,
          versao_atual=None, revisao_atual=None, em_atualizacao=False):
    cache = _ler(_arquivo(diretorio, empresa, filial, visao), fim, identidade)
    if cache and revisao_atual and cache.get('revisao_conteudo') == revisao_atual:
        cache.update(origem=origem_atual, versao=versao_atual)
    if cache:
        idade = agora - cache['origem']
        if timedelta(0) <= idade < VALIDADE:
            return cache
        if em_atualizacao and VALIDADE <= idade < VALIDADE_EM_ATUALIZACAO:
            return {**cache, 'dados': {**cache['dados'], 'atualizando': True}}
    return None


def preparar(diretorio, empresa, filial, fim, *, visoes=ARQUIVOS):
    origem = diretorio / f'faturados-{empresa}-{filial}.sqlite'
    if not origem.is_file():
        return
    with closing(sqlite3.connect(origem.as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
        db.execute('BEGIN')
        estado = estado_atual(db)
        revisao = revisao_conteudo(db)
    if not estado or not estado['reconciliada'] or estado['proximo'] is not None:
        return
    for visao in visoes:
        if visao == 'dashboard' and empresa != '10041':
            continue
        _preparar_visao(diretorio, empresa, filial, fim, estado, revisao, visao)


def _preparar_visao(diretorio, empresa, filial, fim, estado, revisao, visao):
    from consulta_pedidos_faturados import consultar

    identidade = estado['identidade']
    versao = f"{identidade}:{estado['watermark']}@{estado['origem']}"
    arquivo = _arquivo(diretorio, empresa, filial, visao)
    cache = _ler(arquivo, fim, identidade)
    if cache and cache['versao'] == versao and cache.get('revisao_conteudo') == revisao:
        return
    revisao_cache = cache.get('revisao_conteudo') if cache else None
    mesmo_conteudo = cache and (revisao_cache == revisao if revisao_cache is not None and revisao is not None
                               else cache['versao'].rsplit('@', 1)[0] == versao.rsplit('@', 1)[0])
    if mesmo_conteudo:
        cache.update(origem=estado['origem'], versao=versao, revisao_conteudo=revisao)
    else:
        try:
            cache = consultar(diretorio, empresa, filial, inicio=INICIO, fim=fim,
                              visao=visao, usar_preparada=False)
        except RelatorioVencido:
            return
        if not cache['versao'].startswith(f'{identidade}:'):
            return
        cache.update(fim=fim.isoformat(), identidade=identidade, origem=cache['origem'].isoformat())
    with NamedTemporaryFile('w', encoding='utf-8', dir=diretorio, delete=False) as tmp:
        caminho = Path(tmp.name)
        try:
            tmp.write(linhas_json(cache))
            tmp.flush()
            caminho.replace(arquivo)
        finally:
            caminho.unlink(missing_ok=True)


if __name__ == '__main__':
    from argparse import ArgumentParser

    parser = ArgumentParser(description=__doc__)
    parser.add_argument('diretorio', type=Path)
    modo = parser.add_mutually_exclusive_group()
    modo.add_argument('--carteira-chevrolet', action='store_true')
    modo.add_argument('--outros', action='store_true')
    options = parser.parse_args()
    fim = datetime.now(timezone.utc).astimezone(FUSO).date()
    diretorio = options.diretorio.resolve()
    if options.carteira_chevrolet:
        empresa, filial, visao = CARTEIRA_CHEVROLET
        preparar(diretorio, empresa, filial, fim, visoes=(visao,))
    else:
        for empresa, escopo in ESCOPOS.items():
            for filial in escopo.filiais:
                visoes = [v for v in ARQUIVOS if not (options.outros and (empresa, filial, v) == CARTEIRA_CHEVROLET)]
                preparar(diretorio, empresa, filial, fim, visoes=visoes)
