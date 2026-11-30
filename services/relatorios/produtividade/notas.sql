SELECT L.Empresa,L.NumSequencia,L.SequenciaAux,L.CodUsuario,L.DataMovimento INTO #logs
FROM dbo.LogUsuario L WHERE L.Empresa=%s AND L.Tabela='NotasFiscais' AND L.TipoLog=1 /*LOGS*/;
SELECT L.Empresa,L.NumSequencia,L.SequenciaAux,L.CodUsuario,L.DataMovimento,
 TRY_CONVERT(int,MAX(CASE WHEN K.Campo='TipoControle' THEN K.Valor END)) tipo,
 TRY_CONVERT(int,MAX(CASE WHEN K.Campo='CodControle' THEN K.Valor END)) documento
INTO #chaves
FROM #logs L INNER LOOP JOIN dbo.LogUsuarioChaves K WITH(FORCESEEK)
 ON K.NumSequencia=L.NumSequencia AND K.SequenciaAux=L.SequenciaAux AND K.Tabela='NotasFiscais'
GROUP BY L.Empresa,L.NumSequencia,L.SequenciaAux,L.CodUsuario,L.DataMovimento OPTION(MAXDOP 1);
SELECT L.NumSequencia,L.SequenciaAux,CONVERT(varchar(23),L.DataMovimento,121),L.documento,L.CodUsuario,
 NULLIF(U.CodColaborador,0),COALESCE(NULLIF(C.Nome,''),NULLIF(U.Nome,''),'Sem responsavel identificado')
FROM #chaves L
JOIN dbo.NotasFiscais N ON N.Empresa=L.Empresa AND N.TipoControle=L.tipo AND N.CodControle=L.documento
JOIN dbo.Operacoes O ON O.Codigo=N.CodOperacao
LEFT JOIN dbo.Usuarios U ON U.Codigo=L.CodUsuario
LEFT JOIN dbo.Colaborador C ON C.Codigo=NULLIF(U.CodColaborador,0)
WHERE L.tipo=1 AND O.TipoMovimento=0 AND ISNULL(N.FlagCancelada,0)=0
 AND EXISTS (SELECT 1 FROM dbo.MovEstoque M JOIN dbo.Produtos P ON P.Codigo=M.CodProduto
    LEFT JOIN dbo.Grupos G ON G.Codigo=P.CodGrupo
    WHERE M.Empresa=N.Empresa AND M.TipoControle=N.TipoControle AND M.CodControle=N.CodControle
      AND M.EmpresaEstoque IN (2,3) AND (ISNULL(M.QuantAtendida,0)>0 OR ISNULL(M.QuantPedida,0)>0)
      AND ISNULL(G.Nome,'') COLLATE Latin1_General_CI_AI NOT LIKE '%FORCA P%'
      AND ISNULL(G.Nome,'') COLLATE Latin1_General_CI_AI NOT LIKE '% FP')
OPTION(MAXDOP 1);
