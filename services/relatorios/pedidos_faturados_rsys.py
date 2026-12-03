"""Campos brutos de vendas faturadas e devoluções para preparar a consulta na VPS."""
from datetime import date, timedelta

from estoque_rsys import ESCOPOS
from produtos_rsys import KEYS, MAX_DOCUMENTS, RecargaNecessaria, lotes


MAX_LINHAS = 5000
MAX_DIAS_LOTE = 31
SEM_MOVIMENTO = -2_147_483_649
CHAVES = {nome: KEYS[nome] for nome in ('NotasFiscais','MovEstoque','MovEstoqueImposto','Pedidos','Operacoes',
                                       'Entidades','Vendedores','Cidades','Empresas')}
CHAVES.update(MetaVendedor=('Codigo','Empresa'), MetaVendedorItem=('CodMeta','Empresa','CodVendedor','Sequencia'))
COLUNAS = (
    'filial', 'empresa_nome', 'tipo_nota', 'documento', 'data', 'pedido', 'cliente_codigo',
    'cliente_nome', 'nome_fantasia', 'cidade', 'estado', 'vendedor_codigo', 'vendedor_nome',
    'numero_nf', 'valor_nota', 'comissao', 'valor_movimento', 'substituicao', 'desconto',
    'desconto_servico', 'custo_fornecedor', 'fator_custo', 'quantidade',
)


def _filial(empresa, filial):
    if empresa not in ESCOPOS or type(filial) is not int or filial not in ESCOPOS[empresa].filiais:
        raise ValueError('Filial fora do escopo de pedidos faturados')


TIPOS_NOTA = '((N.TipoControle=2 AND O.TipoMovimento=0) OR (N.TipoControle=1 AND O.TipoMovimento=1))'
MOVIMENTO = f'COALESCE(M.NumLancamento,{SEM_MOVIMENTO})'
CAMPOS_SQL = f'''N.Empresa,E.Nome,N.TipoControle,N.CodControle,N.DataMovimento,
    M.CodPedido,N.CodEntidade,T.RazaoSocial,T.NomeFantasia,C.Nome,C.CodEstado,
    ISNULL(P.CodVendInterno,N.CodVendInterno),V.Nome,N.NumDocumento,N.ValorTotalNota,N.ValorComissaoInterno,
    M.ValorTotal,M.ValorSubTrib,I.ValorDesconto,I.ValorDescontoServicos,M.ValorCustoFor,M.FatorRedCusto,M.QuantAtendida,
    {MOVIMENTO}'''
JUNCAO_MOVIMENTO = '''LEFT JOIN dbo.MovEstoque M
        ON M.Empresa=N.Empresa AND M.TipoControle=N.TipoControle AND M.CodControle=N.CodControle'''
JUNCAO_PEDIDO = 'LEFT JOIN dbo.Pedidos P ON P.Empresa=M.Empresa AND P.CodPedido=M.CodPedido'
JUNCAO_CLIENTE = 'LEFT JOIN dbo.Entidades T ON T.Codigo=N.CodEntidade'
JUNCOES = f'''{JUNCAO_MOVIMENTO}
    LEFT JOIN dbo.MovEstoqueImposto I ON I.Empresa=M.Empresa AND I.NumLancamento=M.NumLancamento
    {JUNCAO_PEDIDO}
    JOIN dbo.Operacoes O ON O.Codigo=N.CodOperacao
    {JUNCAO_CLIENTE}
    LEFT JOIN dbo.Vendedores V ON V.Codigo=ISNULL(P.CodVendInterno,N.CodVendInterno)
    LEFT JOIN dbo.Cidades C ON C.Codigo=T.CodCidade
    LEFT JOIN dbo.Empresas E ON E.Codigo=N.Empresa'''


def proximo_dia(cursor, empresa, filial, inicio=None, *, descendente=False):
    _filial(empresa, filial)
    ordem = 'DESC' if descendente else 'ASC'
    filtro = ' AND N.DataMovimento>=%s' if inicio is not None else ''
    params = (filial, inicio) if inicio is not None else (filial,)
    cursor.execute(f'''SELECT TOP (1) N.DataMovimento FROM dbo.NotasFiscais N WITH (INDEX(NotasFiscais5))
        JOIN dbo.Operacoes O ON O.Codigo=N.CodOperacao
        WHERE N.Empresa=%s AND N.DataMovimento IS NOT NULL AND N.FlagCancelada=0 AND {TIPOS_NOTA}{filtro}
        ORDER BY N.DataMovimento {ordem} OPTION(MAXDOP 1)''', params)
    linha = cursor.fetchone()
    return linha[0].date() if linha else None


def ler_paginas(cursor, empresa, filial, inicio, fim, *, lote=MAX_LINHAS):
    _filial(empresa, filial)
    if (type(inicio) is not date or type(fim) is not date or inicio.year < 1753 or not 1 <= (fim-inicio).days <= MAX_DIAS_LOTE
            or type(lote) is not int or not 1 <= lote <= MAX_LINHAS):
        raise ValueError('Intervalo inválido de pedidos faturados')
    parametros = (filial, inicio, fim)
    consulta = f'''SELECT TOP ({lote}) {CAMPOS_SQL}
        FROM dbo.NotasFiscais N WITH (INDEX(NotasFiscais5),FORCESEEK)
        {JUNCOES}
        WHERE N.Empresa=%s AND N.DataMovimento>=%s AND N.DataMovimento<%s AND N.FlagCancelada=0
          AND {TIPOS_NOTA}'''
    ordem = f' ORDER BY N.DataMovimento,N.TipoControle,N.CodControle,{MOVIMENTO} OPTION(MAXDOP 1, RECOMPILE)'
    cursor.execute(consulta + ordem, parametros)
    anterior = None
    while dados := cursor.fetchall():
        for r in dados:
            chave = (r[4], int(r[2]), int(r[3]), int(r[-1]))
            if r[0] != filial or not inicio <= chave[0].date() < fim or (anterior is not None and chave <= anterior):
                raise ValueError('A origem repetiu uma chave ou mudou o recorte de faturados')
            anterior = chave
        yield dados
        if len(dados) < lote:
            return
        ultima_data, tipo, documento, lancamento = anterior
        filtro = f''' AND N.DataMovimento>=%s AND (N.DataMovimento>%s OR
            (N.DataMovimento=%s AND (N.TipoControle>%s OR (N.TipoControle=%s AND
                (N.CodControle>%s OR (N.CodControle=%s AND {MOVIMENTO}>%s))))))'''
        cursor.execute(consulta + filtro + ordem,
                       (*parametros, ultima_data, ultima_data, ultima_data, tipo, tipo, documento, documento, lancamento))


def ler_dia(cursor, empresa, filial, dia):
    if type(dia) is not date or dia == date.max:
        raise ValueError('Data inválida de pedidos faturados')
    return [r[:-1] for pagina in ler_paginas(cursor, empresa, filial, dia, dia + timedelta(days=1)) for r in pagina]


def tem_notas(cursor, empresa, filial):
    _filial(empresa, filial)
    cursor.execute('''SELECT TOP (1) 1 FROM dbo.NotasFiscais WITH (INDEX(NotasFiscais3),FORCESEEK)
        WHERE Empresa=%s AND TipoControle IN (1,2) AND FlagCancelada=0 OPTION(MAXDOP 1)''', (filial,))
    return cursor.fetchone() is not None


def mudancas(cursor, filial, anterior, atual):
    resultado = dict.fromkeys(CHAVES, ())
    if anterior == atual:
        return resultado
    comandos = ['DECLARE @anterior bigint=%s, @atual bigint=%s, @filial int=%s;']
    for tabela, colunas in CHAVES.items():
        filtro = ' AND C.Empresa=@filial' if tabela in ('NotasFiscais','MovEstoque','MovEstoqueImposto','Pedidos') else ''
        comandos.append(f'''SELECT TOP ({MAX_DOCUMENTS + 1}) {','.join(colunas)}
            FROM CHANGETABLE(CHANGES dbo.{tabela},@anterior) C
            WHERE C.SYS_CHANGE_VERSION<=@atual{filtro} OPTION(MAXDOP 1);''')
    cursor.execute('\n'.join(comandos), (anterior, atual, filial))
    for i, tabela in enumerate(CHAVES):
        if i and not cursor.nextset():
            raise RecargaNecessaria('O RSYS não retornou as mudanças completas de Pedidos Faturados')
        linhas = cursor.fetchall()
        if len(linhas) > MAX_DOCUMENTS:
            raise RecargaNecessaria('Janela de mudanças de Pedidos Faturados acima do limite')
        resultado[tabela] = linhas
    return resultado


def documentos_atuais(cursor, filial, alteracoes, movimentos):
    documentos = {(int(t),int(c)) for _, t, c in alteracoes['NotasFiscais'] if t in (1,2)}
    for coluna, ids in (('NumLancamento', movimentos), ('CodPedido', {int(c) for _,c in alteracoes['Pedidos']})):
        for valores, params in lotes([(n,) for n in sorted(ids)]):
            cursor.execute(f'''SELECT DISTINCT TOP ({MAX_DOCUMENTS + 1}) M.TipoControle,M.CodControle
                FROM dbo.MovEstoque M JOIN (VALUES {valores}) K(codigo) ON K.codigo=M.{coluna}
                WHERE M.Empresa=%s AND M.TipoControle IN (1,2) AND M.CodControle IS NOT NULL OPTION(MAXDOP 1)''',
                           (*params, filial))
            documentos.update((int(t),int(c)) for t,c in cursor.fetchall())
    cadastros = {
        'Operacoes': ('N.CodOperacao',''), 'Entidades': ('N.CodEntidade',''), 'Empresas': ('N.Empresa',''),
        'Cidades': ('T.CodCidade',JUNCAO_CLIENTE),
        'Vendedores': ('ISNULL(P.CodVendInterno,N.CodVendInterno)',f'{JUNCAO_MOVIMENTO} {JUNCAO_PEDIDO}'),
    }
    for tabela, (coluna, juncao) in cadastros.items():
        for valores, params in lotes(alteracoes[tabela]):
            cursor.execute(f'''SELECT DISTINCT TOP ({MAX_DOCUMENTS + 1}) N.TipoControle,N.CodControle
                FROM dbo.NotasFiscais N {juncao} JOIN (VALUES {valores}) K(codigo) ON K.codigo={coluna}
                WHERE N.Empresa=%s AND N.TipoControle IN (1,2) AND N.FlagCancelada=0 OPTION(MAXDOP 1)''',
                           (*params, filial))
            documentos.update((int(t),int(c)) for t,c in cursor.fetchall())
    return documentos


def reler_documentos(cursor, filial, documentos):
    for valores, params in lotes(sorted(documentos)):
        cursor.execute(f'''SELECT {CAMPOS_SQL} FROM dbo.NotasFiscais N
            JOIN (VALUES {valores}) K(tipo,documento) ON K.tipo=N.TipoControle AND K.documento=N.CodControle
            {JUNCOES} WHERE N.Empresa=%s AND N.DataMovimento IS NOT NULL AND N.FlagCancelada=0
            AND {TIPOS_NOTA} OPTION(MAXDOP 1, RECOMPILE)''', (*params, filial))
        while pagina := cursor.fetchmany(MAX_LINHAS):
            if any(linha[0] != filial or (int(linha[2]), int(linha[3])) not in documentos for linha in pagina):
                raise ValueError('O RSYS retornou uma nota fora do recorte de faturados')
            yield pagina


def meses_das_metas(cursor, codigos):
    for valores, params in lotes([(c,) for c in sorted(codigos)]):
        cursor.execute(f'''SELECT M.DataInicial FROM dbo.MetaVendedor M JOIN (VALUES {valores}) K(codigo)
            ON M.Codigo=K.codigo WHERE M.DataInicial IS NOT NULL OPTION(MAXDOP 1)''', params)
        yield from (linha[0].strftime('%Y-%m') for linha in cursor.fetchall())


def ler_metas(cursor, ano, mes, vendedores=None):
    if (type(ano) is not int or not 1753 <= ano < 9999 or type(mes) is not int or not 1 <= mes <= 12
            or (vendedores is not None and (len(vendedores) > 1000
                or any(type(v) is not int or not 0 <= v <= 999999 for v in vendedores)))):
        raise ValueError('Recorte de metas de pedidos inválido')
    inicio = date(ano, mes, 1)
    fim = date(ano+(mes == 12), mes % 12+1, 1)
    filtro = ''
    if vendedores is not None:
        curinga = ','.join(['%s'] * len(vendedores))
        filtro = f' AND I.CodVendedor IN ({curinga})' if vendedores else ' AND 1=0'
    cursor.execute(f'''SELECT TOP ({MAX_LINHAS + 1}) M.Empresa,M.Codigo,I.CodVendedor,I.ValorMeta
        FROM dbo.MetaVendedor M LEFT JOIN dbo.MetaVendedorItem I
          ON I.CodMeta=M.Codigo{filtro}
        WHERE M.DataInicial>=%s AND M.DataInicial<%s OPTION(MAXDOP 1)''', (*(vendedores or ()), inicio, fim))
    dados = cursor.fetchall()
    if len(dados) > MAX_LINHAS:
        raise ValueError('Leitura das metas excedeu o limite do lote')
    return dados
