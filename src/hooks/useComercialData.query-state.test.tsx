import { useQuery } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useComercialData } from './useComercialData';

const config = vi.hoisted(() => ({
  codEmpresaAtiva: '1004',
  empresa: null as null | { cod_empresa_bi: string; endpoint_url: string; modulo_comercial: boolean },
}));

vi.mock('@tanstack/react-query', () => ({
  keepPreviousData: vi.fn(),
  useQuery: vi.fn(),
}));

vi.mock('@/hooks/useEmpresaAtiva', () => ({
  useEmpresaAtiva: () => ({
    ...config,
    isLoading: false,
    isMaster: false,
  }),
}));

vi.mock('@/contexts/FilialSelecionadaContext', () => ({
  useFilialSelecionada: () => ({ filialAtiva: null, filialNome: null }),
}));

describe('useComercialData query state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    config.codEmpresaAtiva = '1004';
    config.empresa = null;
    vi.mocked(useQuery).mockReturnValue({
      data: { pedidos: [], devolucoes: [] },
      error: null,
      isFetching: true,
      isLoading: false,
    } as ReturnType<typeof useQuery>);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('expoe o isFetching da query comercial preservando o loading inicial separado', () => {
    const { result } = renderHook(() => useComercialData());

    expect(result.current.isLoading).toBe(false);
    expect(result.current.isFetching).toBe(true);
  });

  it.each([
    ['1004', false, ['/comercial/pedidos']],
    ['1004', true, ['/comercial/pedidos', '/comercial/devolucoes']],
    ['1003', false, ['/comercial/pedidos', '/comercial/devolucoes']],
  ] as const)('consulta somente as fontes necessárias para %s com opção %s', async (empresa, consultarDevolucoes, caminhos) => {
    config.codEmpresaAtiva = empresa;
    config.empresa = { cod_empresa_bi: empresa, endpoint_url: 'https://rsys.example.test', modulo_comercial: true };
    const fetchMock = vi.fn(async (url: string) => {
      const path = new URL(url, 'https://portal.example.test').searchParams.get('path');
      const rows = path?.startsWith('/comercial/pedidos?') ? [{
        CodEmpresa_bi: empresa, cod_pedido: 0, tipo: 'DEVOLUCAO', data_faturamento: '2026-12-02',
        ValorDevolucao: 87.25, cod_cliente: 7, cod_vendedor: 59, vendedor: 'Vendedor',
      }] : [];
      return new Response(JSON.stringify(rows), { headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    renderHook(() => useComercialData({ periodo: { inicio: '2026-12-01', fim: '2026-12-03' } }, { consultarDevolucoes }));
    const query = vi.mocked(useQuery).mock.calls[0][0];
    if (typeof query.queryFn !== 'function') throw new Error('Consulta comercial ausente');
    const resultado = await query.queryFn({} as Parameters<typeof query.queryFn>[0]);

    expect(fetchMock.mock.calls.map(([url]) =>
      new URL(url, 'https://portal.example.test').searchParams.get('path')?.split('?')[0],
    )).toEqual(caminhos);
    expect(resultado).toMatchObject({ pedidos: [{ tipo: 'DEVOLUCAO', valor_real: -87.25 }] });
  });
});
