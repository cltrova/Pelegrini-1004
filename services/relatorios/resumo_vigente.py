"""Mantém o Diagnóstico Financeiro pronto em cada escopo, apenas com dados da VPS."""
from datetime import datetime, timedelta, timezone
import logging
from threading import Event, Lock, Thread

from estoque_rsys import ESCOPOS
from historico import RelatorioVencido, VALIDADE, VersaoTrocada
from resumo_financeiro import BRASIL, consultar


ESCOPOS_DIAGNOSTICO = (('1004', None), ('10041', None), ('10041', 2), ('10041', 3))


class DiagnosticosVigentes:
    def __init__(self, duplicatas, pedidos, ler=consultar, *, preparar_carteira=False):
        self.duplicatas = duplicatas
        self.pedidos = pedidos
        self._ler = ler
        self._preparar_carteira = preparar_carteira
        self._resultados = {}
        self._trava = Lock()
        self._parar = Event()
        self._trabalho = Thread(target=self._atualizar, daemon=True, name='resumo-vigente')

    def __enter__(self):
        self._trabalho.start()
        return self

    def __exit__(self, *_):
        self._parar.set()

    def renovar(self, empresa, filial):
        agora = datetime.now(timezone.utc)
        hoje = agora.astimezone(BRASIL).date().isoformat()
        chave = empresa, filial
        with self._trava:
            atual = self._resultados.get(chave)
        versao = atual['versao'] if atual and atual['dados']['hoje'] == hoje else None
        resultado = self._ler(self.duplicatas, self.pedidos, empresa, filial, visao='diagnostico', desde_versao=versao,
                              derivar_filial=empresa == '10041' and filial is None,
                              incluir_carteira=self._preparar_carteira)
        equivalente = (resultado or atual or {}).get('filial_equivalente')
        if resultado is not None:
            with self._trava:
                self._resultados[chave] = resultado
                if equivalente:
                    f, filial_isolada = equivalente
                    self._resultados[empresa, f] = filial_isolada
        return equivalente[0] if equivalente else None

    def obter(self, empresa, filial, *, versao=None, agora=None):
        if empresa not in ESCOPOS or (filial is not None and filial not in ESCOPOS[empresa].filiais):
            raise ValueError('Filial fora do resumo')
        chave = empresa, None if empresa == '1004' else filial
        agora = agora or datetime.now(timezone.utc)
        with self._trava:
            resumo = self._resultados.get(chave)
        if (not resumo or not timedelta(0) <= agora - resumo['origem'] < VALIDADE
                or resumo['dados']['hoje'] != agora.astimezone(BRASIL).date().isoformat()):
            raise RelatorioVencido('O Diagnóstico Financeiro aguarda uma leitura vigente')
        if versao is not None and versao != resumo['versao']:
            raise VersaoTrocada('A versão do Resumo Financeiro mudou')
        return resumo

    def clientes(self, empresa, filial, *, versao=None, filial_recorte=None, situacao='todos', atraso='todos',
                 venc_inicio=None, venc_fim=None, **filtros):
        resumo = self.obter(empresa, filial, versao=versao)
        carteira = resumo.get('carteira')
        if carteira is None:
            raise RelatorioVencido('A lista de clientes aguarda preparação na VPS')
        dados = {chave: resumo['dados'][chave] for chave in ('cod_empresa_bi', 'filiais', 'hoje')}
        recorte = None
        if filial_recorte is not None or situacao != 'todos' or atraso != 'todos' or venc_inicio or venc_fim:
            recorte = self._ler(self.duplicatas, self.pedidos, empresa, filial, versao=resumo['versao'],
                                recorte_carteira=(filial_recorte, situacao, atraso), venc_inicio=venc_inicio, venc_fim=venc_fim)
        return dict(dados={**dados, **carteira.pagina(recorte=recorte, **filtros)}, origem=resumo['origem'], versao=resumo['versao'])

    def _atualizar(self):
        while not self._parar.is_set():
            cobertas = set()
            for empresa, filial in ESCOPOS_DIAGNOSTICO:
                if self._parar.is_set():
                    return
                if (empresa, filial) in cobertas:
                    continue
                try:
                    if equivalente := self.renovar(empresa, filial):
                        cobertas.add((empresa, equivalente))
                except RelatorioVencido:
                    continue
                except Exception:
                    logging.getLogger(__name__).exception('Falha ao preparar o Diagnóstico Financeiro da filial %s/%s',
                                                          empresa, filial)
            self._parar.wait(5)
