import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { calcularResultadoDFC, useDreDataForDFC } from './useVariacaoData';

vi.mock('@/hooks/useEmpresaAtiva', () => ({ useEmpresaAtiva: () => ({
  empresa: { cod_empresa_bi: '1004', modulo_variacao: true }, usuarioId: 'usuario', isLoading: false,
}) }));
vi.mock('@/contexts/FilialSelecionadaContext', () => ({ useFilialSelecionada: () => ({ filialAtiva: 'chevrolet' }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: { getSession: async () => ({
  data: { session: { user: { id: 'usuario' }, access_token: 'token' } },
}) } } }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('usa o resultado autorizado na VPS e soma os centavos até o mês de cada filial', async () => {
  vi.stubEnv('VITE_RESULTADO_DFC_PREPARADO', 'true');
  const linha = { cod_empresa_bi: '10041', filial: 2, ano_mes: '2020-01', centavos: 1234 };
  const meses = [linha, { ...linha, filial: 3, centavos: -10 }, { ...linha, ano_mes: '2020-02', centavos: 55 }];
  const headers = { 'X-Data-As-Of': new Date().toISOString() };
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json([{ ...linha, filial: 1 }], { headers }))
    .mockResolvedValueOnce(Response.json(meses, { headers }));
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { result, unmount } = renderHook(useDreDataForDFC, {
    wrapper: ({ children }: PropsWithChildren) => createElement(QueryClientProvider, { client }, children),
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  await act(async () => { await result.current.refetch(); });
  expect(fetcher).toHaveBeenCalledWith('/api/financeiro/preparado/resultado-dfc?cod_empresa_bi=10041',
    expect.objectContaining({ headers: { Authorization: 'Bearer token' } }));
  await waitFor(() => expect(result.current.data).toBeDefined());
  expect(calcularResultadoDFC(result.current.data!, '2020', '01')).toBe(12.24);
  expect(calcularResultadoDFC(result.current.data!, '2020', '02', '2')).toBe(12.89);
  expect(calcularResultadoDFC(result.current.data!, '2020', '02', '3')).toBe(-0.1);
  unmount();
  client.clear();
});
