-- Relatório 34 da Chevrolet, com listas de trabalho privadas da sessão SQL.
SET NOCOUNT ON;
SELECT * INTO #alocacoes FROM (
SELECT S.IdEmpresa filial, PS.IdPedidoCliente pedido, PS.IdPedidoSeparacao pedido_separacao,
           S.IdSeparacao alocacao, S.DataCadastro alocado_em, S.IdUsuario usuario_tarefa,
           S.FlagFinalizada finalizada
    FROM AppLogistica.Separacao S
    JOIN AppLogistica.PedidoSeparacao PS ON PS.IdSeparacao = S.IdSeparacao AND PS.IdEmpresaCliente = S.IdEmpresa
    JOIN dbo.Pedidos PED ON PED.Empresa = PS.IdEmpresaCliente AND PED.CodPedido = PS.IdPedidoCliente
    WHERE S.DataCadastro >= ? AND S.DataCadastro < ?
      AND S.IdEmpresa BETWEEN ? AND ?
      AND PED.TipoPedido = 0 AND ISNULL(PED.StatusNota, 0) <> 2
) A;
SELECT DISTINCT filial,pedido INTO #pedidos FROM #alocacoes;
-- A última alocação pode ter ocorrido fora do intervalo solicitado.
SELECT DISTINCT P.filial,P.pedido,S.IdSeparacao AS alocacao,S.DataCadastro AS alocado_em
INTO #historico
FROM #pedidos P JOIN AppLogistica.PedidoSeparacao PS ON PS.IdEmpresaCliente=P.filial AND PS.IdPedidoCliente=P.pedido
JOIN AppLogistica.Separacao S ON S.IdSeparacao=PS.IdSeparacao AND S.IdEmpresa=PS.IdEmpresaCliente;
SELECT * INTO #itens FROM (
SELECT A.*, I.IdPedidoSeparacaoItem evento, I.DataConferencia executado_em, I.QtdSeparada unidades
    FROM #alocacoes A
    JOIN AppLogistica.PedidoSeparacaoItem I ON I.IdSeparacao = A.alocacao AND I.IdPedidoSeparacao = A.pedido_separacao
    JOIN dbo.Produtos P ON P.Codigo = I.IdProduto
    LEFT JOIN dbo.Grupos G ON G.Codigo = P.CodGrupo
    WHERE A.finalizada = 1
      AND ISNULL(G.Nome, '') COLLATE Latin1_General_CI_AI NOT LIKE '%FORCA P%'
      AND ISNULL(G.Nome, '') COLLATE Latin1_General_CI_AI NOT LIKE '% FP'
) I;
;WITH Quantidades AS (
    SELECT P.filial, P.pedido, SUM(ISNULL(M.QuantAtendida, 0)) unidades
    FROM #pedidos P
    JOIN dbo.MovEstoque M ON M.Empresa = P.filial AND M.CodPedido = P.pedido
    JOIN dbo.Produtos PR ON PR.Codigo = M.CodProduto
    LEFT JOIN dbo.Grupos G ON G.Codigo = PR.CodGrupo
    WHERE M.EmpresaEstoque IN (2, 3)
      AND ISNULL(G.Nome, '') COLLATE Latin1_General_CI_AI NOT LIKE '%FORCA P%'
      AND ISNULL(G.Nome, '') COLLATE Latin1_General_CI_AI NOT LIKE '% FP'
    GROUP BY P.filial, P.pedido
), Conferencias AS (
    SELECT 'conferencia_status' atividade, P.filial, P.pedido, L.Sequencia evento,
           L.DataHoraInicio executado_em, L.CodUsuario usuario, P.unidades quantidade_pedido
    FROM Quantidades P
    JOIN dbo.StatusPedidoLog L ON L.Empresa = P.filial AND L.CodPedido = P.pedido
    WHERE L.CodStatus = 4
), Leituras AS (
    SELECT 'conferencia_leituras' atividade, P.filial, P.pedido, L.NumSequencia evento,
           L.DataMovimento executado_em, L.CodUsuario usuario, ISNULL(L.QuantConferida, 0) quantidade_pedido
    FROM #pedidos P
    JOIN dbo.ConferenciaLog L ON L.Empresa = P.filial AND L.CodPedido = P.pedido
    WHERE L.TipoLog = 0 AND L.TipoControle = 0
      AND EXISTS (
          SELECT 1 FROM dbo.MovEstoque M
          JOIN dbo.Produtos PR ON PR.Codigo = M.CodProduto
          LEFT JOIN dbo.Grupos G ON G.Codigo = PR.CodGrupo
          WHERE M.Empresa = L.Empresa AND M.NumLancamento = L.NumLancamento AND M.CodPedido = L.CodPedido
            AND M.EmpresaEstoque IN (2, 3)
            AND ISNULL(G.Nome, '') COLLATE Latin1_General_CI_AI NOT LIKE '%FORCA P%'
            AND ISNULL(G.Nome, '') COLLATE Latin1_General_CI_AI NOT LIKE '% FP'
      )
), EventosConferencia AS (
    SELECT * FROM Conferencias
    UNION ALL
    SELECT * FROM Leituras
), ConferenciasAlocadas AS (
    SELECT E.*, A.alocacao, A.alocado_em,
           ROW_NUMBER() OVER(PARTITION BY E.atividade,E.filial,E.pedido ORDER BY E.executado_em,E.evento) ordem
    FROM EventosConferencia E
    CROSS APPLY (
        SELECT TOP (1) H.alocacao, H.alocado_em
        FROM #historico H WHERE H.filial = E.filial AND H.pedido = E.pedido
          AND H.alocado_em <= E.executado_em
        ORDER BY H.alocado_em DESC, H.alocacao DESC
    ) A
    WHERE EXISTS (
        SELECT 1 FROM #alocacoes D WHERE D.filial = E.filial AND D.pedido = E.pedido AND D.alocacao = A.alocacao
    )
), Separacoes AS (
    SELECT I.filial, I.pedido, I.alocacao, I.alocado_em, I.evento, 'item' tipo_evento,
           I.executado_em, I.unidades,
           CASE WHEN R.usuarios = 1 THEN R.usuario WHEN R.usuarios = 0 THEN I.usuario_tarefa END usuario,
           R.usuarios
    FROM #itens I
    OUTER APPLY (
        SELECT COUNT(DISTINCT PA.IdUsuario) usuarios, MIN(PA.IdUsuario) usuario
        FROM AppLogistica.Produtivo PA
        WHERE PA.IdSeparacao = I.alocacao AND PA.Inicio <= I.executado_em
          AND (PA.Fim >= I.executado_em OR PA.Fim IS NULL)
    ) R
    WHERE I.unidades > 0

    UNION ALL

    -- Uma sessão concluída comprova a atividade mesmo quando nenhum item foi separado.
    SELECT A.filial, A.pedido, A.alocacao, A.alocado_em, PA.IdProdutivo, 'sessao',
           PA.Fim, 0, PA.IdUsuario, 1
    FROM #alocacoes A
    JOIN AppLogistica.Produtivo PA ON PA.IdSeparacao = A.alocacao AND PA.Fim IS NOT NULL
    WHERE EXISTS (SELECT 1 FROM #itens I WHERE I.pedido_separacao = A.pedido_separacao AND I.unidades = 0)
      AND NOT EXISTS (SELECT 1 FROM #itens I WHERE I.pedido_separacao = A.pedido_separacao AND I.unidades > 0)
)
SELECT 'separacao' atividade, A.filial cod_empresa, A.pedido documento,
       A.alocacao alocacao_id, A.alocado_em data_alocacao, CONVERT(date, A.alocado_em) data_atividade,
       A.evento evento_id, A.tipo_evento, A.executado_em data_execucao, U.IdUsuario cod_usuario,
       NULLIF(U.IdColaborador, 0) cod_colaborador,
       CASE WHEN A.usuarios > 1 THEN 'Separacao com multiplos responsaveis'
            ELSE COALESCE(NULLIF(C.Nome, ''), NULLIF(U.Nome, ''), 'Sem responsavel identificado') END nome_responsavel,
       A.unidades, NULL unidades_brutas_pedido
FROM Separacoes A
LEFT JOIN AppLogistica.Usuario U ON U.IdUsuario = A.usuario
LEFT JOIN dbo.Colaborador C ON C.Codigo = NULLIF(U.IdColaborador, 0)

UNION ALL

SELECT E.atividade, E.filial, E.pedido, E.alocacao, E.alocado_em, CONVERT(date, E.alocado_em),
       E.evento, 'log', E.executado_em, E.usuario, NULLIF(U.CodColaborador, 0),
       CASE WHEN E.atividade = 'conferencia_status'
            THEN COALESCE(NULLIF(U.Nome, ''), NULLIF(C.Nome, ''), 'Sem responsavel identificado')
            ELSE COALESCE(NULLIF(C.Nome, ''), NULLIF(U.Nome, ''), 'Sem responsavel identificado') END,
       CASE WHEN E.atividade = 'conferencia_leituras' OR E.ordem = 1 THEN E.quantidade_pedido ELSE 0 END,
       CASE WHEN E.atividade = 'conferencia_status' THEN E.quantidade_pedido END
FROM ConferenciasAlocadas E
LEFT JOIN dbo.Usuarios U ON U.Codigo = E.usuario
LEFT JOIN dbo.Colaborador C ON C.Codigo = NULLIF(U.CodColaborador, 0)
ORDER BY cod_empresa, documento, atividade, data_execucao, evento_id
