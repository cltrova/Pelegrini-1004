import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FinanceiroSearchProvider } from '@/contexts/FinanceiroSearchContext';
import DrePage from './DrePage';
import SaldoAVencerPage from './SaldoAVencerPage';
import VariacaoPage from './VariacaoPage';

const { state, refetch } = vi.hoisted(() => ({ state: { withDreRecords: false }, refetch: vi.fn() }));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('@/contexts/FilialSelecionadaContext', () => ({ useFilialSelecionada: () => ({ filialAtiva: null }) }));
vi.mock('@/hooks/useEmpresaAtiva', () => ({ useEmpresaAtiva: () => ({ empresa: null, codEmpresaAtiva: '1004' }) }));
vi.mock('@/hooks/useDreData', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/hooks/useDreData')>();
  const records = [{
    empresa: 'Filial', ano_mes: '2025-01', nivel: 1, codigo: '1',
    descricao: 'Vendas', grupo: 'Receitas', valor: 100, ordem: 1,
  }];
  return {
    ...real,
    useDreData: () => ({ data: state.withDreRecords ? records : undefined, isLoading: false, isError: false, refetch }),
  };
});
vi.mock('@/hooks/useDreExpenseAccountConfig', () => ({ useDreExpenseAccountConfig: () => ({}) }));
vi.mock('@/hooks/useDfcLineConfig', () => ({ useDfcLineConfig: () => ({ config: [] }) }));
vi.mock('@/hooks/useVariacaoData', () => ({
  DEFAULT_GRUPOS_ATIVOS_OPERACIONAIS: [],
  useDFCCrossYear: () => ({
    dfc: { linhas: [] },
    filterOptions: { anos: ['2025'], empresas: [] },
    isLoading: false,
    isError: false,
    refetch,
  }),
  useFluxoCaixaDashboard: () => ({ grupos: [] }),
  useVariacaoData: () => ({}),
}));
vi.mock('@/hooks/usePedidosSaldoAVencer', () => {
  const data = [{
    CodEmpresa_bi: '1004', Empresa: 'Filial', Tipo: 'RECEBER', Origem: 'A RECEBER',
    CodCliente: '13', Cliente: 'Comércio Silva', CodDuplicata: '123-1',
    DataVencimento: '2099-12-01', ValorDuplicata: 100, SaldoAberto: 100,
  }];
  return { usePedidosSaldoAVencer: () => ({ data, isLoading: false, isFetching: false, refetch }) };
});

const pages = [
  { title: 'DRE', path: '/financeiro/dre', Page: DrePage },
  { title: 'Variação', path: '/financeiro/variacao', Page: VariacaoPage },
];

function renderRoute({ path, Page }: { path: string; Page: typeof DrePage }, width: number) {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767px)' && width < 768,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));

  return render(
    <MemoryRouter initialEntries={[path]}>
      <FinanceiroSearchProvider>
        <div data-module-shell="financeiro"><Page /></div>
      </FinanceiroSearchProvider>
    </MemoryRouter>,
  );
}

describe('Financeiro layouts at the mobile breakpoint', () => {
  beforeEach(() => {
    refetch.mockClear();
    state.withDreRecords = false;
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(pages)('$title styles the rendered mobile rail and keeps filters and refresh usable', async (route) => {
    renderRoute(route, 767);

    const heading = screen.getByRole('heading', { name: route.title, level: 1 });
    const workspace = heading.closest('.financial-workspace');
    expect(workspace).toHaveClass('financial-mobile-workspace', 'min-h-0', 'flex-1');

    const filter = screen.getByRole('button', { name: 'Abrir filtros' });
    const header = filter.closest('.safe-area-top');
    expect(header).toHaveClass('financial-mobile-header');
    expect(header?.parentElement).toBe(workspace);
    expect(screen.getByRole('navigation').parentElement).toBe(workspace);

    const refresh = screen.getByRole('button', { name: 'Atualizar dados' });
    expect(header).toContainElement(refresh);
    expect(within(filter.closest('.workspace-toolbar') as HTMLElement).getAllByRole('button')).toEqual([refresh, filter]);
    fireEvent.click(refresh);
    expect(refetch).toHaveBeenCalledOnce();
    fireEvent.click(filter);
    expect(await screen.findByRole('dialog', { name: 'Filtros' })).toBeInTheDocument();
  });

  it.each(pages)('$title uses the desktop layout starting at 768px', (route) => {
    renderRoute(route, 768);

    const heading = screen.getByRole('heading', { name: route.title, level: 1 });
    expect(heading.closest('.financial-workspace')).not.toHaveClass('financial-mobile-workspace');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    const filter = screen.getByRole('button', { name: 'Abrir filtros' });
    fireEvent.click(filter);
    expect(screen.getByRole('dialog', { name: /Filtros/ })).toBeInTheDocument();
  });

  it('selects the mobile Dashboard tab by keyboard and keeps its panel tied to the trigger', () => {
    renderRoute(pages[1], 360);

    const tablist = screen.getByRole('tablist', { name: 'Visões da variação' });
    const demonstracao = within(tablist).getByRole('tab', { name: 'Demonstração' });
    const dashboard = within(tablist).getByRole('tab', { name: 'Dashboard' });
    expect(demonstracao).toHaveAttribute('aria-selected', 'true');
    expect(tablist.closest('.workspace-toolbar')).toContainElement(screen.getByRole('button', { name: 'Abrir filtros' }));
    expect(within(tablist).getAllByRole('tab')).toHaveLength(2);

    fireEvent.keyDown(dashboard, { key: 'Enter' });

    const panel = screen.getByRole('tabpanel', { name: 'Dashboard' });
    expect(dashboard).toHaveAttribute('aria-selected', 'true');
    expect(dashboard).toHaveAttribute('aria-controls', panel.id);
    expect(panel).toHaveClass('financial-data-viewport');
  });

  it('keeps the DRE mobile tabs above the results and in the filter toolbar after searching', async () => {
    state.withDreRecords = true;
    renderRoute(pages[0], 360);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir filtros' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Filtros' })).getByRole('button', { name: 'Buscar' }));

    await screen.findByRole('tabpanel', { name: 'Resumo' }, { timeout: 10_000 });
    const detailTab = screen.getByRole('tab', { name: 'Detalhe' });
    expect(detailTab.closest('.workspace-toolbar')).toContainElement(screen.getByRole('button', { name: 'Abrir filtros' }));
    fireEvent.keyDown(detailTab, { key: 'Enter' });
    expect(screen.getByRole('tabpanel', { name: 'Detalhe' })).toHaveTextContent('Demonstrativo de Resultado');
  }, 15_000);

  it.each([360, 1024])('keeps the active Saldo a Vencer export next to the filter at %dpx', (width) => {
    renderRoute({ path: '/financeiro/saldo-a-vencer', Page: SaldoAVencerPage }, width);
    const filter = screen.getByRole('button', { name: 'Abrir filtros' });
    const toolbar = within(filter.closest('.workspace-toolbar') as HTMLElement);
    expect(toolbar.getAllByRole('button')).toEqual([
      toolbar.getByRole('button', { name: 'Exportar ranking de clientes em Excel' }),
      filter,
    ]);

    fireEvent.click(screen.getByText('Comércio Silva'));
    expect(toolbar.getAllByRole('button')).toEqual([
      toolbar.getByRole('button', { name: 'Exportar parcelas da carteira em Excel' }),
      filter,
    ]);
    fireEvent.click(filter);
    expect(within(screen.getByRole('dialog', { name: 'Filtros' })).getByRole('button', { name: 'Buscar' })).toBeInTheDocument();
  });
});
