"""Calcula o saldo e os custos do Estoque Retroativo entregue pelo portal."""
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, ROUND_CEILING, ROUND_HALF_UP, localcontext


ZERO = Decimal(0)
MILESIMO = Decimal('0.001')
CENTESIMO = Decimal('0.01')
DECIMO_MILESIMO = Decimal('0.0001')


@dataclass(frozen=True)
class EstoqueAtual:
    quantidade: Decimal | None
    reserva_entrada: Decimal | None
    reserva_saida: Decimal | None


@dataclass(frozen=True)
class MovimentoSaldo:
    data: datetime
    tipo: int
    afeta_estoque: int | None
    quantidade: Decimal | None
    pedido: int | None
    controle: int | None


@dataclass(frozen=True)
class MovimentoCusto:
    data: datetime
    lancamento: int
    tipo: int
    afeta_estoque: int | None
    controla_custo_medio: int | None
    custo_fornecedor: Decimal | None
    custo_medio: Decimal | None
    ultimo_custo: Decimal | None
    ultimo_custo_real: Decimal | None
    fator: Decimal | None
    atendida: Decimal | None
    unitario: Decimal | None
    valor_total: Decimal | None


@dataclass(frozen=True)
class Regras:
    devolver_pedidos: bool = False
    somente_empresa: bool = False
    incluir_entrada_reservada: bool = False
    incluir_saida_reservada: bool = False


def _movimenta(tipo, flag, regras):
    return flag == 1 or (flag == 0 and (
        (tipo == 1 and regras.incluir_entrada_reservada)
        or (tipo == 2 and regras.incluir_saida_reservada)
    ))


def _pedido_aberto(pedido, controle):
    if (pedido is not None and pedido <= 0) or (controle is not None and controle != 0):
        return False
    if pedido is None or controle is None:
        return None
    return True


def _saldo(atual, movimentos, data, regras):
    soma = ZERO
    for mov in movimentos:
        if mov.tipo not in (1, 2) or mov.quantidade is None or not _movimenta(mov.tipo, mov.afeta_estoque, regras):
            continue
        entra = mov.data <= data if regras.somente_empresa else mov.data > data
        if regras.devolver_pedidos:
            if mov.data < datetime(1900, 1, 1):
                continue
            aberto = _pedido_aberto(mov.pedido, mov.controle)
            entra = entra and aberto is False if regras.somente_empresa else entra or aberto is True
        if entra:
            soma += mov.quantidade if mov.tipo == 1 else -mov.quantidade
    soma = soma.quantize(MILESIMO, ROUND_HALF_UP)
    if regras.somente_empresa:
        return soma
    soma = -soma
    if atual is not None:
        entrada = atual.reserva_entrada if regras.incluir_entrada_reservada else ZERO
        saida = atual.reserva_saida if regras.incluir_saida_reservada else ZERO
        if atual.quantidade is None or entrada is None or saida is None:
            return None
        soma += atual.quantidade + entrada - saida
    return soma.quantize(MILESIMO, ROUND_HALF_UP)


def _arredondar(valor, unidade):
    return (valor if valor is not None else ZERO).quantize(unidade, ROUND_HALF_UP)


def _multiplicar(valor, fator):
    return valor * fator if valor is not None and fator is not None else None


def preco_venda(custo, margem, tipo_preco, tipo_calculo, cotacao, acrescimo, casas, empresa_id):
    """Reproduz o PrecoVenda1 da lista principal com as escalas do RSYS."""
    if casas is None:
        return None
    with localcontext() as contexto:
        contexto.prec = 60
        valor = ZERO
        if margem is not None and margem > 0 and tipo_preco in (0, 1):
            if custo is None:
                return None
            valor = custo / margem if tipo_preco == 0 else custo * margem
        valor = _arredondar(valor, Decimal('1e-16'))
        fator = 1 + (acrescimo if acrescimo is not None else ZERO) / 100
        if tipo_calculo == 1:
            preco = _arredondar(valor * fator, Decimal('1e-16'))
        else:
            convertido = _arredondar(valor * (cotacao if cotacao is not None else 1), Decimal('1e-11'))
            preco = _arredondar(convertido * fator, Decimal('1e-6'))
        arredondado = _arredondar(preco, Decimal(1).scaleb(-int(casas)))
        arredondado = _arredondar(arredondado, Decimal('1e-6'))
        if empresa_id is None or empresa_id.rstrip().casefold() == 'ideal':
            arredondado = (arredondado * 2).to_integral_value(rounding=ROUND_CEILING) / 2
        return _arredondar(arredondado, DECIMO_MILESIMO)


def calcular(atual, movimentos, custos, data, regras=Regras(), *, custos_medio=None, custo_for_qualquer_tipo=False):
    """Recebe movimentos já vinculados à filial e ao produto pelas chaves da origem."""
    saldo_milesimos = _saldo(atual, movimentos, data, regras)
    if not saldo_milesimos:
        return valores_retroativos(saldo_milesimos)
    chave = lambda item: (item.data, item.lancamento)
    fornecedor = max((mov for mov in custos if mov.data <= data and (mov.tipo == 1 or custo_for_qualquer_tipo)),
                     key=chave, default=None)
    medio = max((mov for mov in (custos if custos_medio is None else custos_medio)
                 if mov.data <= data and mov.tipo == 1 and mov.controla_custo_medio == 1 and (
                     _movimenta(1, mov.afeta_estoque, regras) or
                     (mov.atendida == 0 and mov.unitario == 0 and mov.valor_total is not None and mov.valor_total > 0)
                 )),
                key=chave, default=None)
    return valores_retroativos(saldo_milesimos, fornecedor.custo_fornecedor if fornecedor else None,
                               medio.custo_medio if medio else None,
                               _multiplicar(medio.ultimo_custo, medio.fator) if medio else None,
                               _multiplicar(medio.ultimo_custo_real, medio.fator) if medio else None)


def valores_retroativos(saldo_milesimos, fornecedor=None, medio=None, ultimo=None, ultimo_real=None):
    if not saldo_milesimos:
        return {
            'saldo_estoque': None, 'valor_unitario': None, 'valor_custo_for_total': None,
            'valor_custo_medio_total': None, 'valor_ultimo_custo_total': None, 'valor_ultimo_custo_real_total': None,
        }
    saldo = _arredondar(saldo_milesimos, CENTESIMO)
    for_unitario = _arredondar(fornecedor, DECIMO_MILESIMO)
    med_unitario = _arredondar(medio, DECIMO_MILESIMO)
    ult_unitario = _arredondar(ultimo, DECIMO_MILESIMO)
    real_unitario = _arredondar(ultimo_real, DECIMO_MILESIMO)
    for_total = _arredondar(saldo * for_unitario, DECIMO_MILESIMO)
    return {
        'saldo_estoque': saldo,
        'valor_unitario': _arredondar(for_total / saldo, DECIMO_MILESIMO) if saldo else None,
        'valor_custo_for_total': for_total,
        'valor_custo_medio_total': _arredondar(saldo * med_unitario, DECIMO_MILESIMO),
        'valor_ultimo_custo_total': _arredondar(saldo * ult_unitario, DECIMO_MILESIMO),
        'valor_ultimo_custo_real_total': _arredondar(saldo * real_unitario, DECIMO_MILESIMO),
    }
