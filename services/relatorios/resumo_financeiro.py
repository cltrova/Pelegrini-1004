"""Cruza a carteira a receber e os pedidos pendentes usando as réplicas da VPS."""
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import json
import re
import sqlite3
from zoneinfo import ZoneInfo

from estoque_rsys import ESCOPOS
from historico import RelatorioVencido, VALIDADE, VersaoTrocada
from pedidos_abertos_rsys import CAMPOS
from resumo_clientes import ATRASOS, SITUACOES, preparar as preparar_carteira
from resumo_diagnostico import diagnosticar, perfil_cliente
from titulos_preparados import obter as obter_totais_titulos


VALOR_PEDIDO = CAMPOS.index('ValorTotalPedido')
RECEBER = 2
BRASIL = ZoneInfo('America/Sao_Paulo')
STATUS = {
    'todos': '', 'pago': 'pagamento IS NOT NULL', 'a_receber': 'pagamento IS NULL',
    'faturado_a_receber': 'pagamento IS NULL', 'vencida': "situacao='vencida'",
    'a_vencer': "situacao IN ('a_vencer','vence_hoje')", 'em_aberto_nao_faturado': '0',
}
ORDENS = {
    'documento': 'documento', 'vencimento': 'vencimento', 'cliente': "casefold(COALESCE(nome_cliente,cliente,''))",
    'valor': 'CASE WHEN pagamento IS NULL THEN saldo ELSE recebido END', 'situacao': 'situacao',
}
GATILHOS = ('atrasado', 'd0', 'd1', 'd3')
VISOES_COBRANCA = ('cobranca', 'simulador')
VISOES_PEDIDOS = ('pedidos', 'lista-pedidos')


def _fila_cobranca(db, filiais, params, gatilhos):
    totais = dict.fromkeys(GATILHOS, 0)
    if not gatilhos:
        return dict(gatilhos=totais, itens=[])
    hoje = date.fromisoformat(params['hoje'])
    datas = tuple((hoje + timedelta(days=d)).isoformat() for d in range(5))
    faixas = {
        'atrasado': ('1901-01-01', datas[0]), 'd0': (datas[0], datas[1]),
        'd1': (datas[1], datas[2]), 'd3': (datas[3], datas[4]),
    }
    filtros = []
    params = dict(params)
    for g in GATILHOS:
        if g not in gatilhos:
            continue
        filtros.append(f'(DataVencimento>=:{g}_inicio AND DataVencimento<:{g}_fim)')
        params[f'{g}_inicio'], params[f'{g}_fim'] = faixas[g]
    lista = ','.join(map(str, filiais))
    cte = f'''WITH C AS (
        SELECT Empresa filial,CodDuplicata codigo,trim(CodEntidade) cliente,DataVencimento vencimento,
            DataDocumento documento,ValorDuplicata+ValorJuros-ValorDesconto-ValorRecebido saldo,
            CASE WHEN DataVencimento<:hoje THEN 'atrasado'
                 WHEN DataVencimento<:amanha THEN 'd0'
                 WHEN DataVencimento<:depois THEN 'd1' ELSE 'd3' END gatilho
        FROM Duplicatas WHERE Empresa IN ({lista}) AND TipoDuplicata={RECEBER}
            AND (DataPagamento IS NULL OR DataPagamento<'1901-01-01') AND ({' OR '.join(filtros)}))'''
    params.update(amanha=datas[1], depois=datas[2])
    totais.update(db.execute(f'{cte} SELECT gatilho, COUNT(*) FROM C GROUP BY gatilho', params))
    itens = [dict(linha) for linha in db.execute(f'''{cte}, P AS (SELECT * FROM C
        ORDER BY CASE gatilho WHEN 'atrasado' THEN 0 WHEN 'd0' THEN 1 WHEN 'd1' THEN 2 ELSE 3 END,
            saldo DESC,filial,codigo LIMIT :limite OFFSET :inicio_pagina)
        SELECT P.*, N.nome nome_cliente,
            CASE gatilho WHEN 'atrasado' THEN 'vencida' WHEN 'd0' THEN 'vence_hoje' ELSE 'a_vencer' END situacao
        FROM P LEFT JOIN clientes_duplicatas N ON N.codigo=P.cliente
        ORDER BY CASE gatilho WHEN 'atrasado' THEN 0 WHEN 'd0' THEN 1 WHEN 'd1' THEN 2 ELSE 3 END,
            saldo DESC,filial,P.codigo''', params)]
    return dict(gatilhos=totais, itens=itens)


def _amostra_cobranca(db, filiais, params):
    por_filial = ' UNION ALL '.join(f'''SELECT * FROM (SELECT * FROM ({_titulos((f,), None, None)})
        ORDER BY documento DESC,codigo DESC LIMIT :limite)''' for f in filiais)
    return dict(itens=[dict(linha) for linha in db.execute(f'''SELECT * FROM ({por_filial})
        ORDER BY documento DESC,filial,codigo DESC LIMIT :limite''', params)])


def _centavos(valor):
    if valor is None:
        return None
    centavos = Decimal(str(valor)) * 100
    if centavos != centavos.to_integral_value():
        raise ValueError('Pedido com fração de centavo')
    return int(centavos)


def _fechamento(linha, empresa, filial, agora):
    if not linha or linha[:2] != (empresa, filial) or linha[4] != 1:
        raise RelatorioVencido('A carteira financeira ainda aguarda conciliação')
    origem = datetime.fromisoformat(linha[3])
    if not timedelta(0) <= agora - origem < VALIDADE:
        raise RelatorioVencido('A carteira financeira aguarda atualização')
    return origem, f'{linha[2]}@{linha[3]}'


def _intervalo(coluna, inicio, fim):
    return (f' AND {coluna}>=:inicio' if inicio is not None else '') + (
            f' AND {coluna}<:fim' if fim is not None else '')


def _fim_exclusivo(fim):
    return ((fim + timedelta(days=1)).isoformat() if fim < date.max else '9999-12-31T24:00:00') if fim else None


def _titulos(filiais, inicio, fim, cliente=''):
    periodo = _intervalo('D.DataDocumento', inicio, fim)
    filtro_cliente = ' AND trim(D.CodEntidade)=:cliente' if cliente else ''
    lista = ','.join(map(str, filiais))
    return f'''SELECT D.Empresa filial,D.CodDuplicata codigo,trim(D.CodEntidade) cliente,C.nome nome_cliente,D.CodVendInterno vendedor,
        D.DataDocumento documento,IIF(D.DataVencimento>='1901-01-01',D.DataVencimento,NULL) vencimento,
        IIF(D.DataPagamento>='1901-01-01',D.DataPagamento,NULL) pagamento,
        CASE WHEN D.DataPagamento>='1901-01-01' THEN 'pago'
             WHEN D.DataVencimento<'1901-01-01' THEN 'a_vencer'
             WHEN D.DataVencimento<:hoje THEN 'vencida'
             WHEN substr(D.DataVencimento,1,10)=:hoje THEN 'vence_hoje'
             ELSE 'a_vencer' END situacao,
        D.ValorDuplicata original,D.ValorRecebido recebido,
        D.ValorDuplicata+D.ValorJuros-D.ValorDesconto-D.ValorRecebido saldo,
        COALESCE(IIF(D.CodPedido>0,D.CodPedido,NULL),N.pedido) pedido,N.operacao operacao
        FROM Duplicatas D LEFT JOIN notas_duplicatas N
          ON N.empresa=D.Empresa AND N.tipo=D.TipoControle AND N.controle=D.CodControle
        LEFT JOIN clientes_duplicatas C ON C.codigo=trim(D.CodEntidade)
        WHERE D.Empresa IN ({lista}) AND D.TipoDuplicata={RECEBER}{periodo}{filtro_cliente}'''


def _pedidos(filiais, inicio, fim, cliente=''):
    periodo = _intervalo('P.data', inicio, fim)
    filtro_cliente = ' AND trim(P.cliente)=:cliente' if cliente else ''
    # O + remove a afinidade do lado direito, preservando a busca pelas chaves brutas do título.
    return ' UNION ALL '.join(f'''SELECT {f} filial,P.pedido codigo,P.data documento,P.cliente,P.interno vendedor,
        json_extract(E.dados,'$[0]') nome_cliente,
        centavos(json_extract(P.dados,'$[{VALOR_PEDIDO}]')) valor
        FROM p{f}.pedidos P LEFT JOIN p{f}.cadastros E ON E.tabela='Entidades' AND E.codigo=P.cliente
        WHERE P.pedido>0{periodo}{filtro_cliente} AND NOT EXISTS (
            SELECT 1 FROM Duplicatas D WHERE D.Empresa={f} AND D.TipoDuplicata={RECEBER}
              AND D.CodPedido=+P.pedido AND D.CodPedido>0
        ) AND NOT EXISTS (
            SELECT 1 FROM notas_duplicatas N CROSS JOIN Duplicatas D ON D.Empresa=N.empresa
                AND D.TipoControle=+N.tipo AND D.CodControle=+N.controle
            WHERE N.empresa={f} AND N.pedido=P.pedido AND N.pedido>0 AND D.TipoDuplicata={RECEBER}
              AND COALESCE(D.CodPedido,0)<=0
        )''' for f in filiais)


def _filtrar_titulos(sql, status, busca, anos, meses, venc_inicio, venc_fim):
    filtros = [STATUS[status]]
    if busca:
        filtros.append("instr(casefold(COALESCE(nome_cliente,'')||' '||COALESCE(cliente,'')||' '||codigo),:busca)>0")
    if anos:
        filtros.append('substr(vencimento,1,4) IN (SELECT value FROM json_each(:anos))')
    if meses:
        filtros.append('substr(vencimento,6,2) IN (SELECT value FROM json_each(:meses))')
    if venc_inicio:
        filtros.append('vencimento>=:venc_inicio')
    if venc_fim:
        filtros.append('vencimento<:venc_fim')
    ativos = [f for f in filtros if f]
    return f'SELECT * FROM ({sql}) WHERE ' + ' AND '.join(ativos) if ativos else sql


def consultar(duplicatas, pedidos, empresa, filial=None, *, inicio=None, fim=None, visao='resumo',
              limite=100, inicio_pagina=0, versao=None, agora=None, busca='', status='todos', anos=(), meses=(),
              venc_inicio=None, venc_fim=None, ordem='documento', direcao='desc', desde_versao=None,
              derivar_filial=False, cliente='', incluir_carteira=False, recorte_carteira=None, gatilhos=GATILHOS):
    if (empresa not in ESCOPOS or (filial is not None and (type(filial) is not int or filial not in ESCOPOS[empresa].filiais))
            or (inicio is not None and type(inicio) is not date) or (fim is not None and type(fim) is not date)
            or (inicio is not None and fim is not None and inicio > fim)
            or visao not in ('resumo','diagnostico','duplicatas','titulos','perfil-cliente',*VISOES_PEDIDOS,*VISOES_COBRANCA)
            or type(limite) is not int or not 1 <= limite <= 500
            or type(inicio_pagina) is not int or not 0 <= inicio_pagina <= 2_147_483_647):
        raise ValueError('Escopo, intervalo ou página financeira inválidos')
    cliente = cliente.strip()
    if (status not in STATUS or ordem not in ORDENS or direcao not in ('asc','desc') or len(busca) > 100
            or (venc_inicio is not None and type(venc_inicio) is not date) or (venc_fim is not None and type(venc_fim) is not date)
            or (venc_inicio is not None and venc_fim is not None and venc_inicio > venc_fim)
            or len(anos) > 100 or any(not re.fullmatch(r'[0-9]{4}', ano) for ano in anos)
            or len(meses) > 12 or any(not re.fullmatch(r'0[1-9]|1[0-2]', mes) for mes in meses)
            or (visao in VISOES_PEDIDOS and ordem != 'documento')
            or (cliente and (len(cliente) > 32 or not cliente.isprintable()))
            or (visao == 'perfil-cliente' and not cliente)
            or (visao in VISOES_COBRANCA and limite > 100)
            or (visao == 'simulador' and inicio_pagina != 0)
            or (visao in ('titulos', 'lista-pedidos') and
                (incluir_carteira or recorte_carteira is not None or derivar_filial))
            or (visao == 'cobranca' and (len(gatilhos) != len(set(gatilhos)) or any(g not in GATILHOS for g in gatilhos)))):
        raise ValueError('Filtro ou ordenação financeira inválidos')
    filiais = (filial,) if filial is not None else ESCOPOS[empresa].filiais
    filiais_consulta = filiais
    if recorte_carteira is not None:
        filial_recorte, situacao, atraso = recorte_carteira
        if ((filial_recorte is not None and filial_recorte not in filiais)
                or situacao not in SITUACOES or atraso not in ATRASOS):
            raise ValueError('Recorte de clientes inválido')
        if filial_recorte is not None:
            filiais_consulta = (filial_recorte,)
    agora = agora or datetime.now(timezone.utc)
    busca = busca.strip().casefold()
    params = dict(inicio=inicio.isoformat() if inicio else None, fim=_fim_exclusivo(fim),
                  hoje=agora.astimezone(BRASIL).date().isoformat(), limite=limite, inicio_pagina=inicio_pagina,
                  busca=busca, anos=json.dumps(anos), meses=json.dumps(meses), cliente=cliente,
                  venc_inicio=venc_inicio.isoformat() if venc_inicio else None, venc_fim=_fim_exclusivo(venc_fim))
    titulos = _filtrar_titulos(_titulos(filiais_consulta, inicio, fim, cliente), status, busca if visao not in VISOES_PEDIDOS else '',
                              anos, meses, venc_inicio, venc_fim)
    pendentes = _pedidos(filiais_consulta, inicio, fim, cliente)
    if recorte_carteira is not None:
        condicoes = []
        if situacao != 'todos':
            condicoes.append('situacao=:situacao_carteira')
            params['situacao_carteira'] = situacao
        if faixa := ATRASOS[atraso]:
            condicoes.append("(CASE WHEN situacao='vencida' THEN julianday(:hoje)-julianday(substr(vencimento,1,10))"
                             " ELSE 0 END) BETWEEN :atraso_minimo AND :atraso_maximo")
            params['atraso_minimo'], params['atraso_maximo'] = faixa
        if condicoes:
            titulos = f"SELECT * FROM ({titulos}) WHERE {' AND '.join(condicoes)}"
        if situacao != 'todos' or atraso not in ('todos', 'sem_atraso'):
            pendentes = 'SELECT NULL cliente, NULL valor WHERE 0'
    if busca and visao in VISOES_PEDIDOS:
        pendentes = f'''SELECT * FROM ({pendentes}) WHERE
            instr(casefold(COALESCE(nome_cliente,'')||' '||COALESCE(cliente,'')||' '||codigo),:busca)>0'''
    arquivo = duplicatas / f'duplicatas-{empresa}.sqlite'
    filiais_pedidos = () if visao in (*VISOES_COBRANCA, 'titulos') else filiais
    try:
        with closing(sqlite3.connect(arquivo.resolve().as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
            db.row_factory = sqlite3.Row
            db.create_function('centavos', 1, _centavos, deterministic=True)
            db.create_function('casefold', 1, str.casefold, deterministic=True)
            for f in filiais_pedidos:
                origem = pedidos / f'pedidos-{empresa}-{f}.sqlite'
                db.execute(f'ATTACH DATABASE ? AS p{f}', (origem.resolve().as_uri() + '?mode=ro',))
            db.execute('BEGIN')
            financeiro = db.execute('SELECT empresa,NULL,watermark,origem,reconciliada,identidade FROM replica WHERE id=1').fetchone()
            if db.execute('PRAGMA main.user_version').fetchone()[0] < 2:
                raise RelatorioVencido('Notas e clientes ainda aguardam conciliação')
            origens = [_fechamento(tuple(financeiro) if financeiro else None, empresa, None, agora)]
            versoes_dados = [f'{financeiro[5]}:{financeiro[2]}']
            for f in filiais_pedidos:
                estado = db.execute(f'SELECT empresa,filial,watermark,origem,reconciliada,identidade FROM p{f}.estado WHERE id=1').fetchone()
                origens.append(_fechamento(tuple(estado) if estado else None, empresa, f, agora))
                versoes_dados.append(f'{estado[5]}:{estado[2]}')
            dados_em = min(d for d, _ in origens)
            if visao in ('titulos', 'lista-pedidos'):
                versao_atual = '|'.join((*versoes_dados, params['hoje']))
            else:
                versao_atual = '|'.join(v for _, v in origens)
            if desde_versao == versao_atual:
                return None
            if versao is not None and versao != versao_atual:
                raise VersaoTrocada('A versão do Resumo Financeiro mudou')
            if recorte_carteira is not None:
                return preparar_carteira(db, titulos, pendentes, params, recorte=True)
            if visao in VISOES_COBRANCA:
                dados = (_fila_cobranca(db, filiais, params, gatilhos) if visao == 'cobranca'
                         else _amostra_cobranca(db, filiais, params))
                dados.update(cod_empresa_bi=empresa, filiais=list(filiais), hoje=params['hoje'])
                return dict(dados=dados, origem=dados_em, versao=versao_atual)
            preparados = obter_totais_titulos(db, filiais) if visao == 'titulos' else None
            if preparados and preparados[2] != filiais:
                ativas = preparados[2] or filiais[:1]
                titulos = _filtrar_titulos(_titulos(ativas, inicio, fim, cliente), status, busca,
                    anos, meses, venc_inicio, venc_fim)
                if not preparados[2]:
                    titulos = f'SELECT * FROM ({titulos}) WHERE 0'
            sem_filtros = (not (inicio or fim or venc_inicio or venc_fim or cliente or busca or anos or meses)
                           and status == 'todos')
            indicadores_adicionais = '' if visao == 'titulos' else '''
                COUNT(*) FILTER (WHERE pagamento IS NULL) titulos_abertos,
                COUNT(*) FILTER (WHERE pagamento IS NULL AND vencimento<:hoje) titulos_vencidos,
                COUNT(DISTINCT cliente) FILTER (WHERE pagamento IS NULL AND vencimento<:hoje) clientes_inadimplentes,
                COALESCE(SUM(MAX(saldo,0)) FILTER (WHERE pagamento IS NULL AND vencimento<:hoje),0) saldo_vencido_centavos,'''
            if visao == 'lista-pedidos':
                totais_titulos = {}
            elif preparados and sem_filtros:
                totais_titulos = preparados[0]
            else:
                totais_titulos = dict(db.execute(f'''WITH T AS ({titulos}) SELECT COUNT(*) titulos,
                    {indicadores_adicionais}
                    COALESCE(SUM(MAX(saldo,0)) FILTER (WHERE pagamento IS NULL),0) saldo_aberto_centavos,
                    COALESCE(SUM(MAX(recebido,0)),0) recebido_centavos FROM T''', params).fetchone())
            totais_pedidos = dict(db.execute(f'''WITH P AS ({pendentes}) SELECT COUNT(*) pedidos_abertos,
                COALESCE(SUM(MAX(valor,0)),0) pedidos_centavos FROM P''', params).fetchone()) if filiais_pedidos else {}
            itens = []
            totais = {**totais_titulos, **totais_pedidos}
            carteira = preparar_carteira(db, titulos, pendentes, params) if incluir_carteira else None
            diagnostico = diagnosticar(db, titulos, params, totais, carteira) if visao == 'diagnostico' else None
            perfil = perfil_cliente(db, titulos, params, totais) if visao == 'perfil-cliente' else None
            escopo_equivalente = None
            if diagnostico is not None and derivar_filial and len(filiais) > 1:
                filiais_com_dados = [f for f in filiais if db.execute('''SELECT 1 FROM Duplicatas
                    WHERE Empresa=? AND TipoDuplicata=? LIMIT 1''', (f, RECEBER)).fetchone() or
                    db.execute(f'SELECT 1 FROM p{f}.pedidos LIMIT 1').fetchone()]
                if len(filiais_com_dados) == 1:
                    f = filiais_com_dados[0]
                    estado_local = origens[0], origens[1 + filiais.index(f)]
                    escopo_equivalente = f, min(d for d, _ in estado_local), '|'.join(v for _, v in estado_local)
            if visao in ('duplicatas','titulos','perfil-cliente',*VISOES_PEDIDOS):
                consulta = pendentes if visao in VISOES_PEDIDOS else titulos
                itens = [dict(r) for r in db.execute(f'''SELECT * FROM ({consulta})
                    ORDER BY {ORDENS[ordem]} {direcao},filial,codigo LIMIT :limite OFFSET :inicio_pagina''', params)]
            if visao == 'titulos':
                anos_disponiveis = preparados[1] if preparados else [linha[0] for linha in db.execute(f'''SELECT DISTINCT substr(DataVencimento,1,4) ano
                    FROM Duplicatas WHERE Empresa IN ({','.join(map(str, filiais))}) AND TipoDuplicata={RECEBER}
                    AND DataVencimento>='1901-01-01' ORDER BY ano DESC''')]
    except sqlite3.DatabaseError as erro:
        raise RelatorioVencido('Réplica financeira indisponível') from erro
    dados = dict(cod_empresa_bi=empresa, filiais=list(filiais), hoje=params['hoje'], itens=itens, totais=totais)
    if visao == 'titulos':
        dados['anos'] = anos_disponiveis
    if diagnostico is not None:
        dados['diagnostico'] = diagnostico
    if perfil is not None:
        dados['perfil'] = perfil
    resultado = dict(dados=dados, origem=dados_em, versao=versao_atual)
    if escopo_equivalente:
        f, origem, identificador = escopo_equivalente
        resultado['filial_equivalente'] = (f, dict(dados={**dados, 'filiais': [f]}, origem=origem, versao=identificador))
    if carteira is not None:
        resultado['carteira'] = carteira
        if escopo_equivalente:
            resultado['filial_equivalente'][1]['carteira'] = carteira
    return resultado
