import { act, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useMetasDiariasPreparadas } from '@/hooks/useMetasDiariasPreparadas';
import { useComercialData } from '@/hooks/useComercialData';
import MetasDiariasPage from './MetasDiariasPage';
import VendedoresPage from './VendedoresPage';

const { commercialState, empresaState, filialState, produtosState } = vi.hoisted(() => ({
  commercialState: { value: {} as ReturnType<typeof useComercialData> },
  empresaState: {
    value: {
      empresa: undefined as { nome: string; possui_meta_vendedor: boolean } | undefined,
      codEmpresaAtiva: '2000' as string | undefined,
      isLoading: true,
      ...({} as { isGerencial?: boolean; usuarioId?: string }),
    },
  },
  filialState: {
    value: { filialAtiva: 'transmissao', filialNome: 'Casa da Transmissao' },
  },
  produtosState: {
    value: {
      receitaPorVendedor1004: new Map(),
      isLoading: false,
      isFetching: false,
      error: null,
    },
  },
}));

vi.mock('@/hooks/useComercialData', () => ({
  useComercialData: vi.fn(() => commercialState.value),
}));

vi.mock('@/hooks/useMetasDiariasPreparadas', () => ({
  useMetasDiariasPreparadas: vi.fn(() => ({ data: undefined, error: null, isLoading: false, isFetching: false })),
}));

vi.mock('@/hooks/useProdutosPreparados', () => ({
  useDashboardProdutosPreparados: () => ({ data: undefined }),
  dadosProdutosAtuais: () => false,
}));

vi.mock('@/hooks/useComercialProdutos', () => ({
  useComercialProdutos: () => produtosState.value,
}));

vi.mock('@/hooks/useEmpresaAtiva', () => ({
  useEmpresaAtiva: () => empresaState.value,
}));

vi.mock('@/contexts/FilialSelecionadaContext', () => ({
  useFilialSelecionada: () => filialState.value,
}));

vi.mock('@/components/comercial/EnterpriseComercialFilters', () => ({
  EnterpriseComercialFilters: () => null,
}));

vi.mock('@/components/comercial/VendedorMetaDiariaCard', () => ({
  VendedorMetaDiariaCard: () => <div>Vendedor da empresa anterior</div>,
}));

vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children?: ReactNode }) => <>{children}</>,
  };
});

vi.stubGlobal('Input', (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />);

const staleSeller = {
  codigo: 5,
  nome: 'Vendedor da empresa anterior',
  faturamentoLiquido: 1000,
  totalVendas: 1,
  totalDevolucoes: 0,
  pedidosPendentes: 0,
  ticketMedio: 1000,
  participacao: 100,
};

function comercialData(overrides: Partial<ReturnType<typeof useComercialData>> = {}) {
  return {
    vendedoresPerformance: [staleSeller],
    evolucaoMensal: [],
    evolucaoDiaria: [],
    pedidos: [],
    devolucoes: [],
    clientesPerformance: [],
    insights: [],
    kpis: { ticketMedio: 0 },
    periodoDisponivel: null,
    vendedoresDisponiveis: [],
    vendedoresUnicos: [],
    clientesUnicos: [],
    ufsUnicas: [],
    isLoading: false,
    isFetching: false,
    error: null,
    ...overrides,
  } as ReturnType<typeof useComercialData>;
}

describe('commercial company hydration ownership', () => {
  beforeEach(() => {
    empresaState.value = {
      empresa: undefined,
      codEmpresaAtiva: '2000',
      isLoading: true,
    };
    filialState.value = { filialAtiva: 'transmissao', filialNome: 'Casa da Transmissao' };
    commercialState.value = comercialData();
    produtosState.value = {
      receitaPorVendedor1004: new Map(),
      isLoading: false,
      isFetching: false,
      error: null,
    };
  });

  it('mostra metas da filial pela VPS sem buscar pedidos brutos', () => {
    vi.stubEnv('VITE_METAS_DIARIAS_PREPARADAS', '10041');
    empresaState.value = {
      empresa: { nome: 'Casa do Chevrolet', possui_meta_vendedor: true },
      codEmpresaAtiva: '10041', isLoading: false, isGerencial: true, usuarioId: 'gestor',
    };
    filialState.value = { filialAtiva: 'chevrolet', filialNome: 'Casa do Chevrolet' };
    const consulta = { data: {
      empresa: '10041', filial: 2, periodoDisponivel: null,
      vendedores: [{ codigo: '47', nome: 'Vendedor da réplica', meta: 1200, faturado: 450 }],
      vendedoresDisponiveis: [{ codigo: '47', nome: 'Vendedor da réplica' }],
    }, error: null, isLoading: false, isFetching: false } as ReturnType<typeof useMetasDiariasPreparadas>;
    vi.mocked(useMetasDiariasPreparadas).mockReturnValue(consulta);
    try {
      render(<MetasDiariasPage compactDashboard />);
      expect(screen.getByRole('heading', { name: 'Vendedor da réplica' })).toBeVisible();
      expect(useMetasDiariasPreparadas).toHaveBeenCalledWith({ empresa: '10041', filial: 2 }, 'gestor',
        expect.objectContaining({ inicio: expect.any(String) }), []);
      expect(useComercialData).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ enabled: false }));
    } finally {
      vi.mocked(useMetasDiariasPreparadas).mockReturnValue({ data: undefined, error: null, isLoading: false, isFetching: false } as ReturnType<typeof useMetasDiariasPreparadas>);
      vi.unstubAllEnvs();
    }
  });

  it('consulta o mês atual da Chevrolet diretamente ao abrir Metas Diárias', () => {
    empresaState.value = {
      empresa: { nome: 'Casa do Chevrolet', possui_meta_vendedor: true },
      codEmpresaAtiva: '10041',
      isLoading: false,
    };
    filialState.value = { filialAtiva: 'chevrolet', filialNome: 'Casa do Chevrolet' };
    vi.mocked(useComercialData).mockClear();
    const hoje = new Date();
    const mes = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}`;

    render(<MetasDiariasPage />);
    expect(vi.mocked(useComercialData).mock.calls[0]).toEqual([
      expect.objectContaining({ periodo: { inicio: `${mes}-01`, fim: expect.stringMatching(`^${mes}-`) } }),
      { consultarDevolucoes: false },
    ]);
  });

  it('bloqueia metas diarias ate a empresa nova resolver seus proprios dados', async () => {
    const { rerender } = render(<MetasDiariasPage />);

    expect(screen.getByRole('status', { name: 'Carregando metas diárias' })).toBeInTheDocument();
    expect(screen.queryByText('Vendedor da empresa anterior')).not.toBeInTheDocument();

    empresaState.value = {
      empresa: { nome: 'Empresa 2000', possui_meta_vendedor: true },
      codEmpresaAtiva: '2000',
      isLoading: false,
    };
    commercialState.value = comercialData({ isFetching: true });
    await act(async () => rerender(<MetasDiariasPage />));

    expect(screen.getByRole('status', { name: 'Carregando metas diárias' })).toBeInTheDocument();
    expect(screen.queryByText('Vendedor da empresa anterior')).not.toBeInTheDocument();

    commercialState.value = comercialData({ vendedoresPerformance: [], isFetching: false });
    await act(async () => rerender(<MetasDiariasPage />));

    expect(screen.queryByRole('status', { name: 'Carregando metas diárias' })).not.toBeInTheDocument();
    expect(screen.getByText('Nenhum dado encontrado para o período')).toBeInTheDocument();
  });

  it('bloqueia vendedores enquanto a empresa hidrata e a consulta esta desabilitada', () => {
    commercialState.value = comercialData({ error: new Error('Consulta anterior indisponível') });
    render(<VendedoresPage />);

    expect(screen.getByRole('status', { name: 'Carregando vendedores' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Painel de Vendedores' })).not.toBeInTheDocument();
  });

  it('mantem metas diarias bloqueadas quando a base resolve antes dos produtos da empresa', async () => {
    empresaState.value = {
      empresa: { nome: 'Empresa 1004', possui_meta_vendedor: true },
      codEmpresaAtiva: '1004',
      isLoading: false,
    };
    commercialState.value = comercialData({ vendedoresPerformance: [] });
    produtosState.value = {
      ...produtosState.value,
      isLoading: true,
      isFetching: true,
    };

    const { rerender } = render(<MetasDiariasPage />);

    expect(screen.getByRole('status', { name: 'Carregando metas diárias' })).toBeInTheDocument();
    expect(screen.queryByText('Nenhum dado encontrado para o período')).not.toBeInTheDocument();

    produtosState.value = {
      ...produtosState.value,
      isLoading: false,
      isFetching: false,
    };
    await act(async () => rerender(<MetasDiariasPage />));

    expect(screen.queryByRole('status', { name: 'Carregando metas diárias' })).not.toBeInTheDocument();
    expect(screen.getByText('Nenhum dado encontrado para o período')).toBeInTheDocument();
  });

  it('preserva metas diarias possuidas quando o refresh de produtos falha', async () => {
    empresaState.value = {
      empresa: { nome: 'Empresa 1004', possui_meta_vendedor: true },
      codEmpresaAtiva: '1004',
      isLoading: false,
    };

    const { rerender } = render(<MetasDiariasPage />);
    expect(await screen.findByText('Vendedor da empresa anterior')).toBeInTheDocument();

    produtosState.value = {
      ...produtosState.value,
      error: new Error('Falha ao atualizar produtos'),
    };
    await act(async () => rerender(<MetasDiariasPage />));

    expect(screen.getByText('Vendedor da empresa anterior')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Erro ao carregar dados' })).not.toBeInTheDocument();
  });

  it('mantem a falha inicial de produtos acionavel em metas diarias', () => {
    empresaState.value = {
      empresa: { nome: 'Empresa 1004', possui_meta_vendedor: true },
      codEmpresaAtiva: '1004',
      isLoading: false,
    };
    produtosState.value = {
      ...produtosState.value,
      error: new Error('Falha inicial de produtos'),
    };

    render(<MetasDiariasPage />);

    expect(screen.getByRole('heading', { name: 'Erro ao carregar dados' })).toBeInTheDocument();
    expect(screen.queryByText('Vendedor da empresa anterior')).not.toBeInTheDocument();
  });

  it('bloqueia metas diarias resolvidas de transmissao enquanto chevrolet esta pendente', async () => {
    empresaState.value = {
      empresa: { nome: 'Empresa 1004', possui_meta_vendedor: true },
      codEmpresaAtiva: '1004',
      isLoading: false,
    };
    const { rerender } = render(<MetasDiariasPage />);

    expect(await screen.findByText('Vendedor da empresa anterior')).toBeInTheDocument();

    filialState.value = { filialAtiva: 'chevrolet', filialNome: 'Chevrolet' };
    commercialState.value = comercialData({ isLoading: true, isFetching: true });
    produtosState.value = { ...produtosState.value, isLoading: true, isFetching: true };
    await act(async () => rerender(<MetasDiariasPage />));

    expect(screen.getByRole('status', { name: 'Carregando metas diárias' })).toBeInTheDocument();
    expect(screen.queryByText('Vendedor da empresa anterior')).not.toBeInTheDocument();
  });

  it('bloqueia vendedores resolvidos de transmissao enquanto chevrolet esta pendente', async () => {
    empresaState.value = {
      empresa: { nome: 'Empresa 1004', possui_meta_vendedor: true },
      codEmpresaAtiva: '1004',
      isLoading: false,
    };
    const { rerender } = render(<VendedoresPage />);

    expect(screen.getByRole('heading', { name: 'Painel de Vendedores' })).toBeInTheDocument();

    filialState.value = { filialAtiva: 'chevrolet', filialNome: 'Chevrolet' };
    commercialState.value = comercialData({ isLoading: true, isFetching: true });
    await act(async () => rerender(<VendedoresPage />));

    expect(screen.getByRole('status', { name: 'Carregando vendedores' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Painel de Vendedores' })).not.toBeInTheDocument();
  });
});
