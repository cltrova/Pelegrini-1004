"""Mantém as fontes do relatório prontas no processo que já abre Produtos."""
from contextlib import contextmanager
import logging
from threading import Event, Thread

from distribuidores_estoque import EMPRESA, preparar as preparar_estoque
from distribuidores_movimentos import preparar_com_conexao


@contextmanager
def atualizar_distribuidores(bases, destino, central, retroativo, titulos):
    destino.mkdir(mode=0o700, parents=True, exist_ok=True)
    parar = Event()
    logger = logging.getLogger(__name__)

    def executar():
        while not parar.is_set():
            produtos = bases.get(EMPRESA)
            if produtos is not None:
                fonte = 'estoque'
                try:
                    preparar_estoque(central, retroativo, destino / 'estoque-mensal.sqlite')
                    fonte = 'movimentos'
                    preparar_com_conexao(central, retroativo, produtos._db, titulos, destino / 'movimentos.sqlite')
                except Exception as erro:
                    logger.warning('A atualização de %s de Distribuidores não terminou (%s)', fonte,
                                   getattr(erro, 'sqlite_errorname', type(erro).__name__))
            parar.wait(12)

    thread = Thread(target=executar, name='preparar-distribuidores')
    thread.start()
    try:
        yield
    finally:
        parar.set()
        thread.join()
