-- Execute no banco interno de visitas selecionado pelo administrador.
-- A API valida o JSON para manter compatibilidade com SQL Server anterior a 2016.
IF OBJECT_ID(N'dbo.RelatoriosVisitas', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.RelatoriosVisitas (
        id bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_RelatoriosVisitas PRIMARY KEY,
        cod_empresa_bi varchar(5) NOT NULL,
        filial_id varchar(20) NOT NULL,
        visitador_id varchar(36) NOT NULL,
        visitador_nome nvarchar(200) NOT NULL,
        nome_cliente nvarchar(200) NOT NULL,
        data_visita date NOT NULL,
        cnpj nvarchar(24) NOT NULL,
        cidade nvarchar(200) NOT NULL,
        segmento nvarchar(200) NOT NULL,
        diesel nvarchar(200) NOT NULL,
        responsaveis_compras nvarchar(200) NOT NULL,
        funcao nvarchar(200) NOT NULL,
        avaliacoes nvarchar(max) NOT NULL,
        CONSTRAINT CK_RelatoriosVisitas_Filial CHECK (
            (cod_empresa_bi = '1004' AND filial_id IN ('transmissao', 'chevrolet'))
            OR (cod_empresa_bi = '10041' AND filial_id = 'chevrolet')
        )
    );
    CREATE INDEX IX_RelatoriosVisitas_Autor ON dbo.RelatoriosVisitas (visitador_id, data_visita DESC, id DESC);
    CREATE INDEX IX_RelatoriosVisitas_Filial ON dbo.RelatoriosVisitas (filial_id, data_visita DESC, id DESC);
END;

-- Colunas opcionais mantêm os relatórios anteriores disponíveis.
IF COL_LENGTH('dbo.RelatoriosVisitas', 'cep') IS NULL
    ALTER TABLE dbo.RelatoriosVisitas ADD cep nvarchar(9) NULL;
IF COL_LENGTH('dbo.RelatoriosVisitas', 'logradouro') IS NULL
    ALTER TABLE dbo.RelatoriosVisitas ADD logradouro nvarchar(200) NULL;
IF COL_LENGTH('dbo.RelatoriosVisitas', 'numero') IS NULL
    ALTER TABLE dbo.RelatoriosVisitas ADD numero nvarchar(200) NULL;
IF COL_LENGTH('dbo.RelatoriosVisitas', 'complemento') IS NULL
    ALTER TABLE dbo.RelatoriosVisitas ADD complemento nvarchar(200) NULL;
IF COL_LENGTH('dbo.RelatoriosVisitas', 'bairro') IS NULL
    ALTER TABLE dbo.RelatoriosVisitas ADD bairro nvarchar(200) NULL;
