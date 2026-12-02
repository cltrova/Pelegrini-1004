"""Geração de Excel fora da requisição, com retenção limitada na VPS."""
from dataclasses import dataclass
from logging import getLogger
from pathlib import Path
from threading import Lock, Thread, Timer
from time import monotonic
from uuid import uuid4

from historico import RelatorioVencido, VersaoTrocada

VALIDADE_ARQUIVO = 15 * 60
MAX_ARQUIVOS = 12


@dataclass
class Exportacao:
    dono: str
    empresa: str
    filtros: str
    caminho: Path
    estado: str = 'gerando'
    expira: float = 0
    total: int = 0

    def dados(self, chave):
        return {'id': chave, 'estado': self.estado, 'total': self.total}


class ExportacoesReceita:
    def __init__(self, diretorio):
        self.diretorio = Path(diretorio)
        self._lock = Lock()
        self._tarefas = {}

    def _limpar(self):
        agora = monotonic()
        expiradas = [chave for chave, tarefa in self._tarefas.items() if tarefa.expira and tarefa.expira <= agora]
        for chave in expiradas:
            self._tarefas.pop(chave).caminho.unlink(missing_ok=True)

    def iniciar(self, dono, empresa, filtros, gerar):
        with self._lock:
            self._limpar()
            for chave, tarefa in self._tarefas.items():
                if tarefa.estado in ('gerando', 'pronta') and (tarefa.dono, tarefa.empresa, tarefa.filtros) == (dono, empresa, filtros):
                    return tarefa.dados(chave)
            if len(self._tarefas) >= MAX_ARQUIVOS or any(tarefa.estado == 'gerando' for tarefa in self._tarefas.values()):
                return None
            chave = str(uuid4())
            tarefa = Exportacao(dono, empresa, filtros, self.diretorio / f'{chave}.xlsx')
            self._tarefas[chave] = tarefa
            Thread(target=self._gerar, args=(tarefa, gerar), daemon=True).start()
            return tarefa.dados(chave)

    def _gerar(self, tarefa, gerar):
        total = 0
        try:
            total = gerar(tarefa.caminho)['total']
            estado = 'pronta'
        except VersaoTrocada:
            estado = 'versao_alterada'
        except RelatorioVencido:
            estado = 'indisponivel'
        except Exception:
            getLogger(__name__).exception('Falha na exportação de Receita')
            estado = 'erro'
        validade = VALIDADE_ARQUIVO if estado == 'pronta' else 60
        with self._lock:
            tarefa.estado, tarefa.total = estado, total
            tarefa.expira = monotonic() + validade
        limpeza = Timer(validade, self._limpar_expiradas)
        limpeza.daemon = True
        limpeza.start()

    def _limpar_expiradas(self):
        with self._lock:
            self._limpar()

    def consultar(self, dono, empresa, chave, *, baixar=False):
        with self._lock:
            self._limpar()
            tarefa = self._tarefas.get(chave)
            if tarefa is None or (tarefa.dono, tarefa.empresa) != (dono, empresa):
                return None, None
            arquivo = tarefa.caminho.open('rb') if baixar and tarefa.estado == 'pronta' else None
            return tarefa.dados(chave), arquivo
