import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useComissaoVendedores } from './useComissaoVendedores';
import { useComercialProdutos } from './useComercialProdutos';

vi.mock('@/hooks/useEmpresaAtiva', () => ({
  useEmpresaAtiva: () => ({
    empresa: { cod_empresa_bi: '10041', vps_cliente_identificador: 'pelegrini', usar_vps_intermediaria: true },
    codEmpresaAtiva: '10041', usuarioId: 'gerente',
  }),
}));
vi.mock('@/contexts/FilialSelecionadaContext', () => ({ useFilialSelecionada: () => ({ filialAtiva: 'chevrolet' }) }));
vi.mock('@/utils/apiEndpointResolver', () => ({ buildApiProxyUrl: (_empresa: unknown, path: string) => path }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({
    data: { session: { access_token: 'sessao-gerente', user: { id: 'gerente' } } },
  }) } },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('o Dashboard usa a receita oficial preparada com os mesmos parâmetros da fonte anterior', async () => {
  vi.stubEnv('VITE_COMISSOES_PREPARADAS', '10041');
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://example.test');
    expect(url.pathname).toBe('/api/comercial/preparado/comissoes');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      cod_empresa_bi: '10041', inicio: '2002-02-02', fim: '2026-12-02',
      deduzir_devolucao: 'true', calcula_st: 'false', exibir_margem: 'true',
    });
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer sessao-gerente');
    return Response.json([{ CodEmpresa_bi: 10041, Vendedor: 47, NomeVendedor: 'Rafael',
      FaturadoAteHoje: '900.00', STVenda: '82.00', DevolucaoSemST: '12.00' }],
      { headers: { 'X-Data-As-Of': new Date().toISOString() } });
  });
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, unmount } = renderHook(() => useComercialProdutos({ periodo: { inicio: '2002-02-02', fim: '2026-12-02' } }, {
    ajustesReceita: { cfop_6933: [], detalhes: [] },
    vendedoresReceitaPreparados: [{ codigo: '47', pedidos: 8, devolucoes: 0 }],
  }), { wrapper });
  try {
    await waitFor(() => expect(result.current.receitaPorVendedor1004.get('47')).toMatchObject({
      receita: 900, pedidosPreparados: 8, devolucoes: 12,
    }));
    expect(result.current.receitaTotalizada).toBe(900);
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    unmount();
    client.clear();
  }
});

it('o Dashboard recusa comissões vencidas sem voltar às consultas antigas', async () => {
  vi.stubEnv('VITE_COMISSOES_PREPARADAS', '10041');
  const fetcher = vi.fn(async (_input: RequestInfo | URL) => Response.json([{ CodEmpresa_bi: 10041, Vendedor: 47, FaturadoAteHoje: '900.00' }],
    { headers: { 'X-Data-As-Of': new Date(Date.now() - 61_000).toISOString() } }));
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, unmount } = renderHook(() => useComercialProdutos({ periodo: { inicio: '2026-12-01', fim: '2026-12-02' } }, {
    ajustesReceita: { cfop_6933: [], detalhes: [] }, vendedoresReceitaPreparados: [],
  }), { wrapper });
  try {
    await waitFor(() => expect(result.current.error?.message).toBe('As comissões ainda não estão atualizadas.'));
    expect(result.current.receitaPorVendedor1004.size).toBe(0);
    expect(fetcher).toHaveBeenCalled();
    for (const [url] of fetcher.mock.calls) {
      expect(String(url)).toMatch(/^\/api\/comercial\/preparado\/comissoes\?/);
    }
  } finally {
    unmount();
    client.clear();
  }
});

it('busca a apuração e os pedidos juntos pela rota autenticada da VPS', async () => {
  vi.stubEnv('VITE_COMISSOES_PREPARADAS', 'true');
  vi.stubEnv('VITE_PEDIDOS_ABERTOS_PREPARADOS', 'true');
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://example.test');
    expect(url.pathname).toBe('/api/comercial/preparado/comissoes');
    expect(url.searchParams.get('cod_empresa_bi')).toBe('10041');
    expect(url.searchParams.get('operacao_de')).toBe('10');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer sessao-gerente');
    return Response.json([{ CodEmpresa_bi: 10041, Vendedor: 703, NomeVendedor: 'Teste',
      FaturadoAteHoje: '90.00', AFaturar: '50.00', PedidosEmAberto: '19.57',
      MargemVenda: '13.12', DevolucaoSemST: '12.00' }],
    { headers: { 'X-Data-As-Of': new Date().toISOString() } });
  });
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, unmount } = renderHook(() => useComissaoVendedores({
    data_ini: '2026-12-01', data_fim: '2026-12-31', operacao_fiscal_inicial: '10',
    deduzir_devolucao: true, calcula_st: false, exibir_valores_margem: true,
  }), { wrapper });
  await waitFor(() => expect(result.current.data?.[0]).toMatchObject({
    vendedor: '703', pedidosAberto: 19.57, faturadoAteHoje: 90, margem: 13.12, devolucao: 12,
  }));
  expect(fetcher).toHaveBeenCalledTimes(1);
  unmount();
  client.clear();
});

it('combina as comissões com os totais autorizados sem buscar as páginas legadas de pedidos', async () => {
  vi.stubEnv('VITE_PEDIDOS_ABERTOS_PREPARADOS', '10041');
  const chamadas: string[] = [];
  const fakeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://example.test');
    chamadas.push(url.pathname);
    if (url.pathname === '/api/comercial/preparado/pedidos-abertos') {
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer sessao-gerente');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        cod_empresa_bi: '10041', inicio: '2026-12-01', fim: '2026-12-31', operacao_de: '10',
      });
      return Response.json({ por_vendedor: { '703': '19.57' }, total_pedidos: 1 },
        { headers: { 'X-Data-As-Of': new Date().toISOString() } });
    }
    expect(url.pathname).toBe('/comercial/comissoes_ch');
    return Response.json([{ CodVendedor: '00703', NomeVendedor: 'Vendedor Teste', AFaturar: 50, PedidosEmAberto: 80 }]);
  });
  vi.stubGlobal('fetch', fakeFetch);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, unmount } = renderHook(() => useComissaoVendedores({
    data_ini: '2026-12-01', data_fim: '2026-12-31', operacao_fiscal_inicial: '10',
    deduzir_devolucao: true, calcula_st: false, exibir_valores_margem: true,
  }), { wrapper });
  await waitFor(() => expect(result.current.data?.[0]?.pedidosAberto).toBe(19.57));
  expect(result.current.data?.[0]?.aFaturar).toBe(50);
  expect(chamadas.sort()).toEqual(['/api/comercial/preparado/pedidos-abertos', '/comercial/comissoes_ch']);
  unmount();
  client.clear();
});
