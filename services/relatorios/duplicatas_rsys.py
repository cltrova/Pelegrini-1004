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
MAX_LINHAS_LOTE = {'Duplicatas': 5_000, 'MovDuplicata': 5_000}
LOTE_TITULOS_PADRAO = 2_000
MAX_ALTERACOES = 10_000
LOTE_NOTAS = 256
LOTES_NOTAS_POR_ENVIO = 5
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
    if not escopo or type(tamanho) is not int or not 1 <= tamanho <= MAX_LINHAS_LOTE[tabela]:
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


def documentos_vinculados(cursor, empresa, chaves):
    """Lê o vínculo natural da nota com pedido e operação, pela chave fiscal inteira."""
    escopo = ESCOPOS.get(empresa)
    if not escopo:
        raise ValueError('Empresa fora do escopo dos documentos de duplicatas')
    chaves = sorted(set(chaves))
    if any(filial not in escopo.filiais or not 1 <= tipo <= 2 or controle <= 0
           for filial, tipo, controle in chaves):
        raise ValueError('Documento fora do escopo dos títulos')
    resultado = {}
    limite_envio = LOTE_NOTAS * LOTES_NOTAS_POR_ENVIO
    for i in range(0, len(chaves), limite_envio):
        envio = chaves[i:i + limite_envio]
        lotes = [envio[j:j + LOTE_NOTAS] for j in range(0, len(envio), LOTE_NOTAS)]
        consultas = []
        for lote in lotes:
            valores = ','.join('(%s,%s,%s)' for _ in lote)
            consultas.append(f'''SELECT N.Empresa,N.TipoControle,N.CodControle,N.CodPedido,N.CodOperacao
                FROM (VALUES {valores}) AS D(Empresa,TipoControle,CodControle)
                JOIN dbo.NotasFiscais N ON N.Empresa=D.Empresa AND N.TipoControle=D.TipoControle
                    AND N.CodControle=D.CodControle OPTION (MAXDOP 1)''')
        # Mesmos lotes SQL, com menos esperas pela rede entre os resultados.
        cursor.execute(';\n'.join(consultas), tuple(valor for chave in envio for valor in chave))
        for posicao, lote in enumerate(lotes):
            if posicao and not cursor.nextset():
                raise ValueError('Resultado de notas fiscais incompleto')
            validas = set(lote)
            for filial, tipo, controle, pedido, operacao in cursor.fetchall():
                chave = int(filial), int(tipo), int(controle)
                if chave not in validas or chave in resultado:
                    raise ValueError('Nota repetida ou fora dos títulos consultados')
                resultado[chave] = (int(pedido) if pedido else None, int(operacao) if operacao is not None else None)
    return resultado


def documentos_alterados(cursor, empresa, anterior, atual):
    escopo = ESCOPOS.get(empresa)
    if not escopo or type(anterior) is not int or type(atual) is not int or not 0 <= anterior <= atual:
        raise ValueError('Escopo ou versões dos documentos inválidos')
    if anterior == atual:
        return set()
    filiais = ','.join(str(filial) for filial in escopo.filiais)
    cursor.execute(f'''SELECT TOP ({MAX_ALTERACOES + 1}) T.Empresa,T.TipoControle,T.CodControle
        FROM CHANGETABLE(CHANGES dbo.NotasFiscais,%s) T
        WHERE T.SYS_CHANGE_VERSION<=%s AND T.Empresa IN ({filiais})
            AND T.TipoControle IN (1,2) AND T.CodControle>0 OPTION (MAXDOP 1)''', (anterior, atual))
    linhas = cursor.fetchall()
    if len(linhas) > MAX_ALTERACOES:
        raise ValueError('Volume de mudanças nas notas exige nova captura de duplicatas')
    return {tuple(map(int, linha)) for linha in linhas}


def alteracoes(cursor, empresa, anterior, atual, *, somente_titulos=False):
    """Captura alterações, exclusões e movimentos que saíram do escopo."""
    escopo = ESCOPOS.get(empresa)
    if not escopo or type(anterior) is not int or type(atual) is not int or not 0 <= anterior <= atual:
        raise ValueError('Escopo ou versões de duplicatas inválidos')
    filiais = ','.join(str(filial) for filial in escopo.filiais)
    resultado = {}
    fontes = (
        ('Duplicatas', CAMPOS_TITULO, CHAVE_TITULO, 'Empresa'),
        ('MovDuplicata', CAMPOS_MOVIMENTO, CHAVE_MOVIMENTO, 'EmpresaDuplicata'),
    )
    for tabela, campos, chave, campo_filial in fontes[:1] if somente_titulos else fontes:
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
