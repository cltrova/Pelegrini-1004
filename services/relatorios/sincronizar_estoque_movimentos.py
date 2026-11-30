"""Reconcilia a captura de movimentos com o Change Tracking, sem expô-la ao portal."""
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import json
import logging
from time import monotonic, perf_counter
from threading import Event, Thread

from carregar_estoque import iniciar_leitura
from estoque_rsys import (alteracoes, filiais_confirmadas, movimentos_alterados, movimentos_dos_produtos,
                          movimentos_ultimas_adicionais, nomes_marcas, operacoes_venda, produtos_permitidos_dos_grupos,
                          saldos_dos_produtos, validar_view_custos)


def lotes(valores, tamanho):
    valores = sorted(set(valores))
    for inicio in range(0, len(valores), tamanho):
        yield valores[inicio:inicio + tamanho]


def sincronizar_movimentos(base, conectar_banco):
    anterior = base.estado()
    if not anterior or any(proximo < fim for _, proximo, fim in anterior['lotes']):
        raise ValueError('A captura do histórico de estoque ainda não terminou')
    catalogo = base.estado_catalogo()
    if catalogo and not catalogo['concluido']:
        raise ValueError('A captura do catálogo de estoque ainda não terminou')
    inicio = perf_counter()
    with closing(conectar_banco()) as con, closing(con.cursor()) as cur:
        _identidade, versao, origem = iniciar_leitura(cur, base.empresa, anterior)
        mudancas = alteracoes(cur, base.empresa, anterior['watermark'], versao)
        grupos = {grupo for grupo, in mudancas['Grupos']}
        produtos = {produto for produto, in mudancas['Produtos']} | base.produtos_dos_grupos(grupos)
        for lote in lotes(grupos, 200):
            produtos.update(produtos_permitidos_dos_grupos(cur, base.empresa, lote))
            if len(produtos) > 1000:
                raise ValueError('Muitos produtos afetados; a captura precisa ser revista')
        if len(produtos) > 1000:
            raise ValueError('Muitos produtos afetados; a captura precisa ser revista')

        linhas_produtos = []
        for lote in lotes(produtos, 100):
            linhas_produtos.extend(movimentos_dos_produtos(cur, base.empresa, lote))
            if len(linhas_produtos) > 100_000:
                raise ValueError('Muitos movimentos afetados; a captura precisa ser revista')
        chaves = set(mudancas['MovEstoque'])
        linhas_chaves = []
        for lote in lotes(chaves, 200):
            linhas_chaves.extend(movimentos_alterados(cur, base.empresa, lote))
        produtos_saldo, linhas_saldo, marcas, filiais, operacoes, ultimas = set(), [], {}, None, None, None
        if catalogo:
            validar_view_custos(cur)
            filiais = filiais_confirmadas(cur, base.empresa)
            operacoes = operacoes_venda(cur, base.empresa)
            if not base.ultimas_vendas_completas():
                ultimas = movimentos_ultimas_adicionais(cur, base.empresa)
            produtos_saldo = produtos | {codigo for tabela in ('EstoqueProduto', 'ItemListaPreco')
                                         for codigo, _empresa in mudancas.get(tabela, [])}
            if len(produtos_saldo) > 1000:
                raise ValueError('Muitos saldos afetados; a captura precisa ser revista')
            for lote in lotes(produtos_saldo, 100):
                linhas_saldo.extend(saldos_dos_produtos(cur, base.empresa, lote))
            for lote in lotes((codigo for codigo, in mudancas.get('Marcas', [])), 200):
                marcas.update(nomes_marcas(cur, base.empresa, lote))
        cur.execute('ROLLBACK TRANSACTION')
    base.aplicar(anterior, origem, versao, produtos, chaves, linhas_produtos, linhas_chaves,
                 catalogo=catalogo, produtos_saldo=produtos_saldo, linhas_saldo=linhas_saldo,
                 marcas=marcas if catalogo else None, filiais=filiais, operacoes_venda=operacoes,
                 linhas_ultimas=ultimas)
    return {'empresa': base.empresa, 'origem': origem.isoformat(), 'versao': versao,
            'chaves': len(chaves), 'produtos': len(produtos), 'saldos': len(produtos_saldo),
            'idade_s': round((datetime.now(timezone.utc) - origem).total_seconds(), 3),
            'ciclo_ms': round((perf_counter() - inicio) * 1000)}


@contextmanager
def executar_atualizacoes_estoque(bases, diretorio, credencial, *, porta_tunel=None, preparar_abertura=None):
    """Abre apenas capturas completas e mantém cada filial atualizada em segundo plano."""
    from captura_estoque import CapturaEstoque
    from sincronizar_produtos import conectar

    parar = Event()
    logger = logging.getLogger('estoque')

    def atualizar():
        falhas = dict.fromkeys(bases, 0)
        tentar_apos = dict.fromkeys(bases, 0.0)
        while not parar.is_set():
            for empresa in bases:
                if parar.is_set():
                    return
                if monotonic() < tentar_apos[empresa]:
                    continue
                base = bases[empresa]
                try:
                    arquivo = diretorio / f'estoque-captura-{empresa}.duckdb'
                    if base is None and arquivo.is_file():
                        candidata = CapturaEstoque(diretorio, empresa)
                        try:
                            estado, catalogo = candidata.estado(), candidata.estado_catalogo()
                        except Exception:
                            candidata.close()
                            raise
                        if (not estado or any(proximo < fim for _, proximo, fim in estado['lotes'])
                                or not catalogo or not catalogo['concluido']):
                            candidata.close()
                        else:
                            base = bases[empresa] = candidata
                    if base is None:
                        continue
                    resultado = sincronizar_movimentos(base, lambda: conectar(
                        credencial, empresa, timeout=30, porta_tunel=porta_tunel))
                    falhas[empresa], tentar_apos[empresa] = 0, 0.0
                    logger.info('Estoque %s', json.dumps(resultado))
                    if preparar_abertura:
                        try:
                            preparar_abertura(base)
                        except Exception as error:
                            logger.warning('Visao inicial %s indisponivel (%s)', empresa, type(error).__name__)
                except Exception as error:
                    falhas[empresa] += 1
                    limite = 30 if base is None else 60
                    tentar_apos[empresa] = monotonic() + min(limite, 10 * 2 ** min(falhas[empresa] - 1, 5))
                    logger.warning('Atualizacao de estoque %s falhou (%s)', empresa, type(error).__name__)
            parar.wait(10)

    thread = Thread(target=atualizar, name='atualizar-estoque')
    thread.start()
    try:
        yield
    finally:
        parar.set()
        thread.join()
        for base in bases.values():
            if base is not None:
                base.close()


def main():
    import argparse
    from contextlib import ExitStack
    from pathlib import Path
    from signal import SIGINT, SIGTERM, signal
    from threading import Event
    from captura_estoque import CapturaEstoque
    from carregar_catalogo_estoque import carregar
    from estoque_rsys import ESCOPOS
    from sincronizar_produtos import conectar

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--diretorio', type=Path, required=True)
    parser.add_argument('--credencial', type=Path, required=True)
    parser.add_argument('--porta-tunel', type=int)
    parser.add_argument('--empresa', choices=tuple(ESCOPOS))
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    empresas = (args.empresa,) if args.empresa else ESCOPOS
    for empresa in empresas:
        carregar(empresa, args.diretorio, args.credencial, args.porta_tunel)
    parar = Event()
    signal(SIGTERM, lambda *_: parar.set())
    signal(SIGINT, lambda *_: parar.set())
    with ExitStack() as fechamento:
        bases = {empresa: fechamento.enter_context(closing(CapturaEstoque(args.diretorio, empresa)))
                 for empresa in empresas}
        falhas = {empresa: 0 for empresa in empresas}
        tentar_apos = {empresa: 0.0 for empresa in empresas}
        while not parar.is_set():
            for empresa, base in bases.items():
                if parar.is_set():
                    break
                if monotonic() < tentar_apos[empresa]:
                    continue
                try:
                    resultado = sincronizar_movimentos(base, lambda: conectar(
                        args.credencial, empresa, timeout=30, porta_tunel=args.porta_tunel))
                    falhas[empresa] = 0
                    tentar_apos[empresa] = 0
                    logging.info('Estoque %s', json.dumps(resultado))
                except Exception as error:
                    falhas[empresa] += 1
                    tentar_apos[empresa] = monotonic() + min(300, 10 * 2 ** min(falhas[empresa] - 1, 5))
                    logging.warning('Atualizacao de estoque %s falhou (%s)', empresa, type(error).__name__)
            parar.wait(10)


if __name__ == '__main__':
    main()
