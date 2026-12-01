"""Visão de estoque calculada sobre uma captura local reconciliada."""
from collections import defaultdict
from contextlib import closing
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from estoque_rsys import ESCOPOS
from historico import RelatorioVencido, VALIDADE


def _inicio_mes(agora, offset):
    indice = agora.year * 12 + agora.month - 1 - offset
    ano, mes = divmod(indice, 12)
    return datetime(ano, mes + 1, 1)


def _distribuicao(produtos, campo):
    grupos = {}
    for produto in produtos:
        nome = produto[campo] or 'Sem informação'
        valor, quantidade = grupos.get(nome, (0.0, 0.0))
        grupos[nome] = valor + produto['valor_estoque'], quantidade + produto['quantidade_estoque']
    total = sum(produto['valor_estoque'] for produto in produtos)
    return [{'name': nome, 'value': valor, 'quantity': quantidade,
             'percent': valor / total * 100 if total > 0 else 0}
            for nome, (valor, quantidade) in sorted(grupos.items(), key=lambda item: -item[1][0])[:8]]


def origem_reconciliada(db, instante):
    origem = db.execute('SELECT identidade,watermark,origem FROM captura').fetchone()
    catalogo = db.execute('SELECT identidade,watermark,origem,concluido FROM captura_catalogo').fetchone()
    pendentes = db.execute('SELECT COUNT(*) FROM captura_lotes WHERE proximo < fim').fetchone()[0]
    confirmacao = db.execute('SELECT reconciliada FROM captura_confirmacao').fetchone()
    ultimas = db.execute('SELECT reconciliada FROM captura_ultimas_vendas').fetchone()
    if (not origem or not catalogo or not catalogo[3] or origem != catalogo[:3] or pendentes
            or not confirmacao or not confirmacao[0] or not ultimas or not ultimas[0]):
        raise RelatorioVencido('A base de estoque ainda não foi reconciliada')
    quando = origem[2].replace(tzinfo=timezone.utc)
    idade = instante - quando
    if idade.total_seconds() < 0 or idade >= VALIDADE:
        raise RelatorioVencido('Os dados de estoque venceram')
    return quando, str(origem[1])


def consultar_visao_geral(base, meses, *, marca='', grupo='', filial='', cod_filial=None, agora=None, instante=None):
    escopo = ESCOPOS[base.empresa]
    historico = meses == 0
    if (cod_filial is not None and (cod_filial not in escopo.filiais or filial)) or (historico and not cod_filial):
        raise ValueError('Selecione uma filial válida para consultar o histórico')
    if meses not in (0, 3, 6, 12) or any(not isinstance(v, str) or len(v) > 120 for v in (marca, grupo, filial)):
        raise ValueError('Filtro da visão geral inválido')
    agora = agora or datetime.now(ZoneInfo('America/Sao_Paulo')).replace(tzinfo=None)
    instante = instante or datetime.now(timezone.utc)
    if agora.tzinfo is not None or instante.utcoffset() is None:
        raise ValueError('Relógio de consulta inválido')
    with closing(base._db.cursor()) as db:
        db.begin()
        try:
            quando, versao = origem_reconciliada(db, instante)
            filiais = db.execute('SELECT filial,nome FROM estoque_filiais ORDER BY filial').fetchall()
            codigos = [cod_filial] if cod_filial else list(escopo.filiais)
            anos = []
            if historico:
                cobertura = db.execute("""SELECT year(instante),min(instante),max(instante)
                    FROM movimentos WHERE filial=? AND instante<=? AND
                    ((tipo=2 AND operacao IN (SELECT unnest(?::INTEGER[]))) OR
                     (tipo=1 AND operacao IN (SELECT unnest(?::INTEGER[]))))
                    GROUP BY 1 ORDER BY 1""",[cod_filial,agora,list(escopo.saidas),list(escopo.devolucoes)]).fetchall()
                inicio = cobertura[0][1].replace(day=1,hour=0,minute=0,second=0,microsecond=0) if cobertura else agora
                ultimo = cobertura[-1][2] if cobertura else agora
                anos = [r[0] for r in cobertura]
                meses = sum(1 for year in anos for month in range(1,13)
                            if (inicio.year,inicio.month) <= (year,month) <= (ultimo.year,ultimo.month)) or 1
            else:
                inicio = _inicio_mes(agora, meses - 1)

            estoque = db.execute('''WITH ultimas AS (
                SELECT M.filial,M.produto,MAX(M.instante) instante
                FROM movimentos M JOIN estoque_operacoes O ON O.codigo=M.operacao
                WHERE M.tipo=2 GROUP BY M.filial,M.produto
            )
            SELECT S.filial,P.produto,P.descricao,P.marca,P.nome_grupo,F.nome,
                   S.quantidade,CASE WHEN S.principais>0 THEN S.quantidade*S.custo ELSE 0 END,
                   CASE WHEN S.quantidade>0 THEN U.instante ELSE NULL END
            FROM estoque_produtos P JOIN estoque_saldos S ON S.produto=P.produto
            JOIN estoque_filiais F ON F.filial=S.filial
            LEFT JOIN ultimas U ON U.filial=S.filial AND U.produto=P.produto
            WHERE P.elegivel AND S.filial IN (SELECT unnest(?::INTEGER[]))
            ORDER BY S.filial,P.produto''', [codigos]).fetchall()

            fim = agora + timedelta(microseconds=1) if historico else agora.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)
            movimentos = db.execute('''WITH agrupados AS (
                SELECT empresa,filial,produto,MAX(instante) instante,
                    SUM(CASE WHEN tipo=2 THEN ABS(COALESCE(quantidade,0)) ELSE 0 END) vendas,
                    SUM(CASE WHEN tipo=1 THEN ABS(COALESCE(quantidade,0)) ELSE 0 END) devolucoes,
                    SUM(CASE WHEN tipo=2 THEN ABS(COALESCE(valor,0)) ELSE 0 END) valor_vendas,
                    SUM(CASE WHEN tipo=1 THEN ABS(COALESCE(valor,0)) ELSE 0 END) valor_devolucoes
                FROM movimentos WHERE instante >= ? AND instante < ?
                  AND filial IN (SELECT unnest(?::INTEGER[]))
                  AND ((tipo=2 AND operacao IN (SELECT unnest(?::INTEGER[])))
                    OR (tipo=1 AND operacao IN (SELECT unnest(?::INTEGER[]))))
                GROUP BY empresa,filial,produto
            )
            SELECT A.filial,A.produto,A.instante,A.vendas-A.devolucoes,A.valor_vendas-A.valor_devolucoes,
                   P.descricao,P.marca,P.nome_grupo,F.nome,S.quantidade,
                   CASE WHEN V.principais>0 THEN S.quantidade*V.custo ELSE 0 END,
                   GREATEST(1,V.principais)
            FROM agrupados A JOIN estoque_produtos P ON P.produto=A.produto
            JOIN estoque_filiais F ON F.filial=A.filial
            JOIN estoque_saldos S ON S.filial=A.filial AND S.produto=A.produto
            JOIN estoque_saldos V ON V.filial=A.empresa AND V.produto=A.produto
            WHERE A.vendas<>0 OR A.devolucoes<>0 ORDER BY A.empresa,A.filial,A.produto''',
                [inicio, fim,
                 codigos, list(escopo.saidas), list(escopo.devolucoes)]).fetchall()
            mensal = []
            if historico:
                mensal = db.execute("""SELECT date_trunc('month',m.instante) mes,
                    sum((CASE WHEN tipo=2 THEN 1 ELSE -1 END)*abs(coalesce(m.quantidade,0))*greatest(1,v.principais)),
                    sum((CASE WHEN tipo=2 THEN 1 ELSE -1 END)*abs(coalesce(m.valor,0))*greatest(1,v.principais))
                    FROM movimentos m JOIN estoque_produtos p USING(produto)
                    JOIN estoque_saldos v ON v.filial=m.empresa AND v.produto=m.produto
                    JOIN estoque_saldos s ON s.filial=m.filial AND s.produto=m.produto
                    WHERE m.filial=? AND m.instante<=? AND
                     ((tipo=2 AND operacao IN (SELECT unnest(?::INTEGER[]))) OR
                      (tipo=1 AND operacao IN (SELECT unnest(?::INTEGER[]))))
                     AND (?='' OR coalesce(nullif(p.marca,''),'Sem marca')=?)
                     AND (?='' OR coalesce(nullif(p.nome_grupo,''),'Sem grupo')=?)
                    GROUP BY 1 ORDER BY 1""",[cod_filial,agora,list(escopo.saidas),list(escopo.devolucoes),
                                              marca,marca,grupo,grupo]).fetchall()
            db.commit()
        except BaseException:
            db.rollback()
            raise

    por_chave = {(int(f), int(p)): dict(cod_produto=int(p), produto=descricao,
        marca=nome_marca or 'Sem marca', grupo=nome_grupo or 'Sem grupo', empresa=nome_filial or 'Sem filial',
        quantidade_estoque=float(qtd), valor_estoque=float(valor), data_ultima_venda=ultima)
        for f, p, descricao, nome_marca, nome_grupo, nome_filial, qtd, valor, ultima in estoque}
    por_movimento = defaultdict(list)
    for f, p, data, qtd, valor, descricao, nome_marca, nome_grupo, nome_filial, estoque_qtd, estoque_valor, repeticoes in movimentos:
        if inicio <= data <= agora:
            row = dict(cod_produto=int(p), produto=descricao, marca=nome_marca or 'Sem marca',
                grupo=nome_grupo or 'Sem grupo', empresa=nome_filial or 'Sem filial',
                quantidade_estoque=float(estoque_qtd), valor_estoque=float(estoque_valor),
                data_movimento=data, quantidade_movimentada=float(qtd), valor_venda=float(valor))
            por_movimento[(int(f), int(p))].extend([row] * int(repeticoes))

    produtos, opcoes = [], {'brands': set(), 'groups': set(), 'branches': set()}
    meses_data = {dt.strftime('%Y-%m'): {'mes': dt.strftime('%m/%y'), 'compras': 0.0, 'vendas': 0.0,
                  'valor': 0.0, 'valor_compras': 0.0} for dt in
                  (_inicio_mes(agora, offset) for offset in range(meses - 1, -1, -1))}
    movimentos_total = 0.0
    for chave in por_chave.keys() | por_movimento.keys():
        registro, linhas = por_chave.get(chave), por_movimento.get(chave, ())
        fonte = registro or linhas[-1]
        item_marca, item_grupo, item_filial = fonte['marca'], fonte['grupo'], fonte['empresa']
        opcoes['brands'].add(item_marca)
        opcoes['groups'].add(item_grupo)
        opcoes['branches'].add(item_filial)
        if (marca and marca != item_marca) or (grupo and grupo != item_grupo) or (filial and filial != item_filial):
            continue
        quantidade, valor = fonte['quantidade_estoque'], fonte['valor_estoque']
        vendas = sum(linha['quantidade_movimentada'] for linha in linhas)
        cobertura = quantidade / (vendas / meses) if vendas > 0 else None
        status = ('faltando' if quantidade <= 0 else 'excesso' if cobertura is None else
                  'faltando' if cobertura < 1 else 'alerta' if cobertura < 2 else
                  'excesso' if cobertura > 6 else 'atendendo')
        ultima = registro['data_ultima_venda'] if registro else None
        produto = {'cod_produto': chave[1], 'produto': fonte['produto'] or f'Produto {chave[1]}',
                   'marca': item_marca, 'grupo': item_grupo, 'empresa': item_filial,
                   'quantidade_estoque': quantidade, 'valor_estoque': valor, 'total_vendas': vendas,
                   'cobertura_meses': cobertura, 'status': status,
                   'dias_sem_venda': max(0, (agora - ultima).days) if ultima else None}
        produtos.append(produto)
        for linha in linhas:
            item = meses_data.get(linha['data_movimento'].strftime('%Y-%m'))
            if item:
                movimentos_total += linha['quantidade_movimentada']
                item['vendas'] += linha['quantidade_movimentada']
                item['valor'] += linha['valor_venda']

    if historico:
        meses_data = {mes: {'mes': mes.strftime('%m/%y'), 'compras': 0.0, 'valor_compras': 0.0,
                            'vendas': float(qtd), 'valor': float(valor)} for mes,qtd,valor in mensal}
        movimentos_total = sum(m['vendas'] for m in meses_data.values())

    status_dados = []
    for codigo, nome in (('atendendo', 'Atendendo'), ('alerta', 'Alerta'), ('faltando', 'Ruptura'), ('excesso', 'Excesso')):
        itens = [p for p in produtos if p['status'] == codigo]
        if itens:
            status_dados.append({'name': nome, 'value': len(itens),
                'quantity': sum(p['quantidade_estoque'] for p in itens), 'percent': len(itens) / len(produtos) * 100})
    excesso = [p for p in produtos if p['status'] == 'excesso' and p['quantidade_estoque'] > 0]
    ociosos = [p for p in produtos if p['quantidade_estoque'] > 0 and
               (p['dias_sem_venda'] is None or p['dias_sem_venda'] > 90)]
    coberturas = [p['cobertura_meses'] for p in produtos if p['cobertura_meses'] is not None]
    resumo = {'totalProducts': len(produtos), 'withStock': sum(p['quantidade_estoque'] > 0 for p in produtos),
        'totalValue': sum(p['valor_estoque'] for p in produtos), 'out': sum(p['quantidade_estoque'] <= 0 for p in produtos),
        'low': sum(p['status'] == 'alerta' for p in produtos),
        'critical': sum(p['status'] == 'faltando' and p['quantidade_estoque'] > 0 for p in produtos),
        'excess': len(excesso), 'idleCapital': sum(p['valor_estoque'] for p in ociosos),
        'excessValue': sum(p['valor_estoque'] for p in excesso),
        'averageCoverage': sum(coberturas) / len(coberturas) if coberturas else None,
        'sales': sum(p['total_vendas'] for p in produtos), 'movements': movimentos_total,
        'noSale': sum(p['total_vendas'] == 0 for p in produtos), 'months': list(meses_data.values()),
        'status': status_dados, 'brands': _distribuicao(produtos, 'marca'),
        'groups': _distribuicao(produtos, 'grupo'), 'branches': _distribuicao(produtos, 'empresa')}
    dados = {'release': 'estoque-preparado-1', 'cod_empresa_bi': int(base.empresa),
        'cod_empresas': codigos, 'anos': anos,
        'filiais_disponiveis': [{'codigo': f, 'nome': n} for f,n in filiais if f in escopo.filiais], 'atualizado_em': agora.isoformat(),
        'summary': resumo, 'filteredCount': len(produtos),
        'options': {key: sorted(values) for key, values in opcoes.items()},
        'topValue': sorted(produtos, key=lambda p: -p['valor_estoque'])[:10],
        'topRisk': sorted((p for p in produtos if p['status'] in ('faltando', 'alerta')),
                          key=lambda p: p['cobertura_meses'] if p['cobertura_meses'] is not None else -1)[:10],
        'topExcess': sorted(excesso, key=lambda p: -p['valor_estoque'])[:10]}
    if datetime.now(timezone.utc) - quando >= VALIDADE:
        raise RelatorioVencido('Os dados de estoque venceram durante a consulta')
    return {'origem': quando, 'versao': versao, 'dados': dados}
