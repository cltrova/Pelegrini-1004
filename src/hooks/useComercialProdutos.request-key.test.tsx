import { renderHook } from '@testing-library/react';
import { useQuery } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useComercialProdutos } from './useComercialProdutos';

const context = vi.hoisted(() => ({ filial: 'transmissao' }));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'sessao', user: { id: 'usuario' } } } }) } },
}));

vi.mock('@tanstack/react-query', () => ({
  keepPreviousData: vi.fn(),
  queryOptions: (options: unknown) => options,
  useQuery: vi.fn(() => ({ data: undefined, isLoading: false, isFetching: false })),
}));

vi.mock('@/hooks/useEmpresaAtiva', () => ({
  useEmpresaAtiva: () => ({
    empresa: {
      cod_empresa_bi: '1004',
      endpoint_url: 'https://local.test',
      modulo_comercial: true,
    },
    codEmpresaAtiva: '1004',
    usuarioId: 'usuario',
    isLoading: false,
  }),
}));

vi.mock('@/contexts/FilialSelecionadaContext', () => ({
  useFilialSelecionada: () => ({ filialAtiva: context.filial }),
}));

describe('requisição de produtos do Comercial', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    context.filial = 'transmissao';
    vi.mocked(useQuery).mockReset().mockReturnValue({
      isLoading: false, isFetching: false, data: undefined, error: null,
    } as ReturnType<typeof useQuery>);
  });

  it('compartilha a mesma consulta para filtros que só mudam os cálculos locais', () => {
    const periodo = { inicio: '2026-11-01', fim: '2026-11-27' };
    renderHook(() => {
      useComercialProdutos({ periodo });
      useComercialProdutos({ periodo, ignorarEquipePadrao: true, excluirVendedoresOcultos1004: true });
    });
    const keys = vi.mocked(useQuery).mock.calls.map(([query]) => query.queryKey)
      .filter(key => key[0] === 'comercial-produtos');
    expect(keys).toHaveLength(2);
    expect(keys[1]).toEqual(keys[0]);
  });

  it('separa períodos e filiais que mudam a consulta na origem', () => {
    const { rerender } = renderHook(({ fim }) => useComercialProdutos({
      periodo: { inicio: '2026-11-01', fim },
    }), { initialProps: { fim: '2026-11-26' } });
    rerender({ fim: '2026-11-27' });
    context.filial = 'chevrolet';
    rerender({ fim: '2026-11-27' });
    const keys = vi.mocked(useQuery).mock.calls.map(([query]) => query.queryKey)
      .filter(key => key[0] === 'comercial-produtos');
    expect(new Set(keys.map(key => JSON.stringify(key))).size).toBe(3);
  });

  it('permite carregar Produtos mesmo com indisponibilidade na consulta de comissão', () => {
    vi.mocked(useQuery).mockImplementation(({ queryKey }) => ({
      isLoading: false,
      isFetching: false,
      data: undefined,
      error: queryKey[0] === 'comercial-receita-comissao-1004' ? new Error('Comissão indisponível') : null,
    }) as ReturnType<typeof useQuery>);
    const { result } = renderHook(() => useComercialProdutos(undefined, { consultarComissao: false }));
    expect(result.current.error).toBeNull();
    expect(useQuery).toHaveBeenCalledWith(expect.objectContaining({
      queryKey: expect.arrayContaining(['comercial-receita-comissao-1004']),
      enabled: false,
    }));
  });

  it('pagina produtos de campanhas na mesma versão da réplica e da filial', async () => {
    const produto = { cod_produto: 1, data_movimento: '2026-06-02', tipo_documento: '2' };
    const fetchMock = vi.fn(async (url: string) => {
      const params = new URL(url, 'https://portal.test').searchParams;
      expect(params.get('cod_empresa_bi')).toBe('1004');
      expect(params.get('visao')).toBe('linhas');
      expect(params.get('inicio')).toBe('2026-06-01');
      const primeira = params.get('offset') === '0';
      expect(params.get('versao')).toBe(primeira ? null : 'v2');
      const linhas = primeira ? Array(5000).fill(produto) : [{ ...produto, tipo_documento: '1' }];
      return Response.json({ total: 5001, versao: 'v2', linhas });
    });
    vi.stubGlobal('fetch', fetchMock);
    renderHook(() => useComercialProdutos({ periodo: { inicio: '2026-06-01', fim: '2026-06-30' } },
      { consultarComissao: false, produtosPreparados: true }));
    const q = vi.mocked(useQuery).mock.calls.map(([options]) => options)
      .find(options => options.queryKey[0] === 'comercial-produtos');
    expect(q?.queryKey).toContain('replica-produtos');
    const consultar = q?.queryFn as (contexto: { signal: AbortSignal }) => Promise<unknown[]>;
    const itens = await consultar({ signal: new AbortController().signal });
    expect(itens).toHaveLength(5001);
    expect(itens.at(0)).toMatchObject({ tipo: 'PEDIDO', data_faturamento: '2026-06-02' });
    expect(itens.at(-1)).toMatchObject({ tipo: 'DEVOLUCAO' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('não solicita itens quando a tela depende apenas dos totalizadores', () => {
    renderHook(() => useComercialProdutos(undefined, { somenteTotalizadores: true }));
    const itens = vi.mocked(useQuery).mock.calls.map(([q]) => q)
      .find(q => q.queryKey[0] === 'comercial-produtos');
    expect(itens?.enabled).toBe(false);
  });

  it('pula os itens com indicadores e comissão prontos e retoma a leitura se a comissão não tiver linhas', () => {
    let comissao = [{ codigo: '63', nome: 'Fabio', faturadoAteHoje: 1000, stVenda: 0, devolucaoVenda: 10, qtdFat: 9 }];
    vi.mocked(useQuery).mockImplementation(({ queryKey }) => ({
      isLoading: false, isFetching: false,
      data: queryKey[0] === 'comercial-receita-comissao-1004' ? comissao : undefined,
    }) as ReturnType<typeof useQuery>);
    const { result, rerender } = renderHook(() => useComercialProdutos({ vendedores: ['63'] }, {
      ajustesReceita: { cfop_6933: [{ codigo: '63', valor: 40 }], detalhes: [] },
      vendedoresReceitaPreparados: [{ codigo: '63', pedidos: 8, devolucoes: 5 }],
    }));
    const itens = () => vi.mocked(useQuery).mock.calls.map(([q]) => q)
      .filter(q => q.queryKey[0] === 'comercial-produtos').at(-1)?.enabled;
    expect(itens()).toBe(false);
    expect(result.current.receitaTotalizada).toBe(960);
    expect(result.current.receitaPorVendedor1004.get('63')).toMatchObject({
      receita: 960, pedidosPreparados: 8, devolucoes: 15,
    });
    comissao = [];
    rerender();
    expect(itens()).toBe(true);
  });
});
