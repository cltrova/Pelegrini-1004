import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useDashboardPedidosPreparados } from './useDashboardPedidosPreparados';

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'gerente' } }) }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({
    data: { session: { access_token: 'teste', user: { id: 'gerente' } } },
  }) } },
}));

afterEach(() => vi.unstubAllGlobals());

it('consulta a filial física autorizada e recusa um vendedor de fora do recorte', async () => {
  const resposta = {
    empresa: '1004', filial: 1, registros: 7, clientes: 5, movimentos_venda: 6, pedidos_distintos: 4,
    vendedores: [{ codigo: '63', nome: 'Fabio', meta: '1200.00', movimentos: 6, faturado: '1000.25', devolucoes: '20.00' }],
  };
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://example.test');
    expect(url.pathname).toBe('/api/comercial/preparado/pedidos-faturados');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      cod_empresa_bi: '1004', cod_empresa: '1', visao: 'dashboard',
      inicio: '2001-05-02', fim: '2026-12-02', vendedores: '["63"]',
    });
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer teste');
    return Response.json(resposta, { headers: { 'X-Data-As-Of': new Date().toISOString() } });
  });
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, unmount } = renderHook(() => useDashboardPedidosPreparados(
    { empresa: '1004', filial: 1 }, { inicio: '2001-05-02', fim: '2026-12-02' }, ['63'],
  ), { wrapper });
  try {
    await waitFor(() => expect(result.current.dados).toEqual(resposta));
    resposta.vendedores[0].codigo = '47';
    await client.invalidateQueries({ queryKey: ['dashboard-pedidos-preparados'] });
    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    unmount();
    client.clear();
  }
});
