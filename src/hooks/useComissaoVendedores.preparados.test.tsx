import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useComissaoVendedores } from './useComissaoVendedores';

vi.mock('@/hooks/useEmpresaAtiva', () => ({
  useEmpresaAtiva: () => ({
    empresa: { cod_empresa_bi: '10041', vps_cliente_identificador: 'pelegrini' },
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
