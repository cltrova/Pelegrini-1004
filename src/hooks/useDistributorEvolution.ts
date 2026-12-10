import { useQuery } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';
import { buildApiProxyUrl } from '@/utils/apiEndpointResolver';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { normalizeDistributorRows, type DistributorBrand } from '@/components/operacional/estoque/distributorEvolutionData';
import { fechamentoDoMesAnterior, estoqueNoFechamento } from '@/utils/fechamentoEstoqueDistribuidores';

export interface DistributorEvolutionFilters {
  dataInicio: string;
  dataFim: string;
  fechamentoAnterior?: string;
  marcas: DistributorBrand[];
  considerarPedidosAbertos: boolean;
  considerarTransferenciaCompra: boolean;
  imputarTransferenciaVenda: boolean;
  operacaoFiscalInicial: number;
  operacaoFiscalFinal: number;
}

export function buildDistributorEvolutionPath(filters: DistributorEvolutionFilters): string {
  const params = new URLSearchParams({
    cod_empresa_bi: '1004',
    data_ini: filters.dataInicio,
    data_fim: filters.dataFim,
    marcas: filters.marcas.join(','),
    custo: 'fornecedor',
    operacao_fiscal_ini: String(filters.operacaoFiscalInicial),
    operacao_fiscal_fim: String(filters.operacaoFiscalFinal),
    considerar_pedidos_abertos: String(filters.considerarPedidosAbertos),
    considerar_transferencia_compra: String(filters.considerarTransferenciaCompra),
    imputar_transferencia_venda: String(filters.imputarTransferenciaVenda),
  });
  return `/operacional/estoque/evolucao-distribuidores?${params.toString()}`;
}

export const distribuidoresPreparados = import.meta.env.VITE_DISTRIBUIDORES_PREPARADOS === 'true';

export function buildPreparedDistributorEvolutionPath(filters: DistributorEvolutionFilters): string {
  const fim = filters.fechamentoAnterior ?? filters.dataFim;
  const params = new URLSearchParams({
    cod_empresa_bi: '1004',
    inicio: filters.dataInicio > fim && filters.fechamentoAnterior ? fim : filters.dataInicio,
    fim,
    marcas: filters.marcas.join(','),
    operacao_de: String(filters.operacaoFiscalInicial),
    operacao_ate: String(filters.operacaoFiscalFinal),
    pedidos_abertos: String(filters.considerarPedidosAbertos),
    transferencias: String(filters.considerarTransferenciaCompra),
    imputar_transferencia_venda: String(filters.imputarTransferenciaVenda),
    formato: 'compacto',
  });
  if (filters.fechamentoAnterior) params.set('incluir_parcial', 'true');
  return `/api/operacional/preparado/distribuidores?${params}`;
}

async function fetchDistributorEvolution(url: string, signal: AbortSignal) {
  const { data } = await supabase.auth.getSession();
  const response = await fetch(url, {
    signal,
    headers: {
      Authorization: `Bearer ${data.session?.access_token ?? ''}`,
      apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
    },
  });
  if (!response.ok) {
    throw new Error(distribuidoresPreparados && response.status === 503
      ? 'Os dados de distribuidores estão sendo atualizados. Tente novamente em instantes.'
      : response.status === 404
      ? 'O endpoint de evolução de distribuidores ainda não está disponível na API.'
      : `Não foi possível consultar a evolução dos distribuidores (HTTP ${response.status}).`);
  }
  if (response.headers.get('x-proxy-upstream-error') === 'true') {
    throw new Error('A API não conseguiu gerar o relatório de distribuidores.');
  }
  const payload = await response.json();
  const fimConsultado = typeof payload?.fim_consultado === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.fim_consultado)
    ? payload.fim_consultado as string : undefined;
  return { rows: normalizeDistributorRows(payload), fimConsultado };
}

export function useDistributorEvolution(filters: DistributorEvolutionFilters, enabled: boolean) {
  const { empresa, usuarioId } = useEmpresaAtiva();
  const path = distribuidoresPreparados ? buildPreparedDistributorEvolutionPath(filters) : buildDistributorEvolutionPath(filters);
  const query = useQuery({
    queryKey: ['estoque-evolucao-distribuidores', usuarioId, path, filters.dataInicio],
    queryFn: ({ signal }) => fetchDistributorEvolution(distribuidoresPreparados ? path : buildApiProxyUrl(empresa!, path), signal),
    enabled: enabled && Boolean(empresa),
    staleTime: distribuidoresPreparados ? 0 : 15 * 60 * 1000,
    retry: false,
  });
  const fimConsultado = query.data?.fimConsultado;
  const registros = query.data?.rows;
  const mesInicial = filters.dataInicio.slice(0, 7);
  const data = filters.fechamentoAnterior ? registros?.filter((row) => row.mes >= mesInicial) : registros;
  const dataBase = fechamentoDoMesAnterior(data?.at(-1)?.mes);
  const estoqueNaResposta = estoqueNoFechamento(registros, dataBase);
  const filtrosBase = dataBase && { ...filters, dataInicio: dataBase, dataFim: dataBase, fechamentoAnterior: undefined };
  const caminhoBase = filtrosBase && (distribuidoresPreparados
    ? buildPreparedDistributorEvolutionPath(filtrosBase)
    : buildDistributorEvolutionPath(filtrosBase));
  const consultaBase = useQuery({
    queryKey: ['estoque-evolucao-distribuidores-base', usuarioId, caminhoBase],
    queryFn: ({ signal }) => fetchDistributorEvolution(
      distribuidoresPreparados ? caminhoBase! : buildApiProxyUrl(empresa!, caminhoBase!), signal,
    ),
    enabled: enabled && Boolean(empresa && caminhoBase) && estoqueNaResposta === undefined,
    staleTime: 15 * 60 * 1000,
    retry: false,
  });
  const estoqueBase = estoqueNaResposta === undefined
    ? estoqueNoFechamento(consultaBase.data?.rows, dataBase)
    : estoqueNaResposta;
  return {
    ...query,
    data,
    fimConsultado: fimConsultado && fimConsultado >= filters.dataInicio ? fimConsultado : undefined,
    referenciaEstoque: dataBase && estoqueBase != null ? { data: dataBase, valor: estoqueBase } : undefined,
  };
}
