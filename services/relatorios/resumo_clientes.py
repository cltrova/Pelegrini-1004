"""Carteira agregada por cliente, pronta para paginação sem reler os títulos."""
from collections import Counter
from heapq import nlargest
from typing import NamedTuple

from resumo_diagnostico import _comportamento, _dividir, _indicador_cliente


class Cliente(NamedTuple):
    codigo: str
    nome: str
    score: int
    classificacao: str
    pedidos: int
    a_vencer: int
    vencido: int
    recebido: int
    pontualidade: float
    atraso_historico: float
    quant_pedidos: int
    quant_titulos: int
    quant_pagas: int
    quant_vencidas: int
    atraso_atual: int


ORDENS = {
    'cliente': lambda c: c.nome.casefold(), 'pontualidadeScore': lambda c: c.score,
    'totalEmAberto': lambda c: c.pedidos, 'totalAVencer': lambda c: c.a_vencer,
    'totalVencido': lambda c: c.vencido, 'totalRecebido': lambda c: c.recebido,
    'percentualNoPrazo': lambda c: c.pontualidade, 'atrasoMedioHistorico': lambda c: c.atraso_historico,
}
CLASSES = ('EXCELENTE', 'BOM', 'ATENCAO', 'CRITICO')
SITUACOES = ('todos', 'pago', 'vencida', 'a_vencer', 'vence_hoje')
ATRASOS = {'todos': None, 'sem_atraso': (0, 0), '1_30': (1, 30), '31_60': (31, 60),
           '61_90': (61, 90), '90_mais': (91, 3_652_425)}


def preparar(db, titulos, pendentes, params, *, recorte=False):
    uniao = ('(SELECT codigo FROM G UNION SELECT codigo FROM O) K LEFT JOIN G USING(codigo) LEFT JOIN O USING(codigo)'
             if recorte else 'G LEFT JOIN O USING(codigo)')
    comportamento = '' if recorte else '''
            COUNT(*) FILTER (WHERE dia_pago<=dia_venc) pagas_no_prazo,
            COUNT(*) FILTER (WHERE dia_pago>dia_venc) pagas_em_atraso,
            COALESCE(SUM(CAST(julianday(dia_pago)-julianday(dia_venc) AS INTEGER))
                FILTER (WHERE dia_pago>dia_venc),0) atraso_historico,
            COALESCE(SUM(CAST(julianday(:hoje)-julianday(dia_venc) AS INTEGER))
                FILTER (WHERE situacao='vencida'),0) atraso_atual,
            COALESCE(CAST(julianday(:hoje)-julianday(MIN(dia_venc) FILTER (WHERE situacao='vencida')) AS INTEGER),0) maior_atraso,'''
    linhas = db.execute(f'''WITH T AS ({titulos}), A AS (
        SELECT COALESCE(cliente,'') codigo,pagamento,situacao,COALESCE(MAX(saldo,0),0) aberto,
            COALESCE(MAX(recebido,0),0) recebido,substr(vencimento,1,10) dia_venc,substr(pagamento,1,10) dia_pago
        FROM T), G AS (
        SELECT codigo,COUNT(*) titulos,COUNT(pagamento) pagas,
            COUNT(*) FILTER (WHERE situacao='vencida') vencidas,{comportamento}
            COALESCE(SUM(aberto) FILTER (WHERE situacao IN ('a_vencer','vence_hoje')),0) a_vencer,
            COALESCE(SUM(aberto) FILTER (WHERE situacao='vencida'),0) vencido,
            COALESCE(SUM(recebido) FILTER (WHERE pagamento IS NOT NULL),0) recebido
        FROM A GROUP BY codigo), P AS ({pendentes}), O AS (
            SELECT COALESCE(trim(cliente),'') codigo,COUNT(*) quantidade,COALESCE(SUM(MAX(valor,0)),0) valor
            FROM P GROUP BY 1)
        SELECT G.*,COALESCE(G.codigo,O.codigo) codigo_recorte,COALESCE(NULLIF(C.nome,''),NULLIF(G.codigo,''),'—') nome,
            COALESCE(O.quantidade,0) quant_pedidos,
            COALESCE(O.valor,0) valor_pedidos
        FROM {uniao} LEFT JOIN clientes_duplicatas C ON C.codigo=G.codigo''', params)
    clientes = []
    for c in linhas:
        if recorte:
            clientes.append(Cliente(c['codigo_recorte'], '', 0, '', c['valor_pedidos'], c['a_vencer'] or 0,
                c['vencido'] or 0, c['recebido'] or 0, 0, 0, c['quant_pedidos'], c['titulos'] or 0,
                c['pagas'] or 0, c['vencidas'] or 0, 0))
            continue
        score, classificacao = _comportamento(c)
        comparaveis = c['pagas_no_prazo'] + c['pagas_em_atraso']
        clientes.append(Cliente(c['codigo'], c['nome'], score, classificacao, c['valor_pedidos'], c['a_vencer'],
            c['vencido'], c['recebido'], 100*_dividir(c['pagas_no_prazo'], comparaveis) if comparaveis else 100,
            _dividir(c['atraso_historico'],c['pagas_em_atraso']), c['quant_pedidos'], c['titulos'], c['pagas'], c['vencidas'],
            c['atraso_atual']))
    return clientes if recorte else CarteiraClientes(clientes)


class CarteiraClientes:
    def __init__(self, clientes):
        self.clientes = tuple(clientes)
        classificacoes = Counter(c.classificacao for c in clientes)
        self.classificacoes = {c: classificacoes[c] for c in CLASSES}
        abertos = [c.a_vencer+c.vencido for c in clientes]
        self.concentracao = 100 * _dividir(sum(nlargest(10, abertos)), sum(abertos))

    def triagem(self):
        abertos = [c for c in self.clientes if c.a_vencer+c.vencido > 0]
        ranking = nlargest(10, abertos, key=lambda c: (c.vencido,c.a_vencer+c.vencido,c.codigo))
        criticos = nlargest(3, (c for c in abertos if c.classificacao == 'CRITICO'),
                            key=lambda c: (c.a_vencer+c.vencido,c.codigo))

        def indicador(c):
            return _indicador_cliente(dict(codigo=c.codigo, aberto=c.a_vencer+c.vencido, vencido=c.vencido,
                vencidas=c.quant_vencidas, atraso_atual=c.atraso_atual), (c.score,c.classificacao), {c.codigo:c.nome})

        return [indicador(c) for c in ranking], [indicador(c) for c in criticos]

    def pagina(self, *, busca='', classificacao='TODOS', ordem='totalAVencer', direcao='desc', limite=50, offset=0,
               recorte=None):
        if (classificacao not in ('TODOS',*CLASSES) or ordem not in ORDENS or direcao not in ('asc','desc')
                or len(busca)>100 or type(limite) is not int or not 1 <= limite <= 100
                or type(offset) is not int or not 0 <= offset <= 2_147_483_647):
            raise ValueError('Filtro, ordenação ou página de clientes inválida')
        busca = busca.strip().casefold()
        campos = ORDENS[ordem]
        por_codigo = {c.codigo: c for c in recorte} if recorte is not None else None
        criterios = []
        for c in self.clientes:
            if ((classificacao != 'TODOS' and c.classificacao != classificacao)
                    or (busca and busca not in f'{c.nome} {c.codigo}'.casefold())):
                continue
            if por_codigo is not None:
                item = por_codigo.get(c.codigo)
                if item is None:
                    continue
                c = c._replace(pedidos=item.pedidos, a_vencer=item.a_vencer, vencido=item.vencido,
                    recebido=item.recebido, quant_pedidos=item.quant_pedidos, quant_titulos=item.quant_titulos,
                    quant_pagas=item.quant_pagas, quant_vencidas=item.quant_vencidas)
            criterios.append(c)
        criterios.sort(key=lambda c: (campos(c), c.codigo), reverse=direcao=='desc')
        itens = [dict(codCliente=c.codigo,cliente=c.nome,pontualidadeScore=c.score,classificacao=c.classificacao,
                      fEmAberto=c.pedidos/100,fAVencer=c.a_vencer/100,fVencido=c.vencido/100,fRecebido=c.recebido/100,
                      percentualNoPrazo=c.pontualidade,atrasoMedioHistorico=c.atraso_historico,
                      fQtdPedidos=c.quant_pedidos,fQtdDuplicatas=c.quant_titulos,fQtdPagas=c.quant_pagas,
                      fQtdVencidas=c.quant_vencidas) for c in criterios[offset:offset+limite]]
        return dict(itens=itens, total=len(self.clientes), correspondentes=len(criterios),
                    classes=self.classificacoes, concentracao_top_10=self.concentracao)
