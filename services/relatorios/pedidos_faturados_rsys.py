"""Campos brutos de vendas faturadas e devoluções para preparar a consulta na VPS."""
from datetime import date, timedelta

from estoque_rsys import ESCOPOS


MAX_LINHAS = 5000
COLUNAS = (
    'filial', 'empresa_nome', 'tipo_nota', 'documento', 'data', 'pedido', 'cliente_codigo',
    'cliente_nome', 'nome_fantasia', 'cidade', 'estado', 'vendedor_codigo', 'vendedor_nome',
    'numero_nf', 'valor_nota', 'comissao', 'valor_movimento', 'substituicao', 'desconto',
    'desconto_servico', 'custo_fornecedor', 'fator_custo', 'quantidade',
)


def ler_dia(cursor, empresa, filial, dia):
    if empresa not in ESCOPOS or type(filial) is not int or filial not in ESCOPOS[empresa].filiais:
        raise ValueError('Filial fora do escopo de pedidos faturados')
    if type(dia) is not date or not 1753 <= dia.year < 9999:
        raise ValueError('Data inválida de pedidos faturados')
    cursor.execute(f'''SELECT TOP ({MAX_LINHAS + 1}) N.Empresa,E.Nome,N.TipoControle,N.CodControle,N.DataMovimento,
        M.CodPedido,N.CodEntidade,T.RazaoSocial,T.NomeFantasia,C.Nome,C.CodEstado,
        ISNULL(P.CodVendInterno,N.CodVendInterno),V.Nome,N.NumDocumento,N.ValorTotalNota,N.ValorComissaoInterno,
        M.ValorTotal,M.ValorSubTrib,I.ValorDesconto,I.ValorDescontoServicos,M.ValorCustoFor,M.FatorRedCusto,M.QuantAtendida
        FROM dbo.NotasFiscais N
        LEFT JOIN dbo.MovEstoque M ON M.Empresa=N.Empresa AND M.TipoControle=N.TipoControle AND M.CodControle=N.CodControle
        LEFT JOIN dbo.MovEstoqueImposto I ON I.Empresa=M.Empresa AND I.NumLancamento=M.NumLancamento
        LEFT JOIN dbo.Pedidos P ON P.Empresa=M.Empresa AND P.CodPedido=M.CodPedido
        JOIN dbo.Operacoes O ON O.Codigo=N.CodOperacao
        LEFT JOIN dbo.Entidades T ON T.Codigo=N.CodEntidade
        LEFT JOIN dbo.Vendedores V ON V.Codigo=ISNULL(P.CodVendInterno,N.CodVendInterno)
        LEFT JOIN dbo.Cidades C ON C.Codigo=T.CodCidade
        LEFT JOIN dbo.Empresas E ON E.Codigo=N.Empresa
        WHERE N.Empresa=%s AND N.DataMovimento>=%s AND N.DataMovimento<%s AND N.FlagCancelada=0
          AND ((N.TipoControle=2 AND O.TipoMovimento=0) OR (N.TipoControle=1 AND O.TipoMovimento=1))
        OPTION(MAXDOP 1, RECOMPILE)''', (filial, dia, dia + timedelta(days=1)))
    dados = cursor.fetchall()
    if len(dados) > MAX_LINHAS:
        raise ValueError('Leitura de pedidos faturados excedeu o limite do lote')
    return dados


def ler_metas(cursor, ano, mes, vendedores):
    if (type(ano) is not int or not 1753 <= ano < 9999 or type(mes) is not int or not 1 <= mes <= 12
            or len(vendedores) > 1000 or any(type(v) is not int or not 0 <= v <= 999999 for v in vendedores)):
        raise ValueError('Recorte de metas de pedidos inválido')
    inicio = date(ano, mes, 1)
    fim = date(ano+(mes == 12), mes % 12+1, 1)
    curinga = ','.join(['%s'] * len(vendedores))
    filtro = f'I.CodVendedor IN ({curinga})' if vendedores else '1=0'
    cursor.execute(f'''SELECT TOP ({MAX_LINHAS + 1}) M.Empresa,M.Codigo,I.CodVendedor,I.ValorMeta
        FROM dbo.MetaVendedor M LEFT JOIN dbo.MetaVendedorItem I
          ON I.CodMeta=M.Codigo AND {filtro}
        WHERE M.DataInicial>=%s AND M.DataInicial<%s OPTION(MAXDOP 1)''', (*vendedores, inicio, fim))
    dados = cursor.fetchall()
    if len(dados) > MAX_LINHAS:
        raise ValueError('Leitura das metas excedeu o limite do lote')
    return dados
