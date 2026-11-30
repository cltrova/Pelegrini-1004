WITH por_usuario AS (
  SELECT a.IdAlocacao alocacao, CONVERT(date,a.DataCriacao) dia,
         i.NumeroDocumento doc, i.IdUsuario usuario, COUNT(i.IdAlocacaoItem) itens,
         SUM(CASE WHEN i.FlagConcluido=1 THEN 1 ELSE 0 END) feitos,
         SUM(CASE WHEN i.FlagConcluido=1 AND i.IdUsuario IS NOT NULL AND i.NumeroDocumento IS NOT NULL
                  THEN ISNULL(i.QuantGuardada,0) ELSE 0 END) quantidade
  FROM AppLogistica.Alocacao a
  LEFT JOIN AppLogistica.AlocacaoItem i ON i.IdAlocacao=a.IdAlocacao
  WHERE a.ChaveEmpresa=%s AND a.DataCriacao IS NOT NULL /*ALOCACOES*/
  GROUP BY a.IdAlocacao,CONVERT(date,a.DataCriacao),i.NumeroDocumento,i.IdUsuario
)
SELECT g.alocacao,CONVERT(char(10),g.dia,23),g.doc,g.usuario,
       COALESCE(NULLIF(u.Nome,''),'Sem responsavel identificado'),g.quantidade,
       CASE WHEN g.doc IS NULL OR SUM(g.itens-g.feitos) OVER (PARTITION BY g.alocacao,g.doc)=0 THEN 1 ELSE 0 END
FROM por_usuario g LEFT JOIN AppLogistica.Usuario u ON u.IdUsuario=g.usuario
OPTION(MAXDOP 1)
