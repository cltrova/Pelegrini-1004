import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const context = vi.hoisted(() => ({ filial: 'transmissao', usuario: 'usuario-1', gerente: true }));
vi.mock('@/hooks/useEmpresaAtiva', () => ({ useEmpresaAtiva: () => ({
  empresa: { cod_empresa_bi: '1004', modulo_operacional: true, vps_cliente_identificador: 'pelegrini' },
  codEmpresaAtiva: '1004', isLoading: false, isGerencial: context.gerente, usuarioId: context.usuario,
}) }));
vi.mock('@/contexts/FilialSelecionadaContext', () => ({ useFilialSelecionada: () => ({ filialAtiva: context.filial }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: { getSession: async () => ({
  data: { session: { user: { id: context.usuario }, access_token: 'test-token' } },
}) } } }));
vi.mock('@/utils/apiEndpointResolver', () => ({ buildApiProxyUrl: (_: unknown, path: string) => `https://api.test${path}` }));

import { useEstoqueData } from './useEstoqueData';
import { anteciparEstoquePreparado, stockDataIsCurrent } from './estoquePreparado';

const body = { cod_empresa_bi: 1004, cod_empresas: [1], summary: { totalProducts: 123 }, options: { brands: [], groups: [], branches: [] }, topValue: [] };
const resposta = (idadeMs: number, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'X-Data-As-Of': new Date(Date.now() - idadeMs).toISOString() },
});
function abrir() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return renderHook(() => useEstoqueData(6, 'overview', { brand: 'MWM', group: '', branch: '' }), {
    wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}
beforeEach(() => { context.filial = 'transmissao'; context.usuario = 'usuario-1'; context.gerente = true;
  vi.stubEnv('VITE_ESTOQUE_PREPARADO_CT', 'true'); vi.stubEnv('VITE_ESTOQUE_PREPARADO_CCH', 'false'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('usa a rota preparada com a sessão atual, o período e o filtro', async () => {
  const fetcher = vi.fn(async (_url: string) => resposta(2_000));
  vi.stubGlobal('fetch', fetcher);
  const { result } = abrir();
  await waitFor(() => expect(result.current.overviewData?.summary.totalProducts).toBe(123));
  expect(String(fetcher.mock.calls[0][0])).toContain('/api/operacional/preparado/estoque?');
  expect(String(fetcher.mock.calls[0][0])).toContain('cod_empresa_bi=1004');
  expect(String(fetcher.mock.calls[0][0])).toContain('periodo_meses=6');
  expect(String(fetcher.mock.calls[0][0])).toContain('marca=MWM');
  expect(result.current.overviewLastUpdated?.getTime()).toBeLessThan(Date.now());
});

it('não exibe uma resposta vencida e retira dados quando a permissão é negada', async () => {
  const fetcher = vi.fn().mockImplementation(async () => resposta(61_000));
  vi.stubGlobal('fetch', fetcher);
  const { result } = abrir();
  await waitFor(() => expect(result.current.overviewStatus).toBe('error'));
  expect(result.current.overviewData).toBeUndefined();
  fetcher.mockImplementation(async () => resposta(1_000));
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.overviewData?.summary.totalProducts).toBe(123));
  fetcher.mockImplementation(async () => resposta(1_000, 403));
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.overviewStatus).toBe('error'));
  expect(result.current.overviewData).toBeUndefined();
});

it('antecipa a leitura somente para a Transmissão e expira na fronteira de um minuto', async () => {
  const fetcher = vi.fn(async (_url: string) => resposta(1_000));
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 60_000 } } });
  anteciparEstoquePreparado(client, 'usuario-1', 'chevrolet');
  expect(fetcher).not.toHaveBeenCalled();
  anteciparEstoquePreparado(client, 'usuario-1', 'transmissao');
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(client.getQueryData(['estoque-visao-geral-filial', '1004', 0, '', '', '1', 'usuario-1'])).toBeTruthy());
  const agora = Date.now();
  expect(stockDataIsCurrent(new Date(agora - 59_999).toISOString(), agora)).toBe(true);
  expect(stockDataIsCurrent(new Date(agora - 60_000).toISOString(), agora)).toBe(false);
  expect(stockDataIsCurrent(new Date(agora + 1).toISOString(), agora)).toBe(false);
});

it('esconde uma leitura que venceu enquanto a página estava em segundo plano', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const inicio = Date.now();
  vi.stubGlobal('fetch', vi.fn(async () => resposta(1_000)));
  const { result } = abrir();
  await waitFor(() => expect(result.current.overviewData?.summary.totalProducts).toBe(123));
  act(() => {
    vi.setSystemTime(inicio + 61_000);
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(result.current.overviewData).toBeUndefined();
  expect(result.current.overviewStatus).toBe('error');
});

it('usa a réplica da Chevrolet sem depender do papel gerencial e recusa dados de outra casa', async () => {
  context.filial = 'chevrolet';
  context.gerente = false;
  vi.stubEnv('VITE_ESTOQUE_PREPARADO_CCH', 'true');
  const fetcher = vi.fn(async (_url: string) => resposta(1_000));
  vi.stubGlobal('fetch', fetcher);
  const { result } = abrir();
  await waitFor(() => expect(result.current.overviewStatus).toBe('error'));
  expect(String(fetcher.mock.calls[0][0])).toMatch(/^\/api\/operacional\/preparado\/estoque\?/);
  expect(String(fetcher.mock.calls[0][0])).toContain('cod_empresa_bi=10041');
  expect(result.current.overviewData).toBeUndefined();
  fetcher.mockImplementation(async () => new Response(JSON.stringify({ ...body, cod_empresa_bi: 10041, cod_empresas: [2] }), {
    headers: { 'X-Data-As-Of': new Date(Date.now() - 1_000).toISOString() },
  }));
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.overviewData?.cod_empresa_bi).toBe(10041));
  expect(fetcher.mock.calls.every(([url]) => String(url).startsWith('/api/operacional/preparado/estoque?'))).toBe(true);
});

it('usa o Giro preparado para o perfil operacional da Chevrolet e respeita a recusa do gateway', async () => {
  context.filial = 'chevrolet';
  context.gerente = false;
  vi.stubEnv('VITE_ESTOQUE_PREPARADO_CCH', 'true');
  const fetcher = vi.fn(async (_url: string) => new Response(JSON.stringify({
    cod_empresa_bi: 10041, cod_empresas: [2, 3], itens: [], total: 0,
    resumo: { counts: {} }, opcoes: { grupos: [], marcas: [] },
  }), { headers: { 'X-Data-As-Of': new Date(Date.now() - 1000).toISOString() } }));
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const { result } = renderHook(() => useEstoqueData(3, 'giro'), {
    wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(result.current.giroAtual?.cod_empresa_bi).toBe(10041));
  fetcher.mockImplementation(async () => new Response(null, { status: 403 }));
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.giroAtual).toBeUndefined());
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(Array(2).fill(
    '/api/operacional/preparado/estoque?cod_empresa_bi=10041&periodo_meses=3&painel=giro'));
});

it('envia o período do Giro da Transmissão à réplica e recusa o resultado da Chevrolet', async () => {
  vi.stubEnv('VITE_GIRO_PREPARADO_CT', 'true');
  const respostaGiro = (codigo: number, filiais: number[]) => new Response(JSON.stringify({
    cod_empresa_bi: codigo, cod_empresas: filiais, itens: [], total: 0,
    resumo: { counts: {} }, opcoes: { grupos: [], marcas: [] },
  }), { headers: { 'X-Data-As-Of': new Date().toISOString() } });
  const fetcher = vi.fn<(url: string) => Promise<Response>>()
    .mockResolvedValueOnce(respostaGiro(10041, [2, 3]))
    .mockResolvedValueOnce(respostaGiro(1004, [1]));
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const { result } = renderHook(() => useEstoqueData(6, 'giro'), {
    wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(result.current.sourceStatus.giro).toBe('error'));
  expect(result.current.giroAtual).toBeUndefined();
  await act(async () => { await result.current.refetch(); });
  await waitFor(() => expect(result.current.giroAtual?.cod_empresas).toEqual([1]));
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(Array(2).fill(
    '/api/operacional/preparado/estoque?cod_empresa_bi=1004&periodo_meses=6&painel=giro'));
});

it.each([
  { filial: 'transmissao', empresa: 1004, codigos: [1] },
  { filial: 'chevrolet', empresa: 10041, codigos: [2, 3] },
])('consulta a análise de todo o histórico de $filial na VPS', async ({ filial, empresa, codigos }) => {
  context.filial = filial;
  vi.stubEnv('VITE_GIRO_PREPARADO_CT', 'true');
  vi.stubEnv('VITE_ESTOQUE_PREPARADO_CCH', 'true');
  vi.stubEnv('VITE_GIRO_ANALISE_PREPARADA', String(empresa));
  const analise = { stockVersusSales: [], noSaleBuckets: [], idleCapitalRanking: [], abcValueDistribution: [],
    topGiro: [], topParados: [], vendasMensais: [{ mes: '2001-01', vendas: 12 }], comprasMensais: [], alertas: [] };
  const fetcher = vi.fn(async (url: string) => {
    const params = new URL(url, 'https://portal.test').searchParams;
    const recorte = JSON.parse(params.get('recorte') || '{}');
    return new Response(JSON.stringify({ cod_empresa_bi: empresa, cod_empresas: codigos, total: 0, itens: [],
      resumo: { counts: {} }, opcoes: { grupos: [], marcas: [] }, ...(recorte.analise ? { analise } : {}),
    }), { headers: { 'X-Data-As-Of': new Date().toISOString() } });
  });
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const { result } = renderHook(() => useEstoqueData(0, 'giro', undefined, undefined, undefined, false, { filial: codigos[0] }, true), {
    wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(result.current.analiseGiroAtual?.analise).toEqual(analise));
  expect(fetcher.mock.calls).toHaveLength(2);
  expect(fetcher.mock.calls.every(([url]) => url.startsWith('/api/operacional/preparado/estoque?')
    && url.includes('periodo_meses=0')
    && JSON.parse(new URL(url, 'https://portal.test').searchParams.get('recorte') || '{}').filial === codigos[0])).toBe(true);
});


it('desliga as fontes antigas do Assistente quando a réplica está ativa', async () => {
  context.filial = 'chevrolet';
  vi.stubEnv('VITE_ESTOQUE_ASSISTENTE_PREPARADO', '10041');
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const { result } = renderHook(() => useEstoqueData(3, 'assistente'), {
    wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(result.current.usaAssistentePreparado).toBe(true));
  expect(fetcher).not.toHaveBeenCalled();
});
