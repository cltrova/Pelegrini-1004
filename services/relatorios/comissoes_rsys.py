"""Lê os campos brutos para apuração de comissões na VPS."""
from datetime import date

from estoque_rsys import ESCOPOS


MAX_LINHAS = 5_000
MAX_DIAS_LOTE = 93
MAX_ALTERACOES = 10_000
CAMPOS_VENDAS = (
    'Empresa', 'CodPedido', 'DataFaturamento', 'CodVendInterno', 'CodOperacao',
    'ValorProdutos', 'ValorServicos', 'ValorDesconto', 'ValorDescontoServicos', 'ValorSubTrib',
    'ValorCustoMedTotal', 'ValorCustoSerTotal', 'ValorComissInterno', 'PrazoMedio',
)
CAMPOS_DEVOLUCOES = (
    'Empresa', 'TipoControle', 'CodControle', 'DataMovimento', 'CodVendInterno', 'CodOperacao',
    'ValorProdutos', 'ValorDesconto', 'ValorSubTrib',
)
INDICE_VENDAS = {'1004': 'IDX_N_Pedidos_006', '10041': 'IDX_N_Pedidos_003'}
FILTRO_VENDAS = 'TipoPedido IN (0,1) AND CodVendInterno>0'
FILTRO_DEVOLUCOES = 'TipoControle=1 AND FlagCancelada=0'
CHAVES_METAS = {'MetaVendedor': ('Codigo', 'Empresa'),
               'MetaVendedorItem': ('CodMeta', 'Empresa', 'CodVendedor', 'Sequencia')}
CADASTROS = (*CHAVES_METAS, 'Vendedores', 'Operacoes')
DEPENDENCIAS = ('Pedidos', 'NotasFiscais', *CADASTROS)


class LoteComissoesGrande(ValueError):
    pass


def filiais(empresa, filial=None):
    if empresa not in ESCOPOS or (filial is not None and (
            type(filial) is not int or filial not in ESCOPOS[empresa].filiais)):
        raise ValueError('Filial fora do escopo de comissões')
    return (filial,) if filial is not None else ESCOPOS[empresa].filiais


def _ler(cursor, consulta, params=()):
    cursor.execute(consulta, params)
    linhas = cursor.fetchall()
    if len(linhas) > MAX_LINHAS:
        raise LoteComissoesGrande('Divida o intervalo de comissões em lotes menores')
    return linhas


def _movimentos(cursor, empresa, filial, inicio, fim, tabela, campos, campo_data, indice, filtro):
    if filial is None:
        raise ValueError('Informe a filial física do lote de comissões')
    filiais(empresa, filial)
    ultimo_dia = fim is None and inicio == date.max
    if not ultimo_dia and (type(inicio) is not date or type(fim) is not date
                           or inicio >= fim or (fim - inicio).days > MAX_DIAS_LOTE):
        raise ValueError(f'Informe um lote de até {MAX_DIAS_LOTE} dias para as comissões')
    ate = '' if ultimo_dia else f' AND {campo_data}<%s'
    params = (filial, inicio) if ultimo_dia else (filial, inicio, fim)
    consulta = f'''SELECT TOP ({MAX_LINHAS + 1}) {','.join(campos)}
        FROM dbo.{tabela} WITH (INDEX({indice}), FORCESEEK)
        WHERE Empresa=%s AND {campo_data}>=%s{ate} AND {filtro}'''
    try:
        linhas = _ler(cursor, consulta + ' OPTION (MAXDOP 1, RECOMPILE)', params)
    except LoteComissoesGrande:
        if not ultimo_dia and (fim - inicio).days != 1:
            raise
        campo_codigo = 'CodPedido' if tabela == 'Pedidos' else 'CodControle'
        i_data, i_codigo = campos.index(campo_data), campos.index(campo_codigo)
        linhas, proxima, valores = [], '', params
        while True:
            cursor.execute(f'''{consulta}{proxima}
                ORDER BY {campo_data},{campo_codigo} OPTION (MAXDOP 1, RECOMPILE)''', valores)
            pagina = cursor.fetchall()
            if pagina and linhas and pagina[0] == linhas[-1]:
                raise ValueError('A paginação repetiu documento de comissões')
            linhas.extend(pagina)
            if len(pagina) <= MAX_LINHAS:
                break
            data, codigo = pagina[-1][i_data], pagina[-1][i_codigo]
            proxima = f' AND ({campo_data}>%s OR ({campo_data}=%s AND {campo_codigo}>%s))'
            valores = (*params, data, data, codigo)
    if any(linha[0] != filial for linha in linhas):
        raise ValueError('Origem retornou movimentos de outra filial')
    return linhas


def vendas(cursor, empresa, filial, inicio, fim):
    return _movimentos(cursor, empresa, filial, inicio, fim, 'Pedidos', CAMPOS_VENDAS, 'DataFaturamento',
                       INDICE_VENDAS.get(empresa), FILTRO_VENDAS)


def devolucoes(cursor, empresa, filial, inicio, fim):
    return _movimentos(cursor, empresa, filial, inicio, fim, 'NotasFiscais', CAMPOS_DEVOLUCOES, 'DataMovimento',
                       'NotasFiscais5', FILTRO_DEVOLUCOES)


def limites(cursor, empresa, filial):
    filiais(empresa, filial)
    encontrados = []
    for tabela, data, indice, indice_empresa, filtro in (
        ('Pedidos', 'DataFaturamento', INDICE_VENDAS[empresa], INDICE_VENDAS[empresa], FILTRO_VENDAS),
        ('NotasFiscais', 'DataMovimento', 'NotasFiscais5', 'NotasFiscais3', FILTRO_DEVOLUCOES),
    ):
        cursor.execute(f'''SELECT TOP (1) 1 FROM dbo.{tabela} WITH (INDEX({indice_empresa}), FORCESEEK)
            WHERE Empresa=%s AND {data} IS NOT NULL AND {filtro} OPTION (MAXDOP 1)''', (filial,))
        if cursor.fetchone() is None:
            continue
        for direcao in ('ASC', 'DESC'):
            cursor.execute(f'''SELECT TOP (1) {data} FROM dbo.{tabela} WITH (INDEX({indice}), FORCESEEK)
                WHERE Empresa=%s AND {data} IS NOT NULL AND {filtro}
                ORDER BY {data} {direcao} OPTION (MAXDOP 1, RECOMPILE)''', (filial,))
            linha = cursor.fetchone()
            if linha is None:
                raise ValueError('Limite de comissões divergiu dentro da captura')
            encontrados.append(linha[0].date())
    return (min(encontrados), max(encontrados)) if encontrados else (None, None)


def proximo_dia(cursor, empresa, filial, inicio):
    filiais(empresa, filial)
    dias = []
    for tabela, data, indice, filtro in (
        ('Pedidos', 'DataFaturamento', INDICE_VENDAS[empresa], FILTRO_VENDAS),
        ('NotasFiscais', 'DataMovimento', 'NotasFiscais5', FILTRO_DEVOLUCOES),
    ):
        cursor.execute(f'''SELECT TOP (1) {data} FROM dbo.{tabela} WITH (INDEX({indice}), FORCESEEK)
            WHERE Empresa=%s AND {data}>=%s AND {filtro} ORDER BY {data}
            OPTION (MAXDOP 1, RECOMPILE)''', (filial, inicio))
        linha = cursor.fetchone()
        if linha is not None:
            dias.append(linha[0].date())
    return min(dias) if dias else None


def metas(cursor, empresa):
    escopo = ','.join(map(str, filiais(empresa)))
    cabecalhos = _ler(cursor, f'''SELECT TOP ({MAX_LINHAS + 1}) Empresa,Codigo,Descricao,DataInicial,DataFinal,DiasUteis
        FROM dbo.MetaVendedor WHERE Empresa IN ({escopo}) OPTION (MAXDOP 1)''')
    itens = _ler(cursor, f'''SELECT TOP ({MAX_LINHAS + 1}) Empresa,CodMeta,CodVendedor,Sequencia,ValorMeta,Margem
        FROM dbo.MetaVendedorItem WHERE Empresa IN ({escopo}) OPTION (MAXDOP 1)''')
    return cabecalhos, itens


def operacoes(cursor):
    return dict(_ler(cursor, f'SELECT TOP ({MAX_LINHAS + 1}) Codigo,TipoMovimento FROM dbo.Operacoes OPTION (MAXDOP 1)'))


def vendedores(cursor):
    return dict(_ler(cursor, f'SELECT TOP ({MAX_LINHAS + 1}) Codigo,Nome FROM dbo.Vendedores OPTION (MAXDOP 1)'))


def alteracoes(cursor, empresa, anterior, atual):
    if type(anterior) is not int or type(atual) is not int or not 0 <= anterior <= atual:
        raise ValueError('Versão de comissão inválida')
    escopo = ','.join(map(str, filiais(empresa)))
    excluir, vendas_atuais, devolucoes_atuais = [], [], []
    for tipo, tabela, chaves, campos, filtro, saida in (
        (0, 'Pedidos', CAMPOS_VENDAS[:2], CAMPOS_VENDAS,
         'R.DataFaturamento IS NOT NULL AND R.TipoPedido IN (0,1) AND R.CodVendInterno>0', vendas_atuais),
        (1, 'NotasFiscais', CAMPOS_DEVOLUCOES[:3], CAMPOS_DEVOLUCOES,
         'R.DataMovimento IS NOT NULL AND R.TipoControle=1 AND R.FlagCancelada=0', devolucoes_atuais),
    ):
        selecao = ','.join([*(f'T.{c}' for c in chaves), *(f'R.{c}' for c in campos)])
        juncao = ' AND '.join(f'R.{c}=T.{c}' for c in chaves)
        tipo_notas = ' AND T.TipoControle=1' if tipo else ''
        cursor.execute(f'''DECLARE @anterior bigint=%s,@atual bigint=%s;
            SELECT TOP ({MAX_ALTERACOES + 1}) {selecao}
            FROM CHANGETABLE(CHANGES dbo.{tabela},@anterior) T
            LEFT JOIN dbo.{tabela} R ON {juncao} AND {filtro}
            WHERE T.Empresa IN ({escopo}){tipo_notas} AND T.SYS_CHANGE_VERSION<=@atual OPTION (MAXDOP 1)''',
            (anterior, atual))
        linhas = cursor.fetchall()
        if len(linhas) > MAX_ALTERACOES:
            raise ValueError('Volume de alterações de comissões exige nova captura')
        n = len(chaves)
        for linha in linhas:
            chave, dados = linha[:n], linha[n:]
            filial, *resto = map(int, chave)
            if dados[0] is None:
                excluir.append((tipo, filial, *((0,) if not tipo else ()), *resto))
            elif dados[:n] == chave:
                saida.append(tuple(dados))
            else:
                raise ValueError('Alteração em documento divergente do rastreamento')
    return excluir, vendas_atuais, devolucoes_atuais


def mudou_cadastro(cursor, anterior, atual):
    if anterior == atual:
        return False
    filtros = ' OR '.join(f'''EXISTS (SELECT 1 FROM CHANGETABLE(CHANGES dbo.{tabela},@anterior) T
        WHERE T.SYS_CHANGE_VERSION<=@atual)''' for tabela in CADASTROS)
    cursor.execute(f'''DECLARE @anterior bigint=%s,@atual bigint=%s;
        SELECT CASE WHEN {filtros} THEN 1 ELSE 0 END OPTION (MAXDOP 1)''', (anterior, atual))
    return bool(cursor.fetchone()[0])
