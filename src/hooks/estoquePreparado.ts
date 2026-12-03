import { origemVigente as stockDataIsCurrent } from './useOrigemVigente';
import type { QueryClient } from '@tanstack/react-query';
import type { StockOverviewResponse } from '@/components/operacional/estoque/estoqueOverviewData';
import { supabase } from '@/integrations/supabase/client';

export type PreparedStockOverview = StockOverviewResponse & { origem_dados: string };
export class PreparedStockError extends Error {
  constructor(readonly status: number) {
    super('Não foi possível obter dados atuais do estoque.');
  }
}

export { origemVigente as stockDataIsCurrent } from './useOrigemVigente';

export async function fetchPreparedOverview(params: URLSearchParams, usuario: string, signal: AbortSignal): Promise<PreparedStockOverview> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session || session.user.id !== usuario) throw new PreparedStockError(401);
  const response = await fetch(`/api/operacional/preparado/estoque?${params}`, {
    cache: 'no-store', signal,
    headers: { Accept: 'application/json', Authorization: `Bearer ${session.access_token}` },
  });
  if (response.status === 401) {
    const { data: { session: currentSession } } = await supabase.auth.getSession();
    if (currentSession?.access_token === session.access_token) {
      const { error } = await supabase.auth.getUser(session.access_token);
      if (error?.code === 'session_not_found' || error?.code === 'refresh_token_not_found') {
        await supabase.auth.signOut({ scope: 'local' });
      }
    }
  }
  if (!response.ok) throw new PreparedStockError(response.status);
  const origem = response.headers.get('X-Data-As-Of');
  const payload = await response.json() as StockOverviewResponse;
  const empresa = params.get('cod_empresa_bi');
  const filiais = (payload as (StockOverviewResponse & { cod_empresas?: number[] }) | null)?.cod_empresas;
  if (!payload || !origem || !stockDataIsCurrent(origem) || !['1004', '10041'].includes(empresa ?? '') ||
      String(payload.cod_empresa_bi) !== empresa || !Array.isArray(filiais) ||
      filiais.length !== 1 || String(filiais[0]) !== params.get('cod_empresa') ||
      !(empresa === '1004' ? [1] : [2, 3]).includes(filiais[0]) ||
      !payload.summary || !payload.options || !Array.isArray(payload.topValue)) throw new PreparedStockError(503);
  return { ...payload, origem_dados: origem };
}

export function anteciparEstoquePreparado(client: QueryClient, usuario: string, filial: string | null) {
  const empresa = filial === 'transmissao' && import.meta.env.VITE_ESTOQUE_PREPARADO_CT === 'true' ? '1004'
    : filial === 'chevrolet' && import.meta.env.VITE_ESTOQUE_PREPARADO_CCH === 'true' ? '10041' : null;
  if (!empresa) return;
  const fisica = empresa === '1004' ? '1' : '2';
  const params = new URLSearchParams({ cod_empresa_bi: empresa, cod_empresa: fisica, periodo_meses: '0' });
  void client.prefetchQuery({
    queryKey: ['estoque-visao-geral-filial', empresa, 0, '', '', fisica, usuario],
    queryFn: ({ signal }) => fetchPreparedOverview(params, usuario, signal),
    staleTime: 5_000,
    retry: false,
  });
}

export interface PreparedGiro {
  cod_empresa_bi: number;
  cod_empresas: number[];
  origem_dados: string;
  itens: import('@/types/estoque').GiroProductSummary[];
  total: number;
  offset?: number;
  resumo: Pick<import('@/components/operacional/estoque/giroIntelligence').GiroManagementSummary,
    'counts' | 'idleCapital' | 'knownCoverageCount' | 'averageKnownCoverageMonths'>;
  opcoes: { marcas: string[]; grupos: string[] };
  analise?: GiroPreparedAnalysis;
}

export interface GiroPreparedAnalysis extends Pick<import('@/components/operacional/estoque/giroIntelligence').GiroManagementSummary,
  'stockVersusSales' | 'noSaleBuckets' | 'idleCapitalRanking' | 'abcValueDistribution'> {
  topGiro: { fullName: string; giro: number }[];
  topParados: { fullName: string; dias: number }[];
  vendasMensais: { mes: string; vendas: number }[];
  comprasMensais: { mes: string; compras: number }[];
  alertas: import('@/utils/salesTrendAnalysis').ProductTrend[];
}

export interface GiroRecorte {
  marcas?: string[]; grupos?: string[]; empresas?: string[]; status?: string[]; busca?: string; filial?: number;
  ordem?: string; dir?: 'asc' | 'desc'; limite?: number; offset?: number; analise?: boolean;
}
export async function fetchPreparedGiro(usuario: string, signal: AbortSignal, recorte: GiroRecorte = {},
  empresa: '1004' | '10041' = '10041', meses = 3): Promise<PreparedGiro> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session || session.user.id !== usuario) throw new PreparedStockError(401);
  const params = new URLSearchParams({ cod_empresa_bi: empresa, periodo_meses: String(meses), painel: 'giro' });
  if (Object.keys(recorte).length) params.set('recorte', JSON.stringify(recorte));
  const res = await fetch('/api/operacional/preparado/estoque?' + params,
    { cache: 'no-store', signal, headers: { Authorization: `Bearer ${session.access_token}` } });
  if (!res.ok) throw new PreparedStockError(res.status);
  const origem = res.headers.get('X-Data-As-Of');
  const data = await res.json() as PreparedGiro;
  const limite = recorte.limite ?? 50;
  const offset = Math.min(recorte.offset ?? 0, Math.floor((Math.max(data?.total ?? 0, 1) - 1) / limite) * limite);
  const filiais = empresa === '1004' ? [1] : [2, 3];
  if (!origem || !stockDataIsCurrent(origem) || data?.cod_empresa_bi !== Number(empresa) ||
      !Array.isArray(data.cod_empresas) || data.cod_empresas.join(',') !== filiais.join(',') ||
      !Array.isArray(data.itens) || !Number.isSafeInteger(data.total) || data.total < 0 ||
      (data.offset ?? 0) !== offset || data.itens.length !== Math.min(data.total - offset, limite) || !data.resumo?.counts ||
      !Array.isArray(data.opcoes?.grupos) || !Array.isArray(data.opcoes?.marcas) ||
      data.itens.some(r => r.cod_empresa_bi !== Number(empresa) || !filiais.includes(r.cod_empresa)
        || (recorte.filial !== undefined && r.cod_empresa !== recorte.filial))) throw new PreparedStockError(503);
  if (recorte.analise && (!data.analise || ![
    data.analise.stockVersusSales, data.analise.noSaleBuckets, data.analise.idleCapitalRanking,
    data.analise.abcValueDistribution, data.analise.topGiro, data.analise.topParados,
    data.analise.vendasMensais, data.analise.comprasMensais, data.analise.alertas,
  ].every(Array.isArray))) throw new PreparedStockError(503);
  return { ...data, origem_dados: origem };
}

export type PreparedStockAssistant = {
  cod_empresa_bi: number;
  contexto: string;
  total: number;
  pagina: number;
  tamanho: number;
  itens: import('@/components/operacional/estoque/assistantInsights').StockActionInsight[];
  origem_dados: string;
};

export async function fetchPreparedStockAssistant(empresa: string, usuario: string, pagina: number, signal: AbortSignal): Promise<PreparedStockAssistant> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session || session.user.id !== usuario) throw new PreparedStockError(401);
  const params = new URLSearchParams({ cod_empresa_bi: empresa, painel: 'assistente', pagina: String(pagina) });
  const response = await fetch(`/api/operacional/preparado/estoque?${params}`, {
    cache: 'no-store', signal, headers: { Authorization: `Bearer ${session.access_token}` },
  });
  if (!response.ok) throw new PreparedStockError(response.status);
  const data = await response.json() as PreparedStockAssistant;
  const origem = response.headers.get('X-Data-As-Of');
  if (!origem || !stockDataIsCurrent(origem) || data?.cod_empresa_bi !== Number(empresa) ||
      typeof data.contexto !== 'string' || data.tamanho !== 50 || !Number.isSafeInteger(data.total) ||
      data.total < 0 || data.pagina !== Math.min(pagina, Math.max(1, Math.ceil(data.total / data.tamanho))) ||
      !Array.isArray(data.itens) || data.itens.length !== Math.min(data.total - (data.pagina - 1) * data.tamanho, data.tamanho)) {
    throw new PreparedStockError(503);
  }
  return { ...data, origem_dados: origem };
}
