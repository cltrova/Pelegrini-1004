"""Backup de leitura restrito ao mês integralmente capturado."""
from contextlib import ExitStack, closing, contextmanager
from datetime import datetime, timedelta, timezone
import logging
from threading import Event, Thread
from zoneinfo import ZoneInfo

from historico import RelatorioVencido, VersaoTrocada
from produtos import Produtos
from produtos_painel import consultar
from sincronizar_produtos import conectar, sincronizar


ABAS_RECENTES = frozenset(('marcas', 'categoria', 'sem-giro', 'top', 'resumo', 'produto', 'filtros'))
VALIDADE_RECENTE = timedelta(minutes=5)


class ProdutosRecentes(Produtos):
    def consultar_painel(self, inicio, fim, offset, limit, *, versao=None, aba, **filtros):
        if not 1 <= limit <= 100 or not 0 <= offset <= 2_147_483_647 or (inicio and fim and inicio > fim):
            raise ValueError('Página ou período inválido')
        if aba not in ABAS_RECENTES:
            raise RelatorioVencido('Esta consulta exige o histórico integral de Produtos')
        with closing(self._db.cursor()) as db:
            db.begin()
            try:
                revisao = self._revisao(db)
                if not self._painel or not revisao or not revisao[7]:
                    raise RelatorioVencido('O mês de Produtos ainda está sendo preparado')
                atual, origem, _, _, _, cobertura_inicio, cobertura_fim, _, _ = revisao
                if not cobertura_inicio or not cobertura_fim:
                    raise RelatorioVencido('Cobertura do mês de Produtos não confirmada')
                if aba != 'filtros' and (not inicio or not fim or not cobertura_inicio <= inicio <= fim < cobertura_fim):
                    raise RelatorioVencido('O período ainda não está disponível em Produtos')
                if not timedelta(0) <= datetime.now(timezone.utc) - origem < VALIDADE_RECENTE:
                    raise RelatorioVencido('O mês de Produtos precisa de uma atualização')
                if versao and versao != atual:
                    raise VersaoTrocada('A lista precisa ser aberta na versão atual')
                dados = consultar(db, aba=aba, empresa=self.empresa, inicio=inicio, fim=fim,
                                  offset=offset, limit=limit, **filtros)
                return {**dados, 'versao': atual, 'origem': origem}
            finally:
                db.rollback()


@contextmanager
def carregar_mes(diretorio, completas, credencial, porta_tunel):
    parar = Event()
    logger = logging.getLogger('produtos')
    with ExitStack() as stack:
        recentes = {empresa: stack.enter_context(closing(ProdutosRecentes(diretorio, empresa)))
                    for empresa in completas}
        for base in recentes.values():
            base.preparar_painel()

        def atualizar():
            while not parar.is_set():
                inicio = datetime.now(ZoneInfo('America/Sao_Paulo')).date().replace(day=1)
                fim = (inicio + timedelta(days=32)).replace(day=1)
                for empresa, base in recentes.items():
                    if parar.is_set():
                        return
                    try:
                        completa = completas[empresa]
                        estado = completa.estado() if completa else None
                        if (estado and estado[7] and estado[5:7] == (None, None)
                                and timedelta(0) <= datetime.now(timezone.utc) - estado[1] < timedelta(seconds=60)):
                            continue

                        def abrir():
                            return conectar(credencial, empresa, timeout=24, porta_tunel=porta_tunel)

                        resultado = sincronizar(base, abrir, carga=True, cobertura=(inicio, fim), leitura_avulsa=True)
                        logger.info('Produtos %s mês verificado com %d linhas', empresa, resultado['total'])
                    except Exception as erro:
                        logger.warning('Produtos %s mês aguarda atualização (%s)', empresa, type(erro).__name__)
                parar.wait(100)

        worker = Thread(target=atualizar, name='produtos-recentes')
        worker.start()
        try:
            yield recentes
        finally:
            parar.set()
            worker.join()
