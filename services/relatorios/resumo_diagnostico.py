"""Indicadores e triagem de todo o recorte, sem transferir títulos ao navegador."""
from datetime import date
import json
from heapq import heappush, heappushpop


AGING = (('1-15d', 15), ('16-30d', 30), ('31-60d', 60), ('61-90d', 90), ('90d+', None))
PROJECAO = (('7d', 7), ('15d', 15), ('30d', 30), ('60d', 60), ('90d', 90), ('+90d', None))
PDD = (('1-30d', 30, 0.05), ('31-60d', 60, 0.15), ('61-90d', 90, 0.30),
       ('91-180d', 180, 0.60), ('+180d', None, 1.0))


def _dividir(valor, base):
    return valor / base if base else 0


def _faixas(db, titulos, params, vencido, aberto):
    aging = [dict(label=nome, minDias=1 if i == 0 else AGING[i-1][1] + 1,
                  maxDias=fim, valor=0, quantidade=0, percentual=0) for i, (nome, fim) in enumerate(AGING)]
    projecao = [dict(label=nome, ateDias=fim, valor=0, quantidade=0) for nome, fim in PROJECAO]
    provisao = [dict(label=nome, taxa=taxa, valor=0) for nome, _, taxa in PDD]
    hoje = date.fromisoformat(params['hoje'])
    anos = set()
    vencem_hoje = quantidade_hoje = 0
    soma_atrasos = 0
    for vencimento, valor, quantidade in db.execute(f'''WITH T AS ({titulos})
        SELECT substr(vencimento,1,10),COALESCE(SUM(MAX(saldo,0)) FILTER (WHERE pagamento IS NULL),0),
            COUNT(*) FILTER (WHERE pagamento IS NULL)
        FROM T WHERE vencimento IS NOT NULL GROUP BY 1''', params):
        venc = date.fromisoformat(vencimento)
        anos.add(vencimento[:4])
        if not quantidade:
            continue
        dias = (venc - hoje).days
        if dias >= 0:
            faixa = next(i for i, (_, fim) in enumerate(PROJECAO) if fim is None or dias <= fim)
            projecao[faixa]['valor'] += valor
            projecao[faixa]['quantidade'] += quantidade
            if dias == 0:
                vencem_hoje, quantidade_hoje = valor, quantidade
        else:
            soma_atrasos -= dias * quantidade
            faixa = next(i for i, (_, fim) in enumerate(AGING) if fim is None or -dias <= fim)
            aging[faixa]['valor'] += valor
            aging[faixa]['quantidade'] += quantidade
            faixa_pdd = next(i for i, (_, fim, _) in enumerate(PDD) if fim is None or -dias <= fim)
            provisao[faixa_pdd]['valor'] += valor
    for f in aging:
        f['percentual'] = 100 * _dividir(f['valor'], vencido)
        f['valor'] /= 100
    for f in projecao:
        f['valor'] /= 100
    for f in provisao:
        f['valor'] = f['valor'] * f['taxa'] / 100
    pdd = sum(f['valor'] for f in provisao)
    return dict(aging=aging, projecao=projecao, pdd=dict(total=pdd, percentual=10_000 * _dividir(pdd, aberto),
                porFaixa=provisao), anos=sorted(anos, reverse=True)), quantidade_hoje, vencem_hoje, soma_atrasos


def _comportamento(dados):
    comparaveis = dados['pagas_no_prazo'] + dados['pagas_em_atraso']
    atraso_passado = _dividir(dados['atraso_historico'], dados['pagas_em_atraso'])
    escore = (100 - min(30, 40 * _dividir(dados['pagas_em_atraso'], comparaveis))
              - min(25, 0.4 * atraso_passado) - min(35, 70 * _dividir(dados['vencidas'], dados['titulos']))
              - min(25, 0.2 * dados['maior_atraso']))
    escore = max(0, min(100, int(escore + 0.5)))
    classificacao = ('EXCELENTE' if escore >= 85 else 'BOM' if escore >= 65 else 'ATENCAO'
                     if escore >= 40 or (dados['vencidas'] == 0 and atraso_passado < 15) else 'CRITICO')
    return escore, classificacao


def _indicador_cliente(c, comportamento, nomes):
    escore, classificacao = comportamento
    return dict(codCliente=c['codigo'], cliente=nomes.get(c['codigo']) or c['codigo'] or '—',
        totalAberto=c['aberto']/100, totalVencido=c['vencido']/100, qtdVencidas=c['vencidas'],
        atrasoMedioAtual=_dividir(c['atraso_atual'], c['vencidas']), pontualidadeScore=escore, classificacao=classificacao)


def _priorizar(fila, limite, chave, dado):
    item = chave, dado
    if len(fila) < limite:
        heappush(fila, item)
    elif chave > fila[0][0]:
        heappushpop(fila, item)


def _triagem(db, titulos, params):
    ranking, criticos = [], []
    for c in db.execute(f'''WITH T AS ({titulos}), C AS (
        SELECT COALESCE(cliente,'') codigo,pagamento,situacao,COALESCE(MAX(saldo,0),0) saldo_positivo,
            substr(vencimento,1,10) dia_vencimento,substr(pagamento,1,10) dia_pagamento
        FROM T)
        SELECT codigo,COUNT(*) titulos,
            COUNT(*) FILTER (WHERE situacao='vencida') vencidas,
            COUNT(*) FILTER (WHERE dia_pagamento<=dia_vencimento) pagas_no_prazo,
            COUNT(*) FILTER (WHERE dia_pagamento>dia_vencimento) pagas_em_atraso,
            COALESCE(SUM(CAST(julianday(dia_pagamento)-julianday(dia_vencimento) AS INTEGER))
                FILTER (WHERE dia_pagamento>dia_vencimento),0) atraso_historico,
            COALESCE(SUM(CAST(julianday(:hoje)-julianday(dia_vencimento) AS INTEGER)) FILTER (WHERE situacao='vencida'),0) atraso_atual,
            COALESCE(CAST(julianday(:hoje)-julianday(MIN(dia_vencimento) FILTER (WHERE situacao='vencida')) AS INTEGER),0) maior_atraso,
            COALESCE(SUM(saldo_positivo) FILTER (WHERE pagamento IS NULL),0) aberto,
            COALESCE(SUM(saldo_positivo) FILTER (WHERE situacao='vencida'),0) vencido FROM C GROUP BY codigo HAVING aberto>0''', params):
        comportamento = _comportamento(c)
        _priorizar(ranking, 10, (c['vencido'],c['aberto'],c['codigo']), (c, comportamento))
        if comportamento[1] == 'CRITICO':
            _priorizar(criticos, 3, (c['aberto'],c['codigo']), (c, comportamento))
    codigos = {c['codigo'] for _, (c, _) in ranking + criticos}
    nomes = dict(db.execute('SELECT codigo,nome FROM clientes_duplicatas WHERE codigo IN (SELECT value FROM json_each(?))',
                            (json.dumps(sorted(codigos)),)))
    return ([_indicador_cliente(*c, nomes) for _, c in sorted(ranking, reverse=True)],
            [_indicador_cliente(*c, nomes) for _, c in sorted(criticos, reverse=True)])


def _alertas(faixas, ranking, criticos, vencido, quantidade_hoje, vencem_hoje):
    alertas = []
    if quantidade_hoje:
        alertas.append(dict(id='venc-hoje', tipo='VENCIMENTO_HOJE', titulo=f'{quantidade_hoje} título(s) vencem hoje',
            descricao='Acompanhe a baixa para evitar entrada em inadimplência amanhã.', valor=vencem_hoje/100, severidade='media'))
    concentrados = [c for c in ranking[:3] if c['totalVencido'] > 0]
    concentracao = sum(c['totalVencido'] for c in concentrados)
    percentile = _dividir(concentracao*10_000, vencido)
    if percentile >= 50:
        alertas.append(dict(id='concentracao', tipo='CONCENTRACAO', titulo='Risco concentrado em poucos clientes',
            descricao=f'{len(concentrados)} cliente(s) representam {percentile:.0f}% do total vencido. Foque a cobrança neles.',
            valor=concentracao, severidade='alta'))
    extremo = faixas['aging'][-1]['valor']
    if extremo > 0:
        alertas.append(dict(id='aging-extremo', tipo='AGING_EXTREMO', titulo='Títulos com atraso superior a 90 dias',
            descricao='Avaliar baixa contábil ou cobrança jurídica destes valores.', valor=extremo, severidade='alta'))
    if criticos:
        alertas.append(dict(id='cliente-critico', tipo='CLIENTE_RISCO', titulo=f'{len(criticos)} cliente(s) com classificação crítica',
            descricao=' • '.join(c['cliente'] for c in criticos), valor=sum(c['totalAberto'] for c in criticos), severidade='alta'))
    return alertas


def diagnosticar(db, titulos, params, totais, carteira=None):
    aberto, vencido, pago, pedidos = (totais[k] for k in ('saldo_aberto_centavos', 'saldo_vencido_centavos',
                                                      'recebido_centavos', 'pedidos_centavos'))
    qtd_abertos, qtd_vencidos = totais['titulos_abertos'], totais['titulos_vencidos']
    qtd_pagos = totais['titulos'] - qtd_abertos
    faixas, quantidade_hoje, vencem_hoje, soma_atrasos = _faixas(db, titulos, params, vencido, aberto)
    ranking, criticos = carteira.triagem() if carteira is not None else _triagem(db, titulos, params)
    carteira = pedidos + aberto + pago
    kpis = dict(totalAberto=aberto/100, totalRecebido=pago/100, totalVencido=vencido/100,
                totalAVencer=(aberto-vencido)/100, totalPedidosEmAberto=pedidos/100,
                qtdDuplicatasAbertas=qtd_abertos, qtdDuplicatasPagas=qtd_pagos, qtdDuplicatasVencidas=qtd_vencidos,
                qtdPedidosAbertos=totais['pedidos_abertos'], qtdClientesInadimplentes=totais['clientes_inadimplentes'],
                ticketMedio=_dividir(aberto/100,qtd_abertos), diasMedioAtraso=_dividir(soma_atrasos,qtd_vencidos),
                taxaInadimplencia=100*_dividir(vencido,carteira))
    funil = [dict(estagio=etapa,label=nome,valor=valor/100,quantidade=qtd,percentual=100*_dividir(valor,carteira))
             for etapa,nome,valor,qtd in (('EM_ABERTO','Em Aberto',pedidos,totais['pedidos_abertos']),
                 ('FATURADO_A_RECEBER','Faturado a Receber',aberto,qtd_abertos), ('RECEBIDO','Recebido',pago,qtd_pagos))]
    return dict(**faixas, kpis=kpis, clientes=ranking, funil=funil,
                alertas=_alertas(faixas,ranking,criticos,vencido,quantidade_hoje,vencem_hoje))


def perfil_cliente(db, titulos, params, totais):
    """Calcula o perfil e os prazos do cliente antes de paginar a linha do tempo."""
    linha = db.execute(f'''WITH T AS ({titulos}), P AS (
        SELECT *,substr(vencimento,1,10) dia_venc,substr(pagamento,1,10) dia_pago,
            IIF(documento>='1901-01-01',substr(documento,1,10),NULL) dia_documento
        FROM T)
        SELECT COUNT(*) titulos, COUNT(pagamento) pagas,
            COUNT(*) FILTER (WHERE situacao='vencida') vencidas,
            COUNT(*) FILTER (WHERE dia_pago<=dia_venc) pagas_no_prazo,
            COUNT(*) FILTER (WHERE dia_pago>dia_venc) pagas_em_atraso,
            COALESCE(SUM(CAST(julianday(dia_pago)-julianday(dia_venc) AS INTEGER))
                FILTER (WHERE dia_pago>dia_venc),0) atraso_historico,
            COALESCE(SUM(CAST(julianday(:hoje)-julianday(dia_venc) AS INTEGER))
                FILTER (WHERE situacao='vencida'),0) atraso_atual,
            COALESCE(CAST(julianday(:hoje)-julianday(MIN(dia_venc) FILTER (WHERE situacao='vencida')) AS INTEGER),0) maior_atraso,
            COALESCE(SUM(CAST(julianday(dia_venc)-julianday(dia_documento) AS INTEGER)),0) prazo_acordado,
            COALESCE(SUM(CAST(julianday(dia_pago)-julianday(dia_documento) AS INTEGER)),0) prazo_real,
            MIN(dia_documento) primeira_operacao,MAX(dia_documento) ultima_operacao FROM P''', params).fetchone()
    score, classificacao = _comportamento(linha)
    nome = (db.execute('SELECT nome FROM clientes_duplicatas WHERE codigo=?', (params['cliente'],)).fetchone()
            if linha['titulos'] or totais['pedidos_abertos'] else None)
    comparaveis = linha['pagas_no_prazo'] + linha['pagas_em_atraso']
    return dict(codCliente=params['cliente'], cliente=(nome[0] if nome else None) or params['cliente'],
        totalAberto=totais['saldo_aberto_centavos']/100, totalVencido=totais['saldo_vencido_centavos']/100,
        totalRecebido=totais['recebido_centavos']/100, qtdDuplicatas=linha['titulos'], qtdPagas=linha['pagas'],
        qtdVencidas=linha['vencidas'], qtdPagasNoPrazo=linha['pagas_no_prazo'], qtdPagasEmAtraso=linha['pagas_em_atraso'],
        atrasoMedioHistorico=_dividir(linha['atraso_historico'],linha['pagas_em_atraso']),
        atrasoMedioAtual=_dividir(linha['atraso_atual'],linha['vencidas']), maiorAtraso=linha['maior_atraso'],
        prazoMedioAcordado=_dividir(linha['prazo_acordado'],linha['titulos']),
        prazoMedioReal=_dividir(linha['prazo_real'],linha['pagas']), pontualidadeScore=score,
        classificacao=classificacao, percentualNoPrazo=100*_dividir(linha['pagas_no_prazo'],comparaveis) if comparaveis else 100,
        primeiraOperacao=linha['primeira_operacao'], ultimaOperacao=linha['ultima_operacao'])
