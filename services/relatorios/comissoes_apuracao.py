"""Totalização diária e apuração de comissões com os decimais do RSYS."""
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time
from decimal import Decimal, ROUND_DOWN, ROUND_HALF_UP, localcontext
from typing import NamedTuple

from comissoes_rsys import filiais


ZERO = Decimal(0)
CENTAVO = Decimal('0.01')
SEIS_CASAS = Decimal('0.000001')
OITO_CASAS = Decimal('0.00000001')


@dataclass
class TotalDiario:
    venda: Decimal = ZERO
    st_venda: Decimal = ZERO
    custo: Decimal = ZERO
    comissao: Decimal = ZERO
    prazo: Decimal = ZERO
    devolucao: Decimal = ZERO
    st_devolucao: Decimal = ZERO

    def somar(self, valores):
        self.venda += valores.venda
        self.st_venda += valores.st_venda
        self.custo += valores.custo
        self.comissao += valores.comissao
        self.prazo += valores.prazo
        self.devolucao += valores.devolucao
        self.st_devolucao += valores.st_devolucao

    def valores(self):
        return (self.venda, self.st_venda, self.custo, self.comissao,
                self.prazo, self.devolucao, self.st_devolucao)


class Fato(NamedTuple):
    tipo: int
    filial: int
    controle: int
    documento: int
    dia: date
    vendedor: int
    operacao: int
    total: TotalDiario

    @property
    def chave(self):
        return self[:4]


def contribuir(vendas, devolucoes):
    for filial, pedido, data, vendedor, operacao, *valores, prazo in vendas:
        produtos, servicos, desconto, desconto_servico, st, custo, custo_servico, comissao = valores
        venda = produtos + servicos - desconto - desconto_servico
        yield Fato(0, int(filial), 0, int(pedido), data.date(), int(vendedor), int(operacao),
                   TotalDiario(venda, st, custo + custo_servico, comissao, prazo * venda))
    for filial, controle, nota, data, vendedor, operacao, produtos, desconto, st in devolucoes:
        yield Fato(1, int(filial), int(controle), int(nota), data.date(), int(vendedor), int(operacao),
                   TotalDiario(devolucao=produtos - desconto, st_devolucao=st))


def totalizar_por_dia(vendas, devolucoes, operacoes):
    totais = defaultdict(TotalDiario)
    for fato in contribuir(vendas, devolucoes):
        if operacoes.get(fato.operacao) == fato.tipo:
            totais[fato.dia, fato.filial, fato.vendedor].somar(fato.total)
    return totais


def _dividir(valor, divisor):
    return (valor / divisor).quantize(SEIS_CASAS, rounding=ROUND_DOWN) if divisor else ZERO


def _linha(empresa, meta, vendedor, nome, objetivo, margem_meta, total,
           deduzir_devolucao, calcula_st, exibir_margem, dias_uteis):
    filial, codigo, descricao, inicio, fim, dias = meta
    dias_ate_hoje = dias if dias_uteis is None else min(dias, dias_uteis)
    objetivo_dia = (objetivo / dias).quantize(OITO_CASAS, rounding=ROUND_DOWN) if dias > 0 else ZERO
    base_sem_st = total.venda - (total.devolucao if deduzir_devolucao else ZERO)
    base_com_st = total.venda + total.st_venda
    if deduzir_devolucao:
        base_com_st -= total.devolucao + total.st_devolucao
    faturado = base_com_st if calcula_st else base_sem_st
    diferenca = objetivo - faturado
    # O SQL Server reduz o custo a centavos nesta subtração antes da divisão.
    lucro = (faturado - total.custo).quantize(CENTAVO, rounding=ROUND_HALF_UP)
    return dict(
        CodEmpresa_bi=int(empresa), Filial='Casa da Transmissão' if empresa == '1004' else 'CH',
        CodEmpresa=filial, CodMeta=codigo, Descricao=descricao, DataInicial=inicio, DataFinal=fim,
        DiasUteisMes=dias, DiasUteisAteHoje=dias_ate_hoje, DeduzirDevolucao=deduzir_devolucao,
        CalculaST=calcula_st, ExibirValoresMargem=exibir_margem, Vendedor=vendedor, NomeVendedor=nome,
        ObjetivoMensal=objetivo, ObjetivoDiario=objetivo_dia, ObjetivoAteHoje=objetivo_dia * dias_ate_hoje,
        FaturadoAteHoje=faturado, AFaturar=max(ZERO, diferenca), ValorTotal=faturado, ValorTotalCusto=total.custo,
        MargemVenda=_dividir(lucro, faturado) * 100 if exibir_margem else ZERO,
        MargemMeta=margem_meta if exibir_margem else ZERO, DiferencaMeta=diferenca,
        PercentualMeta=_dividir(faturado, objetivo) * 100, PMV=_dividir(total.prazo, total.venda),
        VendaBrutaSemST=total.venda, DevolucaoSemST=total.devolucao, STVenda=total.st_venda,
        STDevolucao=total.st_devolucao, STLiquido=total.st_venda - total.st_devolucao,
        BaseComissaoSemST=base_sem_st, BaseComissaoComST=base_com_st, ValorComissaoRegistrada=total.comissao,
        PercentualComissaoEfetivo=_dividir(total.comissao, faturado) * 100,
    )


def apurar(empresa, inicio, fim, total_diario, metas, vendedores, *, filial=None, cod_meta=None,
           vendedor_inicial=None, vendedor_final=None, deduzir_devolucao=True, calcula_st=False,
           exibir_margem=True, dias_uteis=None):
    escopo = filiais(empresa, filial)
    if type(inicio) is not date or type(fim) is not date or inicio > fim:
        raise ValueError('Período inválido para comissões')
    if vendedor_inicial is not None and vendedor_final is not None and vendedor_inicial > vendedor_final:
        raise ValueError('Intervalo de vendedores inválido')
    desde, ate = datetime.combine(inicio, time.min), datetime.combine(fim, time.min)
    cabecalhos, itens = metas
    por_meta = {(emp, codigo): (emp, codigo, descricao, ini, final, dias)
                for emp, codigo, descricao, ini, final, dias in cabecalhos
                if emp in escopo and ini is not None and final is not None
                and ini <= ate and final >= desde and (cod_meta is None or codigo == cod_meta)}
    totais = defaultdict(TotalDiario)
    saida = []
    with localcontext() as contexto:
        contexto.prec = 80
        for (dia, filial_dado, vendedor), valores in total_diario.items():
            if filial_dado in escopo and inicio <= dia <= fim:
                totais[vendedor].somar(valores)
        for emp, codigo, vendedor, _, objetivo, margem_meta in itens:
            meta = por_meta.get((emp, codigo))
            if (meta is None or (vendedor_inicial is not None and vendedor < vendedor_inicial)
                    or (vendedor_final is not None and vendedor > vendedor_final)):
                continue
            saida.append(_linha(empresa, meta, vendedor, vendedores.get(vendedor), objetivo, margem_meta,
                                totais[vendedor], deduzir_devolucao, calcula_st, exibir_margem, dias_uteis))
    return sorted(saida, key=lambda linha: (linha['Vendedor'], linha['CodEmpresa'], linha['CodMeta']))
