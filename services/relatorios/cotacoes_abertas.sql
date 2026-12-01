-- Projeção do primeiro resultado de pr_api_cotacoes_abertas para o portal.
-- Mantém as junções que podem afetar a cardinalidade e as restrições RSYS.
DECLARE @data_ini date = %s, @data_fim date = %s, @filial int = %s,
    @cod_usuario_rsys int = %s, @entidade_de varchar(7) = %s, @entidade_ate varchar(7) = %s;
DECLARE @operacao_de int = 0, @operacao_ate int = 99999,
    @vend_interno_de int = 0, @vend_interno_ate int = 999999,
    @vend_externo_de int = 0, @vend_externo_ate int = 999999,
    @vend_parceiro_de int = 0, @vend_parceiro_ate int = 999999,
    @vend_parceiro2_de int = 0, @vend_parceiro2_ate int = 999999,
    @departamento_de varchar(2) = '', @departamento_ate varchar(2) = '99',
    @usuario_de int = 0, @usuario_ate int = 99999,
    @regiao_de int = 0, @regiao_ate int = 999,
    @status_de int = 0, @status_ate int = 99999;
SELECT P.CodPedido,
P.DataMovimento,
P.CodEntidade,
E.RazaoSocial,
P.CodVendInterno,
P.CodVendExterno,
(SELECT Nome FROM dbo.Vendedores WHERE Codigo=P.CodVendInterno),
(SELECT Nome FROM dbo.Vendedores WHERE Codigo=P.CodVendExterno),
P.ValorTotalPedido,
(                      dbo.CalculaMargemLucro
(P.Empresa, 0, cast(P.ValorCustoForTotal + CASE WHEN @filial = 1 THEN P.ValorCustoSerTotal ELSE 0 END as Numeric(13,4))
+                                 cast(P.MargemValorCustoforAjuste as Numeric(13,4))
,                    (P.ValorProdutos - P.ValorDesconto + CASE WHEN @filial = 1 THEN P.ValorServicos - P.ValorDescontoServicos ELSE 0 END)
+ P.MargemValorVendaAjuste,                        P.ValorProdutosSemImpostos + CASE WHEN @filial = 1 THEN P.ValorServicos - P.ValorDescontoServicos ELSE 0 END
, P.ValorICM)) as "Margem", E.Telefone1, E.Telefone2, E.Email
from  Pedidos P
Left Join CondPagto CPPed on
    CPPed.Codigo= 'ZZZZZ'
left Join Operacoes O on
    O.Codigo= P.CodOperacao
left Join ParamControle PC on
    PC.Empresa= P.Empresa
Left Join ExercicioContabil Ec on
    Ec.Empresa= P.Empresa
    and PC.Periodo= Ec.Periodo
left Join Entidades E on
    E.Codigo= P.CodEntidade
left join CondPagto CPEnt on
    E.CodCondPagto= CPEnt.Codigo
left join Bancos BEnt on
    E.Banco= BEnt.Codigo
left Join Cidades Cid on
    Cid.Codigo= E.CodCidade
left Join NotasFiscais NF on
    NF.Empresa= P.Empresa
    and NF.TipoControle= P.TipoControle
    and NF.CodControle= P.CodControle
Left Join ContratosRelacionamento Cr on
    Cr.CampoChave1= 'Empresa'
    and Cr.CampoChave2= 'CodPedido'
    and Cr.ValorChave1= P.Empresa
    and Cr.ValorChave2= P.CodPedido
left Join EmbalagemPedido EmbPed on
    EmbPed.Empresa= P.Empresa
    and EmbPed.CodPedido= P.CodPedido
    and 1= 2
where (P.TipoPedido = 2)
    AND (@data_ini IS NULL OR P.DataMovimento >= @data_ini)
    AND (@data_fim IS NULL OR P.DataMovimento <= CONVERT(datetime, @data_fim))
    AND (
        P.StatusNota = 0 AND P.DataFaturamento IS NULL
        AND NOT EXISTS (SELECT 1 FROM dbo.Pedidos Gerado
            WHERE Gerado.Empresa = P.Empresa AND Gerado.CodPedidoOriginou = P.CodPedido
              AND Gerado.TipoPedido = 0))
    and not(P.StatusNota = -1 and P.ValorTotalPedido = 0)
    and not Exists(select RR.Valor from RestricoesRegistro RR
Left Join RestricoesRegistro r1 on r1.codgrupo = RR.CodGrupo
and r1.NumSequencia = RR.NumSequencia
and r1.Tabela = 'Departamentos'
and r1.Campo = 'Periodo'
and r1.Valor = PC.Periodo
Left Join RestricoesRegistro r0 on r0.codgrupo = RR.CodGrupo
and r0.NumSequencia = RR.NumSequencia
and r0.Tabela = 'Departamentos'
and r0.Campo = 'Empresa'
and r0.Valor =  cast(Ec.EmpresaPlano as varchar(5))
where RR.Tabela = 'Departamentos'
and RR.Campo = 'Codigo'
and RR.Valor = P.CodDepartamento
and RR.CodGrupo = (select U.CodGrupo from Usuarios U Where u.Codigo = @cod_usuario_rsys)
and not r1.CodGrupo is Null
and not r0.CodGrupo is Null)
    and P.StatusNota <> 2
    and exists (select u.CodVendedor
from usuarios u
left join Vendedores v on v.Codigo = u.CodVendedor
where u.Codigo = @cod_usuario_rsys
and
	    case
	       when u.tipobloqueiovendedor = 1 then
	            case when v.TipoVendedor = 0 then E.CodVendInterno
		             when v.TipoVendedor = 1 then E.CodVendExterno
				else 0 end
when u.tipobloqueiovendedor > 1 then
	            case when v.TipoVendedor = 0 then P.CodVendInterno
		             when v.TipoVendedor = 1 then P.CodVendExterno
				else 0 end
else 0 end
		in (V.Codigo,0))
    AND P.Empresa = @filial AND (@filial = 1 OR P.ValorFrete >= 0)
    AND (P.DataMovimento
is null  OR P.DataMovimento
<= cast( '9999/12/31' as DateTime))
    AND (P.DataFaturamento
is null  OR P.DataFaturamento
<= cast( '9999/12/31' as DateTime))
    AND (P.CodOperacao >= @operacao_de AND P.CodOperacao <= @operacao_ate)
    AND (P.CodVendInterno >= @vend_interno_de AND P.CodVendInterno <= @vend_interno_ate)
    AND (P.CodVendExterno >= @vend_externo_de AND P.CodVendExterno <= @vend_externo_ate)
    AND (P.CodVendParceiro >= @vend_parceiro_de AND P.CodVendParceiro <= @vend_parceiro_ate)
    AND (P.CodVendParceiro2 >= @vend_parceiro2_de AND P.CodVendParceiro2 <= @vend_parceiro2_ate)
    AND (P.CodEntidade >= @entidade_de AND P.CodEntidade <= @entidade_ate)
    AND (P.CodDepartamento >= @departamento_de AND P.CodDepartamento <= @departamento_ate)
    AND (P.CodUsuarioInc >= @usuario_de AND P.CodUsuarioInc <= @usuario_ate)
    AND (isNull(Cid.Regiao,0) >= @regiao_de AND isNull(Cid.Regiao,0) <= @regiao_ate)
    AND (P.CodStatusPed >= @status_de AND P.CodStatusPed <= @status_ate)

Order by
    E.RazaoSocial,
     P.Empresa,
     CASE WHEN @filial = 2 THEN P.ValorFrete END,
     CASE WHEN @filial = 2 THEN P.ValorDespesas END,
     P.CodPedido
OPTION (RECOMPILE);
