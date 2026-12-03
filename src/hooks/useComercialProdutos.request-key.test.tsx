import { renderHook } from '@testing-library/react';
import { useQuery } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useComercialProdutos } from './useComercialProdutos';

const context = vi.hoisted(() => ({ filial: 'transmissao' }));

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
    isLoading: false,
  }),
}));

vi.mock('@/contexts/FilialSelecionadaContext', () => ({
  useFilialSelecionada: () => ({ filialAtiva: context.filial }),
}));

describe('requisição de produtos do Comercial', () => {
  afterEach(() => {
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
