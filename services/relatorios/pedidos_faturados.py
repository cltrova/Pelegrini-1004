"""Apuração de pedidos faturados na VPS com o contrato comercial do RSYS."""
from collections import defaultdict, namedtuple
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, ROUND_DOWN, ROUND_HALF_UP

from pedidos_faturados_rsys import COLUNAS


Linha = namedtuple('Linha', COLUNAS)
ZERO = Decimal(0)
MIL = Decimal('0.001')
CENTAVO = Decimal('0.01')
RAZAO = Decimal('0.000001')
FILIAIS = {'1004': 'Casa da Transmissão', '10041': 'CH'}


def _acumular(antes, valor):
    return antes if valor is None else (antes or ZERO) + valor


def _maior(antes, valor):
    return antes if valor is None or (antes is not None and antes >= valor) else valor


def _margem(liquido, custo):
    if liquido == 0:
        return ZERO
    if liquido is None or custo is None:
        return None
    # O SQL Server converte o custo a centavos e trunca a divisão a seis casas.
    base = liquido - custo.quantize(CENTAVO, rounding=ROUND_HALF_UP)
    return (base/liquido).quantize(RAZAO, rounding=ROUND_DOWN)*100


@dataclass
class Somatorio:
    inicio: datetime
    fim: datetime
    documento: object = None
    bruto: Decimal | None = None
    desconto: Decimal = ZERO
    liquido: Decimal | None = None
    venda: Decimal | None = None
    liquido_final: Decimal | None = None
    custo: Decimal | None = None
    comissao: Decimal | None = None
    nota: Decimal | None = None

    def somar(self, r, devolucao):
        self.inicio, self.fim = min(self.inicio, r.data), max(self.fim, r.data)
        self.documento = _maior(self.documento, r.numero_nf)
        desconto = (r.desconto or ZERO) + (r.desconto_servico or ZERO)
        if r.valor_movimento is not None:
            venda = r.valor_movimento + (r.substituicao or ZERO)
            self.venda = _acumular(self.venda, venda)
            self.liquido_final = _acumular(self.liquido_final, venda - desconto)
            if r.substituicao is not None:
                self.bruto = _acumular(self.bruto, venda)
                self.liquido = _acumular(self.liquido, venda - desconto)
        if not devolucao:
            self.desconto += desconto
            if None not in (r.custo_fornecedor, r.fator_custo, r.quantidade):
                custo = (r.custo_fornecedor * r.fator_custo).quantize(MIL, rounding=ROUND_HALF_UP) * r.quantidade
                self.custo = _acumular(self.custo, custo)
            self.comissao = _maior(self.comissao, r.comissao)
            self.nota = _maior(self.nota, r.valor_nota)


def _metas_por_vendedor(metas):
    por_mes = {}
    for mes, linhas in metas.items():
        codigos = set()
        itens = defaultdict(lambda: defaultdict(list))
        for filial, codigo, vendedor, valor in linhas:
            chave = filial, codigo
            codigos.add(chave)
            if vendedor is not None:
                itens[vendedor][chave].append(valor)
        por_mes[mes] = (codigos, itens)
    return por_mes


def apurar(empresa, linhas, metas):
    nome_filial = FILIAIS[empresa]
    por_mes = _metas_por_vendedor(metas)
    grupos = {}
    for valores in linhas:
        r = Linha(*valores)
        devolucao = r.tipo_nota == 1
        chave = (r.filial, r.empresa_nome, r.pedido, r.cliente_codigo, r.cliente_nome, r.nome_fantasia,
                 r.cidade, r.estado, r.vendedor_codigo, r.vendedor_nome, r.data if devolucao else None)
        codigos, vendedores = por_mes.get((r.data.year, r.data.month), ((), {}))
        metas_vendedor = vendedores.get(r.vendedor_codigo, {})
        valores_meta = [None] if devolucao or not codigos else [
            valor for cod in codigos for valor in metas_vendedor.get(cod, [None])]
        for meta in valores_meta:
            grupo = grupos.setdefault((*chave, meta), Somatorio(r.data, r.data))
            grupo.somar(r, devolucao)

    registros = []
    for (filial, nome, pedido, cliente, razao, fantasia, cidade, estado, vendedor, nome_vendedor, dia, meta), g in grupos.items():
        devolucao = dia is not None
        valor_devolucao = g.liquido_final if devolucao else ZERO
        liquido_assinado = -g.liquido_final if devolucao and g.liquido_final is not None else g.liquido_final
        margem = ZERO if devolucao else _margem(g.liquido, g.custo)
        registros.append(dict(CodEmpresa_bi=int(empresa), Filial=nome_filial, empresa_nome=nome, cod_empresa=filial,
            empresa=str(filial), cod_pedido=pedido, data_pedido=g.inicio, data_faturamento=g.fim, status_pedido='Faturado',
            cod_cliente=cliente, cliente=razao, nome_fantasia=fantasia, data_cadastro_cliente=None, cidade=cidade,
            estado=estado, cod_vendedor=vendedor, vendedor=nome_vendedor, valor_bruto=ZERO if devolucao else g.bruto,
            valor_desconto=ZERO if devolucao else g.desconto, valor_liquido=ZERO if devolucao else g.liquido,
            valor_custo=ZERO if devolucao else g.custo, valor_total_pedido=ZERO if devolucao else g.liquido,
            valor_total_nf=ZERO if devolucao else g.nota, num_nf=g.documento, margem=margem, MetaVendedor=meta or ZERO,
            valor_comissao=ZERO if devolucao else g.comissao, percentual_comissao=ZERO, valor_devolucao=valor_devolucao,
            ValorVenda=ZERO if devolucao else g.venda, ValorDescontoItem=ZERO if devolucao else g.desconto,
            ValorDevolucao=valor_devolucao, ValorLiquidoFinal=liquido_assinado, tipo='DEVOLUCAO' if devolucao else 'PEDIDO',
            Valor_Real=liquido_assinado if devolucao else g.liquido))
    return registros
