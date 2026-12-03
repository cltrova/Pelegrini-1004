import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import type { Empresa } from '@/hooks/useEmpresaConfig';
import { supabase } from '@/integrations/supabase/client';
import { buildApiProxyUrl } from '@/utils/apiEndpointResolver';
import { EstoqueRecord, GiroRecord, type StockSourceState, type ViewMode } from '@/types/estoque';
import { filtrarEstoqueCasaChevrolet10041, isAgraleEstoque10041, isForcaPEstoque } from '@/utils/estoque10041';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { resolveCodEmpresaBiParam } from '@/utils/filialEndpoint';
import type { StockOverviewResponse } from '@/components/operacional/estoque/estoqueOverviewData';
import { useOrigemVigente } from './useOrigemVigente';
import { fetchPreparedOverview, fetchPreparedGiro, type GiroRecorte, PreparedStockError, stockDataIsCurrent } from '@/hooks/estoquePreparado';
import { buildStockPageParams, defaultStockPageQuery, normalizeStockPageRows, supportsStockColumnFilters, validateStockPage, type PelegriniStockPage, type StockApiCapabilities, type StockPageQuery } from '@/components/operacional/estoque/stockPagedApi';
export type { PelegriniStockPage } from '@/components/operacional/estoque/stockPagedApi';

type EstoqueApiRow = Record<string, unknown>;

const DEFAULT_STOCK_PAGE_QUERY = defaultStockPageQuery();

export function getEstoqueAnalysisPeriod(months: number, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth() - Math.max(1,months) + 1, 1);
  const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  return { data_ini: fmt(start), data_fim: fmt(now) };
}

const ESTOQUE_RECOVERY_START = '2000-01-01';

type StockQueryState = {
  data: unknown;
  dataUpdatedAt: number;
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
};

function resolveStockSourceState(
  query: StockQueryState,
  hasUsableFallback = false,
): StockSourceState {
  const hasUsableData = query.data !== undefined || hasUsableFallback;

  if (query.isLoading && !hasUsableData) return 'loading';
  if (query.isError && !hasUsableData) return 'error';
  if (query.isFetching && hasUsableData) return 'fetching';
  if (hasUsableData) return 'ready';
  return 'idle';
}

export function withEstoqueCompanyCode(endpointPath: string, codEmpresaBi?: string | null): string {
  const code = String(codEmpresaBi ?? '').trim();
  if (!endpointPath || !code) return endpointPath;

  const [path, query = ''] = endpointPath.split('?');
  const params = new URLSearchParams(query);
  params.set('cod_empresa_bi', code);
  return `${path}?${params.toString()}`;
}

function parseEstoqueRows(payload: unknown): EstoqueApiRow[] {
  if (!Array.isArray(payload)) {
    throw new Error('Formato inesperado na fonte de estoque');
  }
  return payload.filter((row): row is EstoqueApiRow => Boolean(row) && typeof row === 'object');
}

async function fetchFromStorage(storagePath: string): Promise<EstoqueApiRow[]> {
  console.log(`[Estoque] Buscando do storage: ${storagePath}`);
  const { data, error } = await supabase.storage
    .from('dados-json')
    .download(storagePath);
  if (error) {
    console.error('[Estoque] Erro ao baixar do storage:', error);
    throw error;
  }
  const text = await data.text();
  return parseEstoqueRows(JSON.parse(text));
}

async function fetchFromEndpoint(
  empresa: Empresa,
  endpointPath: string
): Promise<EstoqueApiRow[]> {
  const fullUrl = buildApiProxyUrl(empresa, endpointPath);

  console.log(`[Estoque] Buscando do endpoint: ${fullUrl}`);
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData?.session?.access_token;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 300000);

  try {
    const response = await fetch(fullUrl, {
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
      },
    });
    if (!response.ok) {
      throw new Error(response.status === 504
        ? 'A API de estoque excedeu o tempo de resposta (HTTP 504).'
        : `Falha na consulta de estoque (HTTP ${response.status}).`);
    }
    if (response.headers.get('x-proxy-upstream-error') === 'true') {
      throw new Error('O proxy nao conseguiu consultar a API de estoque.');
    }
    return parseEstoqueRows(await response.json());
  } catch (e) {
    if (controller.signal.aborted) {
      throw new Error('A API de estoque excedeu o tempo de resposta. Tente novamente.');
    }
    throw e;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchOverviewFromEndpoint(empresa: Empresa, path: string): Promise<StockOverviewResponse> {
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData?.session?.access_token;
  const response = await fetch(buildApiProxyUrl(empresa, path), {
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
    },
  });
  if (!response.ok || response.headers.get('x-proxy-upstream-error') === 'true') {
    throw new Error(`Falha na visão geral do estoque (HTTP ${response.status}).`);
  }
  const payload = await response.json() as StockOverviewResponse;
  if (!payload?.summary || !payload?.options || !Array.isArray(payload.topValue)) {
    throw new Error('Resposta inesperada da visão geral do estoque.');
  }
  return payload;
}

async function fetchPelegriniStockPage(
  empresa: Empresa,
  codEmpresaBi: string,
  viewMode: ViewMode,
  filters: StockPageQuery,
  signal?: AbortSignal,
  usuarioPreparado?: string,
): Promise<PelegriniStockPage> {
  const params = buildStockPageParams(codEmpresaBi, filters);
  if (usuarioPreparado) {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session || session.user.id !== usuarioPreparado) throw new PreparedStockError(401);
    params.set('painel', 'central');
    params.set('modo', viewMode);
    const response = await fetch(`/api/operacional/preparado/estoque?${params}`, {
      signal, cache: 'no-store', headers: { Accept: 'application/json', Authorization: `Bearer ${session.access_token}` },
    });
    if (!response.ok) throw new PreparedStockError(response.status);
    const page = validateStockPage(await response.json(), codEmpresaBi);
    if (response.headers.get('X-Data-As-Of') !== page.origem_dados || !page.origem_dados
        || !stockDataIsCurrent(page.origem_dados)) throw new PreparedStockError(503);
    return page;
  }

  const endpoint = viewMode === 'detalhado' ? 'detalhado' : 'consolidado';
  const path = `/operacional/estoque/${endpoint}?${params.toString()}`;
  const { data: sessionData } = await supabase.auth.getSession();
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = window.setTimeout(() => controller.abort(), 60000);
  try {
  const response = await fetch(buildApiProxyUrl(empresa, path), {
    signal: controller.signal,
    headers: {
      Authorization: `Bearer ${sessionData?.session?.access_token}`,
      apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
    },
  });
  if (!response.ok || response.headers.get('x-proxy-upstream-error') === 'true') {
    throw new Error(`Falha na página do estoque (HTTP ${response.status}).`);
  }
  const page = validateStockPage(await response.json(), codEmpresaBi);
  if (page.origem_dados !== undefined && !stockDataIsCurrent(page.origem_dados)) throw new PreparedStockError(503);
  return page;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('A consulta paginada do estoque excedeu 60 segundos.');
    throw error;
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

// Older Chevrolet profiles saved these three paths without the router prefix.
function operationalStockPath(empresa: Empresa, configured: string | null, type: 'giro' | 'consolidado' | 'detalhado', company?: string | null) {
  if (empresa.vps_cliente_identificador === 'pelegrini' && String(company) === '10041'
      && configured?.split('?')[0] === `/estoque/${type}`) {
    return `/operacional${configured}`;
  }
  return configured;
}

async function fetchEstoqueSource(
  empresa: Empresa,
  type: 'giro' | 'consolidado' | 'detalhado',
  codEmpresaBi?: string | null,
): Promise<EstoqueApiRow[]> {
  const jsonKey = `json_path_estoque_${type}` as keyof Empresa;
  const endpointKey = `endpoint_path_estoque_${type}` as keyof Empresa;

  const jsonPath = empresa[jsonKey] as string | null;
  const configured = empresa[endpointKey] as string | null;
  const endpointPath = operationalStockPath(empresa, configured, type, codEmpresaBi);

  // JSON tem prioridade — strip "storage:" prefix
  if (jsonPath?.startsWith('storage:')) {
    const storagePath = jsonPath.replace('storage:', '');
    return fetchFromStorage(storagePath);
  }
  if (jsonPath) {
    return fetchFromStorage(jsonPath);
  }

  if (endpointPath && (empresa.endpoint_url || empresa.usar_vps_intermediaria)) {
    let finalPath = endpointPath;
    if (type === 'giro' && !/[?&]data_ini=/.test(endpointPath)) {
      const hoje = new Date();
      const inicio = new Date(hoje.getFullYear(), hoje.getMonth() - 3, 1);
      const fmt = (d: Date) => d.toISOString().slice(0, 10);

      const sep = endpointPath.includes('?') ? '&' : '?';
      finalPath = `${endpointPath}${sep}data_ini=${fmt(inicio)}&data_fim=${fmt(hoje)}`;
    }
    return fetchFromEndpoint(empresa, withEstoqueCompanyCode(finalPath, codEmpresaBi));
  }


  throw new Error(`Fonte de estoque ${type} nao configurada para esta filial.`);
}

function withGiroPeriod(endpointPath: string, dataInicio: string, dataFim: string): string {
  const [path, query = ''] = endpointPath.split('?');
  const params = new URLSearchParams(query);
  params.set('data_ini', dataInicio);
  params.set('data_fim', dataFim);
  return `${path}?${params.toString()}`;
}

async function fetchEstoqueRecoverySource(
  empresa: Empresa,
  codEmpresaBi?: string | null,
): Promise<EstoqueApiRow[]> {
  const endpointPath = operationalStockPath(empresa, empresa.endpoint_path_estoque_giro, 'giro', codEmpresaBi);
  if (!endpointPath || (!empresa.endpoint_url && !empresa.usar_vps_intermediaria)) {
    throw new Error('Fonte historica de estoque nao configurada para esta filial.');
  }

  const hoje = new Date().toISOString().slice(0, 10);
  const recoveryPath = withGiroPeriod(endpointPath, ESTOQUE_RECOVERY_START, hoje);
  return fetchFromEndpoint(empresa, withEstoqueCompanyCode(recoveryPath, codEmpresaBi));
}

function normalizeBranchText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

function isGiroRowFromActiveBranch(row: GiroRecord, codEmpresaAtiva?: string | null): boolean {
  if (isForcaPEstoque(row as unknown as Record<string, unknown>)) return false;
  const activeCode = String(codEmpresaAtiva ?? '').trim();
  const rowCode = String(row.cod_empresa_bi ?? '').trim();
  const isChevrolet = normalizeBranchText(row.empresa).includes('CHEVROLET');

  if (activeCode === '10041') {
    return (!rowCode || rowCode === '10041')
      && !isAgraleEstoque10041(row as unknown as Record<string, unknown>);
  }

  if (activeCode === '1004') {
    return rowCode !== '10041' && !isChevrolet;
  }

  return true;
}

export function buildEstoqueFallbackFromGiro(
  giroRows: GiroRecord[],
  codEmpresaAtiva?: string | null,
): EstoqueRecord[] {
  const latestByProduct = new Map<string, GiroRecord>();

  giroRows
    .filter((row) => isGiroRowFromActiveBranch(row, codEmpresaAtiva))
    .forEach((row) => {
      const key = `${row.cod_empresa}:${row.cod_produto}`;
      const current = latestByProduct.get(key);
      if (!current || row.data_movimento > current.data_movimento) {
        latestByProduct.set(key, row);
      }
    });

  const activeCode = Number(codEmpresaAtiva) || 0;

  return [...latestByProduct.values()].map((row) => {
    const quantity = Number(row.quantidade_estoque) || 0;
    const stockValue = Number(row.valor_estoque) || 0;
    const estimatedCost = quantity !== 0 ? stockValue / quantity : 0;
    const movementDate = row.data_movimento || null;
    const hasSale = Number(row.saida_venda) > 0;
    const hasPurchase = Number(row.entrada_compra) > 0;
    const hasTransfer = Number(row.saida_transferencia) > 0 || Number(row.entrada_transferencia) > 0;

    return {
      cod_empresa_bi: Number(row.cod_empresa_bi) || activeCode,
      cod_empresa: row.cod_empresa,
      empresa: row.empresa,
      cod_produto: row.cod_produto,
      produto: row.produto,
      cod_fabricante: row.cod_fabricante,
      cod_fornecedor: '',
      cod_grupo_produto: row.cod_grupo,
      grupo: row.grupo,
      cod_marca_produto: row.cod_marca,
      marca: row.marca,
      cod_linha: row.cod_linha || '',
      linha: row.linha,
      nr_fabricante: row.cod_fabricante,
      nr_original: '',
      aplicacao_produto: '',
      classe_abc: '',
      quantidade_estoque: quantity,
      data_ultima_compra: hasPurchase ? movementDate : null,
      operacao_ultima_compra: hasPurchase ? 'COMPRA' : null,
      data_ultima_transferencia: hasTransfer ? movementDate : null,
      operacao_ultima_transferencia: hasTransfer ? 'TRANSFERENCIA' : null,
      data_ultima_venda: hasSale ? movementDate : null,
      cod_cliente_ultima_venda: '',
      cliente_ultima_venda: '',
      quantidade_compra_produto: Number(row.entrada_compra) || 0,
      valor_estoque: stockValue,
      custo: estimatedCost,
      custo_fornecedor: estimatedCost,
      custo_medio: estimatedCost,
      custo_ultima_compra: estimatedCost,
      tipo_relatorio: 'GIRO API - CONTINGENCIA',
    };
  });
}

export function buildOperationalEstoqueFallbackFromGiro(
  giroRows: GiroRecord[],
  codEmpresaAtiva?: string | null,
  recentSince?: string,
): EstoqueRecord[] {
  const branchRows = giroRows.filter((row) => isGiroRowFromActiveBranch(row, codEmpresaAtiva));
  const latestMovementByProduct = new Map<string, number>();

  branchRows.forEach((row) => {
    const key = `${row.cod_empresa}:${row.cod_produto}`;
    const timestamp = new Date(row.data_movimento).getTime();
    if (!Number.isFinite(timestamp)) return;
    latestMovementByProduct.set(key, Math.max(latestMovementByProduct.get(key) ?? 0, timestamp));
  });

  const cutoff = recentSince ? new Date(`${recentSince}T00:00:00`).getTime() : Number.POSITIVE_INFINITY;
  return buildEstoqueFallbackFromGiro(branchRows, codEmpresaAtiva).filter((row) => {
    if (Number(row.quantidade_estoque) !== 0) return true;
    const latestMovement = latestMovementByProduct.get(`${row.cod_empresa}:${row.cod_produto}`) ?? 0;
    return latestMovement >= cutoff;
  });
}

export function useEstoqueData(
  requestedMonths?: number,
  activeTab: 'overview' | 'central' | 'giro' | 'assistente' = 'central',
  overviewFilters = { brand: '', group: '', branch: '' },
  viewMode: ViewMode = 'consolidado',
  stockPageQuery: StockPageQuery = DEFAULT_STOCK_PAGE_QUERY,
  giroCompleto = false,
  recorteGiro: GiroRecorte = {},
  analiseGiroAberta = false,
) {
  const { empresa, codEmpresaAtiva, isLoading: isLoadingEmpresa, usuarioId } = useEmpresaAtiva();
  const { filialAtiva } = useFilialSelecionada();
  const estoqueCompanyCode = resolveCodEmpresaBiParam(empresa, filialAtiva) || codEmpresaAtiva;

  const isCT = String(estoqueCompanyCode) === '1004';
  const isPelegriniVps = empresa?.vps_cliente_identificador === 'pelegrini';
  const overviewPreparado = isPelegriniVps && (isCT ? import.meta.env.VITE_ESTOQUE_PREPARADO_CT === 'true'
    : String(estoqueCompanyCode) === '10041' && import.meta.env.VITE_ESTOQUE_PREPARADO_CCH === 'true');
  const periodMonths = requestedMonths ?? (activeTab === 'overview' && overviewPreparado ? 0 : 3);
  const overviewBranch = overviewPreparado
    ? (isCT ? '1' : overviewFilters.branch === '3' ? '3' : '2') : overviewFilters.branch;
  const usaGiroPreparado = overviewPreparado && activeTab === 'giro' &&
    (!isCT || import.meta.env.VITE_GIRO_PREPARADO_CT === 'true');
  const configuracaoAnaliseGiro = import.meta.env.VITE_GIRO_ANALISE_PREPARADA;
  const usaAnaliseGiroPreparada = usaGiroPreparado &&
    (configuracaoAnaliseGiro === 'true' || configuracaoAnaliseGiro === String(estoqueCompanyCode));
  const mesesGiroPreparado = isCT || usaAnaliseGiroPreparada ? periodMonths : 3;
  const configuracaoAssistente = import.meta.env.VITE_ESTOQUE_ASSISTENTE_PREPARADO;
  const usaAssistentePreparado = isPelegriniVps && activeTab === 'assistente' &&
    (configuracaoAssistente === 'true' || configuracaoAssistente === String(estoqueCompanyCode));
  const carregarBase = !usaAssistentePreparado && (!usaGiroPreparado || giroCompleto);
  const paginaGiro = useQuery({
    queryKey: ['estoque-giro-pagina', estoqueCompanyCode, usuarioId, mesesGiroPreparado, recorteGiro],
    queryFn: ({ signal }) => fetchPreparedGiro(usuarioId!, signal, recorteGiro, isCT ? '1004' : '10041', mesesGiroPreparado),
    enabled: usaGiroPreparado && !!usuarioId && !!empresa?.modulo_operacional,
    staleTime: 5_000, refetchInterval: 20_000, retry: false,
  });
  const filtrosAnalise: GiroRecorte = { marcas: recorteGiro.marcas, grupos: recorteGiro.grupos,
    empresas: recorteGiro.empresas, filial: recorteGiro.filial, status: recorteGiro.status, busca: recorteGiro.busca, analise: true, limite: 1 };
  const analiseGiro = useQuery({
    queryKey: ['estoque-giro-analise', estoqueCompanyCode, usuarioId, mesesGiroPreparado, filtrosAnalise],
    queryFn: ({ signal }) => fetchPreparedGiro(usuarioId!, signal, filtrosAnalise, isCT ? '1004' : '10041', mesesGiroPreparado),
    enabled: usaAnaliseGiroPreparada && analiseGiroAberta && !!usuarioId && !!empresa?.modulo_operacional,
    staleTime: 5_000, refetchInterval: 20_000, retry: false,
  });
  const analiseVigente = useOrigemVigente(analiseGiro.data?.origem_dados);
  const analiseNegada = analiseGiro.error instanceof PreparedStockError && [401, 403].includes(analiseGiro.error.status);
  const analiseGiroAtual = analiseVigente && !analiseNegada ? analiseGiro.data : undefined;
  const isPelegriniCentral = isPelegriniVps && activeTab === 'central';
  const configuracaoCentral = import.meta.env.VITE_ESTOQUE_CENTRAL_PREPARADA;
  const centralPreparada = isPelegriniCentral && (isCT || String(estoqueCompanyCode) === '10041')
    && (configuracaoCentral === 'true' || configuracaoCentral === String(estoqueCompanyCode));
  const origemCentral = centralPreparada ? 'replica' : 'r15';
  const paginaEstoqueKey = `estoque-pagina-${origemCentral}`;
  const stockPageQueryKey = [stockPageQuery.page, stockPageQuery.search, stockPageQuery.quickFilter,
    [...stockPageQuery.brands].sort(), [...stockPageQuery.groups].sort(), [...stockPageQuery.lines].sort(), stockPageQuery.sortMode, stockPageQuery.columnFilters];
  const stockVersionQuery = useQuery({
    queryKey: ['estoque-api-version', estoqueCompanyCode],
    queryFn: async ({ signal }) => {
      const { data: sessionData } = await supabase.auth.getSession();
      const response = await fetch(buildApiProxyUrl(empresa!, '/operacional/estoque/fontes/versao'), {
        signal,
        headers: {
          Authorization: `Bearer ${sessionData?.session?.access_token}`,
          apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        },
      });
      if (!response.ok || response.headers.get('x-proxy-upstream-error') === 'true') {
        throw new Error(`Falha ao identificar a versão da API de estoque (HTTP ${response.status}).`);
      }
      const capabilities = await response.json() as StockApiCapabilities;
      if (!supportsStockColumnFilters(capabilities)) throw new Error('A API de estoque não informa capacidades de paginação compatíveis.');
      return capabilities;
    },
    enabled: isPelegriniCentral && !centralPreparada,
    staleTime: 60 * 1000,
    retry: false,
  });
  const isServerPagedStock = isPelegriniCentral;
  const stockColumnFiltersSupported = centralPreparada || supportsStockColumnFilters(stockVersionQuery.data);
  const waitingForStockVersion = isPelegriniCentral && !centralPreparada && stockVersionQuery.isLoading;
  const podeConsultarCentral = centralPreparada ? !!usuarioId : !!stockVersionQuery.data;
  const [debouncedStockSearch, setDebouncedStockSearch] = useState(stockPageQuery.search);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedStockSearch(stockPageQuery.search), 300);
    return () => window.clearTimeout(timer);
  }, [stockPageQuery.search]);
  const stockSearchSettled = debouncedStockSearch === stockPageQuery.search;
  const pagedFilters = {
    ...stockPageQuery,
    search: debouncedStockSearch,
    ...(!stockColumnFiltersSupported ? { sortMode: 'product-asc' as const, columnFilters: {} } : {}),
  };
  const period = getEstoqueAnalysisPeriod(periodMonths);
  const currentCT = () => fetchFromEndpoint(empresa!, '/operacional/estoque/analise/produtos?cod_empresa_bi=1004');
  const overviewQuery = useQuery({
    queryKey: ['estoque-visao-geral-filial', estoqueCompanyCode, periodMonths, overviewFilters.brand, overviewFilters.group, overviewBranch,
      overviewPreparado ? usuarioId : 'original'],
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        cod_empresa_bi: String(estoqueCompanyCode),
        periodo_meses: String(periodMonths),
      });
      if (overviewFilters.brand) params.set('marca', overviewFilters.brand);
      if (overviewFilters.group) params.set('grupo', overviewFilters.group);
      if (overviewPreparado) params.set('cod_empresa', overviewBranch);
      else if (overviewBranch) params.set('filial', overviewBranch);
      return overviewPreparado ? fetchPreparedOverview(params, usuarioId!, signal)
        : fetchOverviewFromEndpoint(empresa!, `/operacional/estoque/visao-geral?${params}`);
    },
    enabled: !!empresa && !!empresa.modulo_operacional && activeTab === 'overview' && (!overviewPreparado || !!usuarioId),
    staleTime: overviewPreparado ? 5_000 : 30_000,
    refetchInterval: overviewPreparado ? 20_000 : false,
    retry: false,
  });
  const origemEstoque = overviewPreparado && overviewQuery.data && 'origem_dados' in overviewQuery.data
    ? String(overviewQuery.data.origem_dados) : undefined;
  const origemPagina = usaGiroPreparado ? paginaGiro.data?.origem_dados : origemEstoque;
  useOrigemVigente(origemPagina);
  const negado = overviewQuery.error instanceof PreparedStockError && [401, 403].includes(overviewQuery.error.status);
  const overviewAtual = !overviewPreparado || !!empresa?.modulo_operacional && !!usuarioId &&
    !!origemEstoque && stockDataIsCurrent(origemEstoque) && !negado;
  const overviewData = overviewAtual ? overviewQuery.data : undefined;
  const overviewError = overviewQuery.error || (!overviewAtual && overviewQuery.data ? new PreparedStockError(503) : null);
  const overviewStatus = resolveStockSourceState({ ...overviewQuery, data: overviewData,
    isLoading: overviewQuery.isLoading || !overviewAtual && overviewQuery.isFetching,
    isError: overviewQuery.isError || !overviewAtual && !overviewQuery.isFetching && !!overviewQuery.data });
  const consolidadoQuery = useQuery({
    queryKey: isServerPagedStock
      ? [paginaEstoqueKey, estoqueCompanyCode, 'consolidado', usuarioId, ...stockPageQueryKey]
      : [isCT ? 'estoque-produtos-ct-v2' : 'estoque-consolidado', estoqueCompanyCode],
    queryFn: async ({ signal }) => isServerPagedStock
      ? fetchPelegriniStockPage(empresa!, String(estoqueCompanyCode), 'consolidado', pagedFilters, signal, centralPreparada ? usuarioId! : undefined)
      : isCT ? currentCT() : fetchEstoqueSource(empresa!, 'consolidado', estoqueCompanyCode),
    placeholderData: (previous, previousQuery) => isServerPagedStock && previousQuery?.queryKey[0] === paginaEstoqueKey && previousQuery.queryKey[1] === estoqueCompanyCode && previousQuery.queryKey[2] === 'consolidado' && previousQuery.queryKey[3] === usuarioId ? previous : undefined,
    enabled: carregarBase && !!empresa && !!empresa.modulo_operacional && activeTab !== 'overview'
      && !waitingForStockVersion && (!isServerPagedStock || podeConsultarCentral && viewMode === 'consolidado')
      && stockSearchSettled,
    refetchInterval: q => centralPreparada || isServerPagedStock && (q.state.data as PelegriniStockPage | undefined)?.origem_dados ? 15_000 : false,
    staleTime: centralPreparada ? 5_000 : 5 * 60 * 1000,
    retry: false,
  });

  const detalhadoQuery = useQuery({
    queryKey: isServerPagedStock
      ? [paginaEstoqueKey, estoqueCompanyCode, 'detalhado', usuarioId, ...stockPageQueryKey]
      : [isCT ? 'estoque-produtos-ct-v2' : 'estoque-detalhado', estoqueCompanyCode],
    queryFn: async ({ signal }) => isServerPagedStock
      ? fetchPelegriniStockPage(empresa!, String(estoqueCompanyCode), 'detalhado', pagedFilters, signal, centralPreparada ? usuarioId! : undefined)
      : isCT ? currentCT() : fetchEstoqueSource(empresa!, 'detalhado', estoqueCompanyCode),
    placeholderData: (previous, previousQuery) => isServerPagedStock && previousQuery?.queryKey[0] === paginaEstoqueKey && previousQuery.queryKey[1] === estoqueCompanyCode && previousQuery.queryKey[2] === 'detalhado' && previousQuery.queryKey[3] === usuarioId ? previous : undefined,
    enabled: !!empresa && !!empresa.modulo_operacional && activeTab === 'central' && !waitingForStockVersion
      && (!isServerPagedStock || podeConsultarCentral && viewMode === 'detalhado') && stockSearchSettled,
    refetchInterval: q => centralPreparada || isServerPagedStock && (q.state.data as PelegriniStockPage | undefined)?.origem_dados ? 15_000 : false,
    staleTime: centralPreparada ? 5_000 : 5 * 60 * 1000,
    retry: false,
  });

  const giroQuery = useQuery({
    queryKey: isCT ? ['estoque-giro-v2', estoqueCompanyCode, period] : ['estoque-giro', estoqueCompanyCode],
    placeholderData: (previousData, previousQuery) => isCT
      && previousQuery?.queryKey[0] === 'estoque-giro-v2'
      && previousQuery.queryKey[1] === estoqueCompanyCode ? previousData : undefined,
    queryFn: async () => isCT ? fetchFromEndpoint(empresa!, `/operacional/estoque/analise/movimentos?cod_empresa_bi=1004&data_ini=${period.data_ini}&data_fim=${period.data_fim}`) : fetchEstoqueSource(empresa!, 'giro', estoqueCompanyCode),
    enabled: carregarBase && !!empresa && !!empresa.modulo_operacional && activeTab !== 'overview'
      && !(isServerPagedStock && activeTab === 'central'),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const recoveryQuery = useQuery({
    queryKey: ['estoque-recuperacao', estoqueCompanyCode],
    queryFn: async () => fetchEstoqueRecoverySource(empresa!, estoqueCompanyCode),
    enabled: !!empresa
      && !!empresa.modulo_operacional
      && !isCT && !(isPelegriniVps && String(estoqueCompanyCode) === '10041')
      && activeTab !== 'overview'
      && !isServerPagedStock
      && (consolidadoQuery.isError || detalhadoQuery.isError),
    staleTime: 30 * 60 * 1000,
    retry: false,
  });

  const consultaCentral = viewMode === 'detalhado' ? detalhadoQuery : consolidadoQuery;
  const paginaCentral = isServerPagedStock ? consultaCentral.data as PelegriniStockPage | undefined : undefined;
  const centralVigente = useOrigemVigente(paginaCentral?.origem_dados);
  const centralNegada = consultaCentral.error instanceof PreparedStockError && [401, 403].includes(consultaCentral.error.status);
  const activeStockPage = centralVigente && !centralNegada ? paginaCentral : undefined;
  const consolidadoRows = useMemo(() => isServerPagedStock
    ? viewMode === 'consolidado' && activeStockPage ? normalizeStockPageRows(activeStockPage, 'consolidado') : []
    : consolidadoQuery.data || [], [consolidadoQuery.data, isServerPagedStock, activeStockPage, viewMode]);
  const detalhadoRows = useMemo(() => isServerPagedStock
    ? viewMode === 'detalhado' && activeStockPage ? normalizeStockPageRows(activeStockPage, 'detalhado') : []
    : detalhadoQuery.data || [], [detalhadoQuery.data, isServerPagedStock, activeStockPage, viewMode]);
  const estoqueConsolidadoPrincipal = useMemo(() => filtrarEstoqueCasaChevrolet10041(
    consolidadoRows as unknown as Array<Record<string, unknown>>,
    estoqueCompanyCode,
  ) as unknown as EstoqueRecord[], [consolidadoRows, estoqueCompanyCode]);
  const estoqueDetalhadoPrincipal = useMemo(() => filtrarEstoqueCasaChevrolet10041(
    detalhadoRows as unknown as Array<Record<string, unknown>>,
    estoqueCompanyCode,
  ) as unknown as EstoqueRecord[], [detalhadoRows, estoqueCompanyCode]);
  const giroData = useMemo(() => (filtrarEstoqueCasaChevrolet10041(
    (giroQuery.data || []) as unknown as Array<Record<string, unknown>>,
    estoqueCompanyCode,
  ) as unknown as GiroRecord[]).filter(row => isGiroRowFromActiveBranch(row, estoqueCompanyCode)), [giroQuery.data, estoqueCompanyCode]);
  const estoqueFallback = useMemo(() => buildEstoqueFallbackFromGiro(giroData, estoqueCompanyCode), [giroData, estoqueCompanyCode]);
  const recoveryRows = useMemo(() => (filtrarEstoqueCasaChevrolet10041(
    (recoveryQuery.data || []) as unknown as Array<Record<string, unknown>>,
    estoqueCompanyCode,
  ) as unknown as GiroRecord[]).filter(row => isGiroRowFromActiveBranch(row, estoqueCompanyCode)), [recoveryQuery.data, estoqueCompanyCode]);
  const recentStart = useMemo(() => {
    const hoje = new Date();
    return new Date(hoje.getFullYear(), hoje.getMonth() - 3, 1).toISOString().slice(0, 10);
  }, []);
  const estoqueRecuperado = useMemo(() => buildOperationalEstoqueFallbackFromGiro(
    recoveryRows,
    estoqueCompanyCode,
    recentStart,
  ), [estoqueCompanyCode, recentStart, recoveryRows]);
  const recoveredSources = useMemo(() => ({
    consolidado: !isServerPagedStock && !isCT && consolidadoQuery.isError && !estoqueConsolidadoPrincipal.length && estoqueRecuperado.length > 0,
    detalhado: !isServerPagedStock && !isCT && detalhadoQuery.isError && !estoqueDetalhadoPrincipal.length && estoqueRecuperado.length > 0,
  }), [isServerPagedStock, isCT, consolidadoQuery.isError, detalhadoQuery.isError, estoqueConsolidadoPrincipal.length, estoqueDetalhadoPrincipal.length, estoqueRecuperado.length]);
  const partialSources = useMemo(() => ({
    consolidado: !isServerPagedStock && !isCT && consolidadoQuery.isError && !estoqueConsolidadoPrincipal.length && !recoveredSources.consolidado && estoqueFallback.length > 0,
    detalhado: !isServerPagedStock && !isCT && detalhadoQuery.isError && !estoqueDetalhadoPrincipal.length && !recoveredSources.detalhado && estoqueFallback.length > 0,
  }), [isServerPagedStock, isCT, consolidadoQuery.isError, detalhadoQuery.isError, estoqueConsolidadoPrincipal.length, estoqueDetalhadoPrincipal.length, estoqueFallback.length, recoveredSources]);
  const consolidadoData = useMemo(() => recoveredSources.consolidado
    ? estoqueRecuperado
    : partialSources.consolidado ? estoqueFallback : estoqueConsolidadoPrincipal, [estoqueConsolidadoPrincipal, estoqueFallback, estoqueRecuperado, partialSources, recoveredSources]);
  const detalhadoData = useMemo(() => recoveredSources.detalhado
    ? estoqueRecuperado
    : partialSources.detalhado ? estoqueFallback : estoqueDetalhadoPrincipal, [estoqueDetalhadoPrincipal, estoqueFallback, estoqueRecuperado, partialSources, recoveredSources]);

  const semPermissao = paginaGiro.error instanceof PreparedStockError && [401,403].includes(paginaGiro.error.status);
  const giroAtual = usaGiroPreparado && usuarioId && empresa?.modulo_operacional && !semPermissao &&
    paginaGiro.data && stockDataIsCurrent(paginaGiro.data.origem_dados) ? paginaGiro.data : undefined;
  const erroPagina = paginaGiro.error || (paginaGiro.data && !giroAtual ? new PreparedStockError(503) : null);
  const sourceStatus = {
    consolidado: isPelegriniCentral && (stockVersionQuery.isError || !centralVigente) ? 'error' as const : resolveStockSourceState(consolidadoQuery, partialSources.consolidado || recoveredSources.consolidado),
    detalhado: isPelegriniCentral && (stockVersionQuery.isError || !centralVigente) ? 'error' as const : resolveStockSourceState(detalhadoQuery, partialSources.detalhado || recoveredSources.detalhado),
    giro: usaGiroPreparado && !giroCompleto ? resolveStockSourceState({ ...paginaGiro, data: giroAtual,
      isError: !!erroPagina }) : resolveStockSourceState(giroQuery),
  };
  const sourceLastUpdated = useMemo(() => ({
    consolidado: recoveredSources.consolidado && recoveryQuery.dataUpdatedAt > 0
      ? new Date(recoveryQuery.dataUpdatedAt)
      : consolidadoQuery.dataUpdatedAt > 0 ? new Date(consolidadoQuery.dataUpdatedAt) : null,
    detalhado: recoveredSources.detalhado && recoveryQuery.dataUpdatedAt > 0
      ? new Date(recoveryQuery.dataUpdatedAt)
      : detalhadoQuery.dataUpdatedAt > 0 ? new Date(detalhadoQuery.dataUpdatedAt) : null,
    giro: giroQuery.dataUpdatedAt > 0 ? new Date(giroQuery.dataUpdatedAt) : null,
  }), [
    consolidadoQuery.dataUpdatedAt,
    detalhadoQuery.dataUpdatedAt,
    giroQuery.dataUpdatedAt,
    recoveredSources.consolidado,
    recoveredSources.detalhado,
    recoveryQuery.dataUpdatedAt,
  ]);
  const lastSuccessfulUpdate = useMemo(() => {
    const latestTimestamp = Math.max(
      consolidadoQuery.dataUpdatedAt,
      detalhadoQuery.dataUpdatedAt,
      giroQuery.dataUpdatedAt,
      recoveryQuery.dataUpdatedAt,
    );
    return latestTimestamp > 0 ? new Date(latestTimestamp) : null;
  }, [consolidadoQuery.dataUpdatedAt, detalhadoQuery.dataUpdatedAt, giroQuery.dataUpdatedAt, recoveryQuery.dataUpdatedAt]);

  const isLoading = isLoadingEmpresa || waitingForStockVersion || (activeTab === 'overview'
    ? overviewStatus === 'loading'
    : consolidadoQuery.isLoading && consolidadoQuery.data === undefined);
  const isInitialLoading = isLoadingEmpresa || waitingForStockVersion
    || (activeTab === 'overview' ? overviewStatus === 'loading' : consolidadoQuery.isLoading || detalhadoQuery.isLoading || giroQuery.isLoading || recoveryQuery.isLoading);
  const isError = activeTab === 'overview' ? overviewStatus === 'error' : consolidadoQuery.isError || detalhadoQuery.isError || giroQuery.isError;

  return {
    periodMonths,
    activeCompanyCode: String(estoqueCompanyCode ?? ''),
    usaGiroPreparado, giroAtual, usaAssistentePreparado,
    usaAnaliseGiroPreparada, analiseGiroAtual,
    erroAnaliseGiro: analiseGiro.error || (analiseGiro.data && !analiseVigente ? new PreparedStockError(503) : null),
    refetchAnaliseGiro: analiseGiro.refetch,
    giroCompletoCarregado: giroQuery.isSuccess && consolidadoQuery.isSuccess,
    giroCompletoErro: giroQuery.error || consolidadoQuery.error,
    overviewData,
    overviewError,
    overviewStatus,
    overviewLastUpdated: overviewData && origemEstoque ? new Date(origemEstoque)
      : overviewData && overviewQuery.dataUpdatedAt > 0 ? new Date(overviewQuery.dataUpdatedAt) : null,
    consolidadoData,
    detalhadoData,
    isServerPagedStock,
    stockColumnFiltersSupported,
    stockPage: activeStockPage,
    stockPageLoading: isServerPagedStock && (!stockSearchSettled || (viewMode === 'detalhado' ? detalhadoQuery.isFetching : consolidadoQuery.isFetching)),
    giroData,
    isLoading,
    isInitialLoading,
    isError,
    sourceErrors: {
      consolidado: (isPelegriniCentral ? stockVersionQuery.error || (!centralVigente && new PreparedStockError(503)) : null) || consolidadoQuery.error,
      detalhado: (isPelegriniCentral ? stockVersionQuery.error || (!centralVigente && new PreparedStockError(503)) : null) || detalhadoQuery.error,
      giro: usaGiroPreparado && !giroCompleto ? erroPagina : giroQuery.error,
    },
    sourceStatus,
    sourceLastUpdated,
    lastSuccessfulUpdate,
    partialSources,
    recoveredSources,
    recoveryStatus: resolveStockSourceState(recoveryQuery),
    isFetching: activeTab === 'overview' ? overviewQuery.isFetching : isServerPagedStock
      ? (viewMode === 'detalhado' ? detalhadoQuery.isFetching : consolidadoQuery.isFetching)
      : consolidadoQuery.isFetching || detalhadoQuery.isFetching || giroQuery.isFetching || recoveryQuery.isFetching,
    refetch: () => usaGiroPreparado && !giroCompleto ? paginaGiro.refetch() : activeTab === 'overview' ? overviewQuery.refetch() : isServerPagedStock
      ? stockVersionQuery.isError ? stockVersionQuery.refetch() : (viewMode === 'detalhado' ? detalhadoQuery.refetch() : consolidadoQuery.refetch())
      : Promise.all([
        consolidadoQuery.refetch(),
        detalhadoQuery.refetch(),
        giroQuery.refetch(),
        ...(isCT ? [] : [recoveryQuery.refetch()]),
      ]),
    empresa,
    isMasterDemo: false,
  };
}

