import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useCarteiraPreparada } from './useCarteiraPreparada';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({
    data: { session: { access_token: 'teste', user: { id: 'gerente' } } },
  }) } },
}));

afterEach(() => vi.unstubAllGlobals());

it('preserva recorte e valores da carteira e rejeita dados de outra filial', async () => {
  const resposta = {
    empresa: '1004', filial: 1,
    clientes: [{ codigo: 7, razao: 'Cliente', faturamentoLiquido: '87.25', totalPedidos: 2,
      totalDevolucoes: '12.75', ticketMedio: '50.00', participacao: '100', primeiraCompra: '2003-04-10' }],
    ufsUnicas: ['SP'], vendedoresDisponiveis: [{ codigo: '11', nome: 'Vendedor' }],
    evolucaoTop5: [{ mes: '2026-12', total: '87.25', 7: '87.25' }],
  };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'https://portal.example.test');
    expect(url.pathname).toBe('/api/comercial/preparado/pedidos-faturados');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      cod_empresa_bi: '1004', cod_empresa: '1', visao: 'clientes',
      inicio: '2001-04-01', fim: '2026-12-03', vendedores: '["11"]',
    });
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer teste');
    return Response.json(resposta, { headers: { 'X-Data-As-Of': new Date().toISOString() } });
  }));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, unmount } = renderHook(() => useCarteiraPreparada(
    { empresa: '1004', filial: 1 }, 'gerente', { inicio: '2001-04-01', fim: '2026-12-03' }, ['11'],
  ), { wrapper });
  try {
    await waitFor(() => expect(result.current.data?.clientes[0].faturamentoLiquido).toBe(87.25));
    expect(result.current.data?.evolucaoTop5).toEqual([{ mes: '2026-12', total: 87.25, 7: 87.25 }]);
    resposta.filial = 2;
    await client.invalidateQueries({ queryKey: ['carteira-preparada'] });
    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
  } finally {
    unmount();
    client.clear();
  }
});

it('exibe a versão anterior da carteira integral da Chevrolet com o horário real', async () => {
  const origemAnterior = new Date(Date.now() - 90_000).toISOString();
  const dados = { empresa: '10041', filial: 2, clientes: [], ufsUnicas: [], vendedoresDisponiveis: [], evolucaoTop5: [] };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ ...dados, atualizando: true }, { headers: { 'X-Data-As-Of': origemAnterior } }))
    .mockResolvedValueOnce(Response.json(dados, { headers: { 'X-Data-As-Of': new Date().toISOString() } }));
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, unmount } = renderHook(() => useCarteiraPreparada(
    { empresa: '10041', filial: 2 }, 'gerente', { inicio: '1753-01-01', fim: '2026-12-03' }, [],
  ), { wrapper });
  try {
    await waitFor(() => expect(result.current.data).toEqual(dados));
    expect(result.current.origem).toBe(origemAnterior);
    expect(result.current.atualizando).toBe(true);
    await client.invalidateQueries({ queryKey: ['carteira-preparada'] });
    await waitFor(() => expect(result.current.atualizando).toBe(false));
  } finally {
    unmount();
    client.clear();
  }
});
