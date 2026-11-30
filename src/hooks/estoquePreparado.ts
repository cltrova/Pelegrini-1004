import type { QueryClient } from '@tanstack/react-query';
import type { StockOverviewResponse } from '@/components/operacional/estoque/estoqueOverviewData';
import { supabase } from '@/integrations/supabase/client';

export type PreparedStockOverview = StockOverviewResponse & { origem_dados: string };
export class PreparedStockError extends Error {
  constructor(readonly status: number) {
    super('Não foi possível obter dados atuais do estoque.');
  }
}

export function stockDataIsCurrent(origem: string, now = Date.now()) {
  const idade = now - Date.parse(origem);
  return Number.isFinite(idade) && idade >= 0 && idade < 60_000;
}

export async function fetchPreparedOverview(params: URLSearchParams, usuario: string, signal: AbortSignal): Promise<PreparedStockOverview> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session || session.user.id !== usuario) throw new PreparedStockError(401);
  const response = await fetch(`/api/operacional/preparado/estoque?${params}`, {
    cache: 'no-store', signal,
    headers: { Accept: 'application/json', Authorization: `Bearer ${session.access_token}` },
  });
  if (!response.ok) throw new PreparedStockError(response.status);
  const origem = response.headers.get('X-Data-As-Of');
  const payload = await response.json() as StockOverviewResponse;
  const empresa = params.get('cod_empresa_bi');
  const filiais = (payload as (StockOverviewResponse & { cod_empresas?: number[] }) | null)?.cod_empresas;
  if (!payload || !origem || !stockDataIsCurrent(origem) || !['1004', '10041'].includes(empresa ?? '') ||
      String(payload.cod_empresa_bi) !== empresa || !Array.isArray(filiais) ||
      filiais.some((filial) => !(empresa === '1004' ? [1] : [2, 3]).includes(Number(filial))) ||
      !payload.summary || !payload.options || !Array.isArray(payload.topValue)) throw new PreparedStockError(503);
  return { ...payload, origem_dados: origem };
}

export function anteciparEstoquePreparado(client: QueryClient, usuario: string, filial: string | null) {
  const empresa = filial === 'transmissao' && import.meta.env.VITE_ESTOQUE_PREPARADO_CT === 'true' ? '1004'
    : filial === 'chevrolet' && import.meta.env.VITE_ESTOQUE_PREPARADO_CCH === 'true' ? '10041' : null;
  if (!empresa) return;
  const params = new URLSearchParams({ cod_empresa_bi: empresa, periodo_meses: '3' });
  void client.prefetchQuery({
    queryKey: ['estoque-visao-geral-r9', empresa, 3, '', '', '', usuario],
    queryFn: ({ signal }) => fetchPreparedOverview(params, usuario, signal),
    staleTime: 5_000,
    retry: false,
  });
}
