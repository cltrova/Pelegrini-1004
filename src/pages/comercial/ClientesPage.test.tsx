import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { useComercialData } from '@/hooks/useComercialData';
import ClientesPage from './ClientesPage';

const empresaAtivaMock = vi.hoisted(() => ({
  current: { codEmpresaAtiva: '1004' as string | null, isLoading: false },
}));

const filialAtivaMock = vi.hoisted(() => ({
  current: { filialAtiva: 'transmissao', filialNome: 'Casa da Transmissao' },
}));

const refetchQueries = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tanstack/react-query')>(),
  useQueryClient: () => ({ refetchQueries }),
}));

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.stubGlobal('ResizeObserver', ResizeObserverMock);

vi.mock('@/hooks/useComercialData', () => ({
  useComercialData: vi.fn(),
}));

const authMock = vi.hoisted(() => ({
  isMaster: false, isGerencial: false, user: undefined as { id: string } | undefined,
}));
const carteiraPreparadaMock = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useCarteiraPreparada', () => ({ useCarteiraPreparada: carteiraPreparadaMock }));
const historicoGeograficoMock = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useHistoricoGeograficoPreparado', () => ({
  useHistoricoGeograficoPreparado: historicoGeograficoMock,
}));
const geografiaMock = vi.hoisted(() => ({ indisponivel: false }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => authMock }));
vi.mock('./GeografiaGerencialPage', () => ({
  default: ({ unavailable }: { unavailable: () => React.ReactNode }) =>
    geografiaMock.indisponivel ? unavailable() : <div>Painel geográfico gerencial</div>,
}));
vi.mock('@/components/comercial/geografia/GeoMap', () => ({ GeoMap: () => <div>Mapa por estado</div> }));

vi.mock('@/contexts/FilialSelecionadaContext', () => ({
  useFilialSelecionada: () => filialAtivaMock.current,
}));

vi.mock('@/hooks/useEmpresaAtiva', () => ({
  useEmpresaAtiva: () => empresaAtivaMock.current,
}));

const clientesBase = [
  {
    codigo: '101',
    razao: 'Oficina Central Ltda',
    fantasia: 'Oficina Central',
    cidade: 'Sao Paulo',
    uf: 'SP',
    faturamentoLiquido: 125_000,
    totalPedidos: 10,
    totalDevolucoes: 0,
    ticketMedio: 12_500,
    participacao: 62.5,
    ultimaCompra: '2026-09-01',
    primeiraCompra: '2026-08-20',
  },
  {
    codigo: '202',
    razao: 'Auto Pecas Norte Ltda',
    fantasia: 'Auto Pecas Norte',
    cidade: 'Campinas',
    uf: 'SP',
    faturamentoLiquido: 75_000,
    totalPedidos: 5,
    totalDevolucoes: 0,
    ticketMedio: 15_000,
    participacao: 37.5,
    ultimaCompra: '2026-05-01',
    primeiraCompra: '2025-04-10',
  },
];

const clientes = [
  ...clientesBase,
  ...Array.from({ length: 58 }, (_, index) => {
    const ranking = index + 3;
    return {
      codigo: String(300 + ranking),
      razao: `Cliente Ranking ${ranking} Ltda`,
      fantasia: `Cliente Ranking ${ranking}`,
      cidade: `Cidade ${ranking}`,
      uf: ranking % 2 === 0 ? 'MG' : 'PR',
      faturamentoLiquido: 70_000 - ranking * 1_000,
      totalPedidos: ranking,
      totalDevolucoes: 0,
      ticketMedio: 1_000,
      participacao: 1,
      ultimaCompra: '2026-08-15',
      primeiraCompra: '2025-01-10',
    };
  }),
];

type DadosClientes = ReturnType<typeof useComercialData>;
type DadosClientesMock = Omit<Partial<DadosClientes>, 'kpis'> & { kpis?: Partial<DadosClientes['kpis']> };

function mockClientesData(overrides: DadosClientesMock = {}) {
  vi.mocked(useComercialData).mockReturnValue({
    pedidos: [],
    devolucoes: [],
    kpis: { qtdClientes: clientes.length },
    vendedoresPerformance: [],
    clientesPerformance: clientes,
    evolucaoDiaria: [],
    evolucaoMensal: [],
    insights: [],
    vendedoresUnicos: [],
    vendedoresDisponiveis: [],
    clientesUnicos: [],
    ufsUnicas: ['SP', 'MG', 'PR'],
    periodoDisponivel: null,
    isLoading: false,
    isFetching: false,
    error: null,
    ...overrides,
  } as ReturnType<typeof useComercialData>);
}

function QueryLocation() {
  return <output aria-label="URL da subaba">{useLocation().search}</output>;
}

function renderClientesPage(address = '/comercial/clientes') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <main aria-label="Modulo comercial">
      <ClientesPage />
      <QueryLocation />
    </main>,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}><MemoryRouter initialEntries={[address]}>{children}</MemoryRouter></QueryClientProvider>
      ),
    },
  );
}

const COMMERCIAL_PANEL_SELECTOR = [
  '.commercial-table-frame',
  '.commercial-chart-frame',
  '.commercial-detail-panel',
].join(', ');

function expectNoNestedCommercialPanels(container: ParentNode) {
  container.querySelectorAll(COMMERCIAL_PANEL_SELECTOR).forEach((panel) => {
    expect(panel.querySelector(COMMERCIAL_PANEL_SELECTOR)).toBeNull();
  });
}

describe('ClientesPage compacta', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.isGerencial = false;
    authMock.user = undefined;
    geografiaMock.indisponivel = false;
    empresaAtivaMock.current = { codEmpresaAtiva: '1004', isLoading: false };
    filialAtivaMock.current = { filialAtiva: 'transmissao', filialNome: 'Casa da Transmissao' };
    mockClientesData();
    carteiraPreparadaMock.mockReturnValue({ data: undefined, error: null, isFetching: false, isLoading: false });
    historicoGeograficoMock.mockReturnValue({ data: undefined, error: null, isFetching: false, isLoading: false });
  });

  afterEach(() => vi.unstubAllEnvs());

  it('mostra o ranking da VPS e desliga a consulta antiga para a filial ativada', () => {
    authMock.isGerencial = true;
    authMock.user = { id: 'gestor' };
    vi.stubEnv('VITE_CARTEIRA_PREPARADA', '1004');
    carteiraPreparadaMock.mockReturnValue({
      data: {
        clientes: [{ codigo: 71, razao: 'Cliente da réplica', faturamentoLiquido: 50,
          participacao: 100, ticketMedio: 50, totalPedidos: 1, totalDevolucoes: 0 }],
        ufsUnicas: ['SP'], vendedoresDisponiveis: [], evolucaoTop5: [],
      },
      error: null, isFetching: false, isLoading: false,
    });

    renderClientesPage();
    expect(screen.getByText('Cliente da réplica')).toBeVisible();
    expect(vi.mocked(useComercialData).mock.calls.at(-1)?.[1]).toMatchObject({ enabled: false });
    expect(carteiraPreparadaMock).toHaveBeenLastCalledWith(
      { empresa: '1004', filial: 1 }, 'gestor', expect.objectContaining({ inicio: expect.any(String) }), [],
    );

    fireEvent.click(screen.getByRole('button', { name: 'Expandir filtros' }));
    const historico = screen.getByRole('button', { name: 'Todo o histórico' });
    fireEvent.click(historico);
    expect(historico).toHaveAttribute('aria-pressed', 'true');
    expect(carteiraPreparadaMock.mock.calls.at(-1)?.[2]?.inicio).not.toBe('1753-01-01');
    fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));
    expect(carteiraPreparadaMock).toHaveBeenLastCalledWith(
      { empresa: '1004', filial: 1 }, 'gestor', expect.objectContaining({ inicio: '1753-01-01' }), [],
    );
    expect(vi.mocked(useComercialData).mock.calls.at(-1)?.[1]).toMatchObject({ enabled: false });
  });

  it('carrega mapa e histórico por uma única consulta preparada quando a geografia gerencial está indisponível', async () => {
    authMock.isGerencial = true;
    authMock.user = { id: 'gestor' };
    geografiaMock.indisponivel = true;
    vi.stubEnv('VITE_CARTEIRA_PREPARADA', '1004');
    historicoGeograficoMock.mockReturnValue({
      data: {
        primeiroDia: '2026-09-01', meses: [], vendedoresDisponiveis: [],
        clientes: [['101', 'São Paulo', 'SP', 'Oficina Central', null,
          '2026-09-01', 5000, '2026-09-01', '2026-09-01', 1, 50_000_000]],
      },
      error: null, isLoading: false, isFetching: false,
    });

    renderClientesPage('/comercial/clientes?aba=geografica');
    expect(await screen.findByRole('region', { name: 'Distribuição geográfica dos clientes' })).toBeVisible();
    expect(historicoGeograficoMock).toHaveBeenLastCalledWith(
      { empresa: '1004', filial: 1 }, 'gestor', expect.objectContaining({ inicio: expect.any(String) }), [],
    );
    expect(carteiraPreparadaMock).toHaveBeenLastCalledWith(undefined, 'gestor', expect.anything(), []);
    expect(vi.mocked(useComercialData).mock.calls.every(([, options]) => options?.enabled === false)).toBe(true);
  });

  it('compoe o shell compacto com busca visivel e indicadores da carteira', () => {
    renderClientesPage();

    expect(screen.getAllByRole('main')).toHaveLength(1);
    const page = screen.getByRole('main', { name: 'Modulo comercial' }).querySelector('.comercial-compact-page');
    expect(page).toHaveProperty('tagName', 'DIV');
    expect(page).toHaveClass('commercial-clients');
    expect(screen.getByRole('searchbox', { name: 'Buscar clientes' })).toBeVisible();
    const navigation = screen.getByTestId('clientes-navigation');
    expect(navigation).toContainElement(screen.getByRole('tablist'));
    expect(navigation).toContainElement(screen.getByRole('searchbox', { name: 'Buscar clientes' }));
    expect(screen.getByLabelText('Indicadores da carteira')).toHaveAttribute('data-density', 'compact');
    expect(screen.getByText('Total de clientes')).toBeInTheDocument();
    expect(screen.getByText('Novos em 30 dias')).toBeInTheDocument();
  });

  it('mantem um unico ranking dentro da viewport e restringe a busca a ele', () => {
    renderClientesPage();

    expect(screen.queryByText('Concentração Top 10 Clientes')).not.toBeInTheDocument();
    expect(screen.queryByText('Líder')).not.toBeInTheDocument();
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'Ranking completo de clientes' })).toContainElement(screen.getByRole('table'));
    expect(screen.getAllByRole('row')).toHaveLength(51);
    expect(within(screen.getByRole('table')).getByText('Cliente Ranking 50')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).queryByText('Cliente Ranking 51')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar clientes' }), {
      target: { value: 'norte' },
    });

    const ranking = screen.getByRole('table');
    expect(within(ranking).getByText('Auto Pecas Norte')).toBeInTheDocument();
    expect(within(ranking).queryByText('Oficina Central')).not.toBeInTheDocument();
  });

  it('pagina todo o ranking em lotes de 50, volta a viewport ao topo e reinicia ao buscar', () => {
    renderClientesPage();

    const previous = screen.getByRole('button', { name: 'Página anterior' });
    const next = screen.getByRole('button', { name: 'Próxima página' });
    const firstViewport = screen.getByRole('region', { name: 'Ranking completo de clientes' });

    expect(screen.getByText('1–50 de 60')).toBeInTheDocument();
    expect(previous).toBeDisabled();
    expect(next).toBeEnabled();

    firstViewport.scrollTop = 420;
    fireEvent.click(next);
    const secondViewport = screen.getByRole('region', { name: 'Ranking completo de clientes' });

    expect(screen.getByText('51–60 de 60')).toBeInTheDocument();
    expect(secondViewport).not.toBe(firstViewport);
    expect(secondViewport.scrollTop).toBe(0);
    expect(within(screen.getByRole('table')).getByText('Cliente Ranking 51')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).queryByText('Cliente Ranking 50')).not.toBeInTheDocument();
    expect(previous).toBeEnabled();
    expect(next).toBeDisabled();

    fireEvent.click(previous);
    expect(screen.getByText('1–50 de 60')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('Oficina Central')).toBeInTheDocument();

    fireEvent.click(next);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar clientes' }), {
      target: { value: 'Cliente Ranking 5' },
    });

    expect(screen.getByText('1–11 de 11')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('Cliente Ranking 5')).toBeInTheDocument();
    expect(previous).toBeDisabled();
  }, 15_000);

  it('limita a viewport ativa a altura do tabpanel que controla a rolagem', () => {
    renderClientesPage();

    const compactPage = screen.getByRole('main').querySelector('.clientes-page');
    const tabpanel = screen.getByRole('tabpanel');
    const viewport = screen.getByRole('region', { name: 'Ranking completo de clientes' });
    const table = screen.getByRole('table');
    const header = screen.getAllByRole('rowgroup')[0];

    expect(compactPage).toHaveClass(
      'h-[calc(100dvh-9.5rem)]',
      'max-h-[calc(100dvh-9.5rem)]',
      'md:h-full',
      'md:max-h-full',
    );
    expect(tabpanel).toHaveClass('flex', 'h-full', 'max-h-full', 'min-h-0', 'flex-col', 'overflow-hidden');
    expect(tabpanel).toContainElement(viewport);
    expect(viewport).toHaveClass('h-full', 'max-h-full', 'min-h-0', 'overflow-auto');
    expect(viewport).toHaveClass('commercial-table-frame');
    expect(viewport.firstElementChild).toBe(table);
    expect(header).toHaveClass('sticky', 'top-0');
  });

  it('mantem somente o TabsContent ativo participando do layout', () => {
    renderClientesPage();

    const tabpanels = Array.from(document.querySelectorAll<HTMLElement>('[role="tabpanel"]'));

    expect(tabpanels).toHaveLength(4);
    tabpanels.forEach((tabpanel) => {
      expect(tabpanel).toHaveClass('data-[state=inactive]:hidden');
    });
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
    expect(screen.getByRole('tabpanel', { name: 'Ranking' })).toHaveAttribute('data-state', 'active');

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Evolução' }), { button: 0, ctrlKey: false });

    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
    expect(screen.getByRole('tabpanel', { name: 'Evolução' })).toHaveAttribute('data-state', 'active');
    expect(screen.queryByRole('tabpanel', { name: 'Ranking' })).not.toBeInTheDocument();
  });

  it('usa linguagem operacional nas abas e paineis', () => {
    renderClientesPage();

    expect(screen.getByRole('tab', { name: 'Carteira' })).toBeInTheDocument();
    expect(screen.queryByText(/Insights IA|Analisado por IA|Insights Inteligentes|Inteligencia Artificial/i)).not.toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Carteira' }), { button: 0, ctrlKey: false });
    expect(screen.getByText('Alertas e oportunidades')).toBeInTheDocument();
    expect(screen.queryByText(/Insights IA|Analisado por IA|Insights Inteligentes|Inteligencia Artificial/i)).not.toBeInTheDocument();
  });

  it('mantem contratos responsivos no shell, indicadores, abas e viewport', () => {
    renderClientesPage();

    const compactPage = screen.getByRole('main').querySelector('.comercial-compact-page');
    const indicators = screen.getByLabelText('Indicadores da carteira');
    const tabs = screen.getByRole('tablist');
    const viewport = screen.getByRole('region', { name: 'Ranking completo de clientes' });

    expect(compactPage).toHaveClass('min-w-0', 'max-w-full', 'overflow-x-hidden', 'sm:px-4');
    expect(indicators).toHaveClass('comercial-metric-strip');
    expect(tabs).toHaveClass('min-w-full');
    expect(tabs.parentElement).toHaveClass('overflow-x-auto');
    expect(tabs.closest('.workspace-toolbar')).toContainElement(screen.getByRole('button', { name: 'Expandir filtros' }));
    expect(viewport).toHaveClass('min-w-0', 'max-w-full', 'overflow-auto');
  });

  it('nao apresenta totais nem ranking durante loading ou erro', () => {
    mockClientesData({ clientesPerformance: [], kpis: { qtdClientes: 0 }, isLoading: true });
    const loading = renderClientesPage();

    const status = screen.getByRole('status', { name: 'Carregando clientes' });
    expect(status).toBeInTheDocument();
    expect(screen.queryByText('Carregando clientes...')).not.toBeInTheDocument();
    expect(within(status).getByTestId('loading-indicator')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Clientes' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Estado da carteira de clientes' })).toBeInTheDocument();
    expect(screen.getByRole('main').querySelector('.comercial-compact-page')).toBeInTheDocument();
    expect(screen.queryByLabelText('Indicadores da carteira')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();

    loading.unmount();
    mockClientesData({ clientesPerformance: [], kpis: { qtdClientes: 0 }, isLoading: false, error: new Error('Falha na consulta') });
    renderClientesPage();

    expect(screen.getByText('Erro ao carregar clientes')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Clientes' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Indicadores da carteira')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('prioriza a hidratacao da empresa quando a consulta de clientes esta desabilitada', () => {
    empresaAtivaMock.current = { codEmpresaAtiva: null, isLoading: true };
    mockClientesData({ clientesPerformance: [], kpis: { qtdClientes: 0 }, isLoading: false });

    renderClientesPage();

    expect(screen.getByRole('status', { name: 'Carregando clientes' })).toBeInTheDocument();
    expect(screen.queryByText('Carregando clientes...')).not.toBeInTheDocument();
    expect(screen.queryByText('Nenhum cliente encontrado no período.')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Indicadores da carteira')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('bloqueia a carteira resolvida de transmissao enquanto chevrolet esta pendente', () => {
    const view = renderClientesPage();

    expect(screen.getByRole('table', { name: 'Ranking completo de clientes' })).toHaveTextContent('Oficina Central');

    filialAtivaMock.current = { filialAtiva: 'chevrolet', filialNome: 'Chevrolet' };
    mockClientesData({
      clientesPerformance: [],
      kpis: { qtdClientes: 0 },
      isLoading: true,
      isFetching: true,
    });
    view.rerender(<main aria-label="Modulo comercial"><ClientesPage /></main>);

    expect(screen.getByRole('status', { name: 'Carregando clientes' })).toBeInTheDocument();
    expect(screen.queryByText('Oficina Central')).not.toBeInTheDocument();
    expect(screen.queryByText('Nenhum cliente encontrado no período.')).not.toBeInTheDocument();
  });

  it('preserva a carteira durante refetch e distingue o estado vazio', () => {
    const refetch = renderClientesPage();
    mockClientesData({ isLoading: false, isFetching: true });
    refetch.rerender(
      <main aria-label="Modulo comercial">
        <ClientesPage />
      </main>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Expandir filtros' }));
    const searchButton = screen.getByRole('button', { name: 'Buscar' });
    expect(searchButton).toBeVisible();
    expect(searchButton).toBeDisabled();
    expect(searchButton).toHaveAttribute('aria-busy', 'true');
    expect(within(searchButton).getByTestId('loading-indicator')).toHaveClass('h-4', 'w-4');
    expect(screen.queryByRole('status', { name: 'Atualizando clientes' })).not.toBeInTheDocument();
    expect(screen.queryByText('Carregando clientes...')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Indicadores da carteira')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Ranking completo de clientes' })).toBeInTheDocument();

    refetch.unmount();
    mockClientesData({ clientesPerformance: [], kpis: { qtdClientes: 0 }, isLoading: false, error: null });
    renderClientesPage();

    expect(screen.getByText('Nenhum cliente encontrado no período.')).toBeInTheDocument();
    expect(screen.queryByText('Erro ao carregar clientes')).not.toBeInTheDocument();
  });

  it('preserva o resultado vazio resolvido durante um novo refetch', () => {
    mockClientesData({ clientesPerformance: [], kpis: { qtdClientes: 0 } });
    const { rerender } = render(<ClientesPage />, { wrapper: MemoryRouter });

    expect(screen.getByText('Nenhum cliente encontrado no período.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Expandir filtros' }));

    mockClientesData({
      clientesPerformance: [],
      kpis: { qtdClientes: 0 },
      isLoading: true,
      isFetching: true,
    });
    rerender(<ClientesPage />);

    const searchButton = screen.getByRole('button', { name: 'Buscar' });
    expect(screen.getByText('Nenhum cliente encontrado no período.')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Carregando clientes' })).not.toBeInTheDocument();
    expect(searchButton).toBeDisabled();
    expect(within(searchButton).getByTestId('loading-indicator')).toHaveClass('h-4', 'w-4');
  });

  it('exibe falha de atualizacao com carteira preservada e permite tentar novamente', () => {
    const { rerender } = render(<ClientesPage />, { wrapper: MemoryRouter });
    const table = screen.getByRole('table');
    const indicators = screen.getByLabelText('Indicadores da carteira');
    const values = indicators.textContent;

    mockClientesData({ error: new Error('Falha no refresh') });
    rerender(<ClientesPage />);
    expect(screen.getByRole('status', { name: 'Falha ao atualizar clientes' })).toBeVisible();
    expect(screen.getByRole('table')).toBe(table);
    expect(indicators.textContent).toBe(values);
    expect(within(table).getByText('Oficina Central')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Tentar atualizar clientes novamente' }));
    expect(refetchQueries).toHaveBeenCalledWith({ queryKey: ['comercial', 'raw', '1004'], type: 'active' });

    mockClientesData({ error: new Error('Falha no refresh'), isFetching: true });
    rerender(<ClientesPage />);
    const retryButton = screen.getByRole('button', { name: 'Tentar atualizar clientes novamente' });
    expect(retryButton).toBeDisabled();
    expect(within(retryButton).getByTestId('loading-indicator')).toHaveClass('h-4', 'w-4');
    expect(screen.getByRole('table')).toBe(table);

    mockClientesData();
    rerender(<ClientesPage />);
    expect(screen.queryByRole('status', { name: 'Falha ao atualizar clientes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tentar atualizar clientes novamente' })).not.toBeInTheDocument();
    expect(screen.getByRole('table')).toBe(table);
  });

  it('mantem carteira e distribuicao geografica sem animacoes de entrada', () => {
    renderClientesPage();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Carteira' }), { button: 0, ctrlKey: false });
    expect(screen.getByRole('tabpanel').querySelectorAll('[style*="animation"]')).toHaveLength(0);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Geográfica' }), { button: 0, ctrlKey: false });
    expect(screen.getByRole('tabpanel').querySelectorAll('[style*="animation"]')).toHaveLength(0);
  });

  it('atribui moldura somente aos paineis internos sem aninhar paineis semanticos', async () => {
    renderClientesPage();

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Evolução' }), { button: 0, ctrlKey: false });
    const evolutionViewport = screen.getByRole('region', { name: 'Evolução dos clientes' });
    const evolutionPanel = within(evolutionViewport).getByTestId('enterprise-data-panel');
    expect(evolutionViewport).not.toHaveClass('commercial-chart-frame', 'commercial-detail-panel');
    expect(evolutionPanel).toHaveClass('commercial-chart-frame');
    expectNoNestedCommercialPanels(evolutionViewport);

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Carteira' }), { button: 0, ctrlKey: false });
    const portfolioViewport = screen.getByRole('region', { name: 'Alertas e oportunidades da carteira' });
    const portfolioPanels = within(portfolioViewport).getAllByTestId('enterprise-data-panel');
    expect(portfolioViewport).not.toHaveClass('commercial-chart-frame', 'commercial-detail-panel');
    portfolioPanels.forEach((panel) => expect(panel).toHaveClass('commercial-detail-panel'));
    expectNoNestedCommercialPanels(portfolioViewport);

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Geográfica' }), { button: 0, ctrlKey: false });
    const geographicViewport = await screen.findByRole('region', { name: 'Distribuição geográfica dos clientes' }, { timeout: 5000 });
    const geographicPanel = within(geographicViewport).getByRole('region', { name: 'Ranking' });
    expect(geographicViewport).not.toHaveClass('commercial-chart-frame', 'commercial-detail-panel');
    expect(geographicPanel).toHaveClass('geo-panel--ranking');
    expectNoNestedCommercialPanels(geographicViewport);
  });

  it('abre a análise gerencial na subaba Geográfica mesmo sem movimento na carteira', async () => {
    authMock.isGerencial = true;
    mockClientesData({ clientesPerformance: [], kpis: { qtdClientes: 0 } });
    renderClientesPage('/comercial/clientes?aba=geografica');

    const panel = screen.getByRole('tabpanel', { name: 'Geográfica' });
    expect(panel).toContainElement(await screen.findByText('Painel geográfico gerencial'));
    expect(vi.mocked(useComercialData).mock.calls.at(-1)?.[1]).toEqual({ enabled: false, consultarDevolucoes: false });
    expect(screen.queryByRole('searchbox', { name: 'Buscar clientes' })).not.toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Ranking' }), { button: 0, ctrlKey: false });
    expect(screen.getByLabelText('URL da subaba')).toBeEmptyDOMElement();
    expect(screen.getByText('Nenhum cliente encontrado no período.')).toBeVisible();
    expect(vi.mocked(useComercialData).mock.calls.at(-1)?.[1]).toEqual({ enabled: true, consultarDevolucoes: false });
  });

  it('carrega a carteira quando a fonte gerencial está indisponível', async () => {
    authMock.isGerencial = true;
    geografiaMock.indisponivel = true;
    renderClientesPage('/comercial/clientes?aba=geografica');

    expect(await screen.findByRole('region', { name: 'Distribuição geográfica dos clientes' })).toBeVisible();
    expect(vi.mocked(useComercialData).mock.calls[0][1]).toEqual({ enabled: false, consultarDevolucoes: false });
    expect(vi.mocked(useComercialData).mock.calls.map(([, opcoes]) => opcoes)).toContainEqual({
      enabled: true, consultarDevolucoes: false,
    });
  });

  it('mostra a distribuição comercial na subaba sem abrir o painel gerencial para outros perfis', async () => {
    renderClientesPage('/comercial/clientes?origem=dashboard');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Geográfica' }), { button: 0, ctrlKey: false });
    const panel = screen.getByRole('tabpanel', { name: 'Geográfica' });
    expect(panel).toContainElement(await screen.findByRole('region', { name: 'Distribuição geográfica dos clientes' }));
    expect(within(panel).queryByRole('heading', { name: 'Inteligência geográfica' })).not.toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'Evolução' })).toBeVisible();
    expect(within(panel).getByRole('heading', { name: 'Oportunidades' })).toBeVisible();
    const filtrosSlot = screen.getByTestId('geografia-filtros-slot');
    expect(screen.getByRole('tablist').closest('.workspace-toolbar')).toContainElement(filtrosSlot);
    expect(within(filtrosSlot).getByRole('button', { name: 'Expandir filtros' })).toBeVisible();
    expect(within(panel).queryByText(/Exibindo os dados do Comercial/)).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Atualizar consulta detalhada' })).not.toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: 'UF' }));
    expect(within(panel).getByText('SP')).toBeVisible();
    expect(within(panel).queryByText('Painel geográfico gerencial')).not.toBeInTheDocument();
    expect(screen.getByLabelText('URL da subaba')).toHaveTextContent('?origem=dashboard&aba=geografica');
    const sp = within(panel).getByRole('button', { name: /^\d+ SP / });
    fireEvent.click(sp, { detail: 0 });
    expect(within(panel).getByRole('button', { name: 'Remover SP' })).toBeVisible();
    fireEvent.doubleClick(sp);
    expect(await screen.findByRole('dialog', { name: 'SP' })).toHaveTextContent('Oficina Central');
    expect(screen.getByRole('dialog', { name: 'SP' })).not.toHaveTextContent('Cliente Ranking');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  });

  it('aplica filtros pendentes somente ao buscar e restaura o periodo inicial ao limpar', () => {
    renderClientesPage();
    const currentYear = String(new Date().getFullYear());
    const initialFilters = vi.mocked(useComercialData).mock.calls.at(-1)?.[0];

    fireEvent.click(screen.getByRole('button', { name: 'Próxima página' }));
    expect(screen.getByText('51–60 de 60')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Expandir filtros' }));
    const yearField = screen.getByText('Ano').parentElement;
    expect(yearField).not.toBeNull();

    const yearTrigger = within(yearField as HTMLElement).getByRole('button', { name: currentYear });
    fireEvent.click(yearTrigger);

    const yearOptionsId = yearTrigger.getAttribute('aria-controls');
    expect(yearOptionsId).toBeTruthy();
    const yearOptions = document.getElementById(yearOptionsId as string);
    expect(yearOptions).not.toBeNull();

    fireEvent.click(within(yearOptions as HTMLElement).getByRole('button', { name: currentYear }));
    fireEvent.click(within(yearOptions as HTMLElement).getByRole('button', { name: '2025' }));

    expect(yearTrigger).toHaveTextContent('2025');
    expect(vi.mocked(useComercialData).mock.calls.at(-1)?.[0]).toEqual(initialFilters);

    fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));
    expect(vi.mocked(useComercialData).mock.calls.at(-1)?.[0]).toMatchObject({ anos: ['2025'] });
    expect(screen.getByText('1–50 de 60')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Próxima página' }));
    expect(screen.getByText('51–60 de 60')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Expandir filtros' }));
    fireEvent.click(screen.getByRole('button', { name: 'Limpar' }));
    expect(within(screen.getByRole('dialog', { name: 'Filtros comerciais' })).getByRole('button', { name: currentYear })).toBeVisible();
    expect(vi.mocked(useComercialData).mock.calls.at(-1)?.[0]).toEqual(initialFilters);
    expect(screen.getByText('1–50 de 60')).toBeInTheDocument();
  }, 15_000);
});
