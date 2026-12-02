"""Leitura dos dados financeiros brutos, em lotes, pela conexão privada ao RSYS."""
from estoque_rsys import ESCOPOS


CHAVE_TITULO = ('CodDuplicata', 'Empresa', 'TipoDuplicata')
CHAVE_MOVIMENTO = ('Empresa', 'TipoMovimento', 'NumSequencia', 'NumOcorrencia')
CAMPOS_TITULO = (
    *CHAVE_TITULO, 'CodEntidade', 'NumDocumento', 'DataEmissao', 'DataDocumento',
    'DataVencimento', 'DataPagamento', 'ValorDuplicata', 'ValorJuros', 'ValorDesconto',
    'ValorRecebido', 'ValorDespesa', 'CodBanco', 'CodConta', 'CodVendInterno',
    'CodVendExterno', 'CodDepartamento', 'TipoControle', 'CodControle', 'CodPedido',
    'FlagDevolucao', 'StatusTransacao', 'CodOperacaoDup', 'Complemento',
)
CAMPOS_MOVIMENTO = (
    *CHAVE_MOVIMENTO, 'EmpresaDuplicata', 'TipoDuplicata', 'CodDuplicata',
    'DataMovimento', 'DataEmissao', 'DataDocumento', 'DataVencimento', 'DataPagamento',
    'ValorFatura', 'ValorJuros', 'ValorDesconto', 'ValorDespesa', 'ValorRecebido',
    'CodBanco', 'CodEntidade', 'NumDocumento', 'CodVendInterno', 'CodConta',
    'CodDepartamento', 'TipoControle', 'CodControle', 'FlagTransformado',
    'StatusTransacao', 'CodOperacaoDup', 'Complemento', 'Observacao',
)
MAX_LINHAS_LOTE = 2_000
MAX_ALTERACOES = 10_000
CHAVES = {'Duplicatas': CHAVE_TITULO, 'MovDuplicata': CHAVE_MOVIMENTO}


def titulos(cursor, empresa, *, depois=None, tamanho=500):
    return _pagina(cursor, empresa, 'Duplicatas', CAMPOS_TITULO, CHAVE_TITULO,
                   'Empresa', depois, tamanho)


def movimentos(cursor, empresa, *, depois=None, tamanho=500):
    # O movimento pode ter sido registrado em outra filial. O vínculo é com o título.
    return _pagina(cursor, empresa, 'MovDuplicata', CAMPOS_MOVIMENTO, CHAVE_MOVIMENTO,
                   'EmpresaDuplicata', depois, tamanho)


def _pagina(cursor, empresa, tabela, campos, chave, campo_filial, depois, tamanho):
    escopo = ESCOPOS.get(empresa)
    if not escopo or type(tamanho) is not int or not 1 <= tamanho <= MAX_LINHAS_LOTE:
        raise ValueError('Escopo ou tamanho de lote de duplicatas inválido')

    filiais = ','.join('%s' for _ in escopo.filiais)
    params = list(escopo.filiais)
    filtro = ''
    if depois is not None:
        if not isinstance(depois, tuple) or len(depois) != len(chave):
            raise ValueError('Chave de duplicatas inválida')
        comparacoes = [f'{coluna}=%s' for coluna in chave]
        operadores = ['%s'] * len(chave)
        if chave == CHAVE_TITULO:
            operadores[0] = 'CONVERT(varchar(15),%s)'
            comparacoes[0] = f'{chave[0]}={operadores[0]}'
        partes = []
        for posicao, coluna in enumerate(chave):
            partes.append('(' + ' AND '.join([*comparacoes[:posicao], f'{coluna}>{operadores[posicao]}']) + ')')
            params.extend(depois[:posicao + 1])
        filtro = f" AND ({' OR '.join(partes)}) AND {chave[0]}>={operadores[0]}"
        params.append(depois[0])

    cursor.execute(f'''SELECT TOP ({tamanho}) {','.join(campos)}
        FROM dbo.{tabela} WHERE {campo_filial} IN ({filiais}){filtro}
        ORDER BY {','.join(chave)} OPTION (MAXDOP 1, RECOMPILE)''', tuple(params))
    linhas = cursor.fetchall()
    posicao_filial = campos.index(campo_filial)
    if any(linha[posicao_filial] not in escopo.filiais for linha in linhas):
        raise ValueError('Linha de duplicatas fora do escopo de captura')
    return linhas


def referencias_fluxo(cursor):
    cursor.execute('SELECT Codigo,DiasLiberacao FROM dbo.Bancos OPTION (MAXDOP 1)')
    liberacao = dict(cursor.fetchall())
    cursor.execute('SELECT Data FROM dbo.Feriados OPTION (MAXDOP 1)')
    feriados = frozenset(data for data, in cursor.fetchall())
    return liberacao, feriados


def alteracoes(cursor, empresa, anterior, atual):
    """Captura alterações, exclusões e movimentos que saíram do escopo."""
    escopo = ESCOPOS.get(empresa)
    if not escopo or type(anterior) is not int or type(atual) is not int or not 0 <= anterior <= atual:
        raise ValueError('Escopo ou versões de duplicatas inválidos')
    filiais = ','.join(str(filial) for filial in escopo.filiais)
    resultado = {}
    for tabela, campos, chave, campo_filial in (
        ('Duplicatas', CAMPOS_TITULO, CHAVE_TITULO, 'Empresa'),
        ('MovDuplicata', CAMPOS_MOVIMENTO, CHAVE_MOVIMENTO, 'EmpresaDuplicata'),
    ):
        chaves = ','.join(f'T.{campo}' for campo in chave)
        dados = ','.join(f'R.{campo}' for campo in campos[len(chave):])
        juncao = ' AND '.join(f'R.{campo}=T.{campo}' for campo in chave)
        filtro = f' AND T.Empresa IN ({filiais})' if tabela == 'Duplicatas' else ''
        cursor.execute(f'''DECLARE @anterior bigint=%s,@atual bigint=%s;
            SELECT TOP ({MAX_ALTERACOES + 1}) {chaves},R.Empresa,{dados}
            FROM CHANGETABLE(CHANGES dbo.{tabela},@anterior) T
            LEFT JOIN dbo.{tabela} R ON {juncao} AND R.{campo_filial} IN ({filiais})
            WHERE T.SYS_CHANGE_VERSION<=@atual{filtro} OPTION (MAXDOP 1)''', (anterior, atual))
        linhas = cursor.fetchall()
        if len(linhas) > MAX_ALTERACOES:
            raise ValueError('Volume de alterações de duplicatas exige nova captura')
        n = len(chave)
        excluir, atualizar = [], []
        for linha in linhas:
            if linha[n] is None:
                excluir.append(linha[:n])
            else:
                atualizar.append((*linha[:n], *linha[n + 1:]))
        resultado[tabela] = excluir, atualizar
    return resultado
