import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ResumoPage from './ResumoPage';

const state = vi.hoisted(() => ({ isLoading: false, isFetching: false, assinaturas: 0 }));

vi.mock('@/hooks/useResumoData', () => ({
  useResumoComputed: () => ({
    duplicatas: [],
    pedidos: [],
    kpis: {},
    clientesAnalytics: [],
    aging: [],
    projecao: [],
    pdd: {},
    alertas: [],
    filtradas: [],
    empresasDisponiveis: [],
    funil: [],
    isLoading: state.isLoading,
    isFetching: state.isFetching,
    error: null,
    offlineError: null,
    hasSource: true,
    refetch: vi.fn(),
  }),
}));

vi.mock('@/contexts/FinanceiroSearchContext', () => ({
  useFinanceiroSearch: () => ({ hasSearched: true, markSearched: vi.fn(), resetSearch: vi.fn() }),
}));
vi.mock('@/hooks/useEmpresaAtiva', () => ({ useEmpresaAtiva: () => ({ empresa: null }) }));
vi.mock('@/hooks/useCobrancaIntervencoes', async () => {
  const { useEffect } = await import('react');
  return { useCobrancaIntervencoes: () => {
    useEffect(() => {
      state.assinaturas++;
      return () => { state.assinaturas--; };
    }, []);
    return { pendentes: [], intervencoes: [], respond: { isPending: false } };
  } };
});
vi.mock('@/components/resumo/ResumoVitalsKPIs', () => ({ ResumoVitalsKPIs: () => <div /> }));
vi.mock('@/components/resumo/FunilCarteiraBar', () => ({ FunilCarteiraBar: () => <div /> }));
vi.mock('@/components/resumo/ProjecaoRecebimentosChart', () => ({ ProjecaoRecebimentosChart: () => <div /> }));
vi.mock('@/components/resumo/AgingDetalhado', () => ({ AgingDetalhado: () => <div /> }));
vi.mock('@/components/resumo/TopRiscoTable', () => ({ TopRiscoTable: () => <div /> }));
vi.mock('@/components/resumo/PDDBreakdown', () => ({ PDDBreakdown: () => <div /> }));
vi.mock('@/components/resumo/ResumoFiltersBar', () => ({ ResumoFiltersBar: () => <div /> }));
vi.mock('@/components/enterprise', () => ({
  EnterpriseBadge: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  EnterprisePageHeader: ({ actions }: { actions: React.ReactNode }) => <header>{actions}</header>,
}));

describe('ResumoPage loading action footprint', () => {
  beforeEach(() => {
    state.isLoading = false;
    state.isFetching = false;
    vi.stubGlobal('matchMedia', () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps cached content mounted and marks only Atualizar busy during refetch', () => {
    const view = render(<ResumoPage />);
    const idleButton = screen.getByRole('button', { name: 'Atualizar' });
    expect(idleButton).toHaveClass('h-9', 'w-9');
    expect(idleButton.querySelector('svg')).toHaveClass('size-4');
    expect(document.querySelector('.financial-metric-strip')).toBeInTheDocument();

    state.isFetching = true;
    view.rerender(<ResumoPage />);

    const busyButton = screen.getByRole('button', { name: 'Atualizar' });
    expect(busyButton).toBeDisabled();
    expect(busyButton).toHaveAttribute('aria-busy', 'true');
    expect(within(busyButton).getByTestId('loading-indicator')).toHaveClass('h-4', 'w-4');
    expect(screen.queryByRole('status', { name: 'Carregando resumo financeiro' })).not.toBeInTheDocument();
    expect(document.querySelector('.financial-metric-strip')).toBeInTheDocument();
  });

  it('keeps all six tabs inside a separate scroll rail and opens the last panel by keyboard', () => {
    render(<ResumoPage />);

    const tablist = screen.getByRole('tablist', { name: 'Visões do resumo financeiro' });
    expect(within(tablist).getAllByRole('tab')).toHaveLength(6);
    const rail = tablist.closest('.financial-tab-viewport');
    expect(rail).toBeInTheDocument();
    const toolbar = tablist.closest('.workspace-toolbar');
    const actions = within(toolbar as HTMLElement).getAllByRole('button');
    expect(actions).toEqual([
      screen.getByRole('button', { name: 'Atualizar' }),
      screen.getByRole('button', { name: 'Abrir filtros' }),
    ]);

    const lastTab = within(tablist).getByRole('tab', { name: /Acompanhamento/ });
    fireEvent.keyDown(lastTab, { key: 'Enter' });
    expect(lastTab).toHaveAttribute('aria-selected', 'true');
    const panel = screen.getByRole('tabpanel', { name: /Acompanhamento/ });
    expect(panel).toHaveClass('financial-data-viewport');
    expect(rail).not.toContainElement(panel);
    expect(within(panel).getByText(/Nenhuma solicitação no momento/)).toBeVisible();
    expect(state.assinaturas).toBe(1);
  });
});
