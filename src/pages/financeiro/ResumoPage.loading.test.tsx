import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import ResumoPage from './ResumoPage';

const state = vi.hoisted(() => ({
  isLoading: false, isFetching: false, ativo: false, hasSearched: true, filial: 'chevrolet', consulta: vi.fn(),
  assinaturas: 0,
}));

vi.mock('@/hooks/useResumoData', () => ({
  useResumoComputed: (...args: unknown[]) => {
    state.consulta(...args);
    return {
      duplicatas: [], pedidos: [], kpis: {}, clientesAnalytics: [], aging: [], projecao: [], pdd: {},
      alertas: [], filtradas: [], empresasDisponiveis: [], funil: [],
      isLoading: state.isLoading, isFetching: state.isFetching, error: null, offlineError: null,
      hasSource: true, refetch: vi.fn(),
    };
  },
}));

vi.mock('@/contexts/FinanceiroSearchContext', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/contexts/FinanceiroSearchContext')>(),
  useFinanceiroSearch: () => ({ hasSearched: state.hasSearched,
    markSearched: () => { state.hasSearched = true; }, resetSearch: vi.fn() }),
}));
vi.mock('@/hooks/useEmpresaAtiva', () => ({ useEmpresaAtiva: () => ({
  empresa: state.ativo ? { cod_empresa_bi: '1004', modulo_resumo: true } : null,
  usuarioId: state.ativo ? 'gestor' : undefined,
}) }));
vi.mock('@/contexts/FilialSelecionadaContext', () => ({ useFilialSelecionada: () => ({ filialAtiva: state.filial }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  auth: { getSession: async () => ({ data: { session: { user: { id: 'gestor' }, access_token: 'sessao' } } }) },
} }));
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
vi.mock('@/components/enterprise', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/enterprise')>(),
  EnterpriseBadge: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  EnterprisePageHeader: ({ actions }: { actions: React.ReactNode }) => <header>{actions}</header>,
}));

describe('ResumoPage loading action footprint', () => {
  const client = new QueryClient();
  const page = () => <QueryClientProvider client={client}><ResumoPage /></QueryClientProvider>;
  beforeEach(() => {
    state.isLoading = false;
    state.isFetching = false;
    state.ativo = false;
    state.hasSearched = true;
    state.filial = 'chevrolet';
    vi.stubGlobal('matchMedia', () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  });
  afterEach(() => { client.clear(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('keeps cached content mounted and marks only Atualizar busy during refetch', () => {
    const view = render(page());
    const idleButton = screen.getByRole('button', { name: 'Atualizar' });
    expect(idleButton).toHaveClass('h-9', 'w-9');
    expect(idleButton.querySelector('svg')).toHaveClass('size-4');
    expect(document.querySelector('.financial-metric-strip')).toBeInTheDocument();

    state.isFetching = true;
    view.rerender(page());

    const busyButton = screen.getByRole('button', { name: 'Atualizar' });
    expect(busyButton).toBeDisabled();
    expect(busyButton).toHaveAttribute('aria-busy', 'true');
    expect(within(busyButton).getByTestId('loading-indicator')).toHaveClass('h-4', 'w-4');
    expect(screen.queryByRole('status', { name: 'Carregando resumo financeiro' })).not.toBeInTheDocument();
    expect(document.querySelector('.financial-metric-strip')).toBeInTheDocument();
  });

  it('keeps all six tabs inside a separate scroll rail and opens the last panel by keyboard', () => {
    render(page());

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

  it('abre o diagnóstico preparado da casa selecionada sem consultar a fonte anterior', async () => {
    state.ativo = true;
    vi.stubEnv('VITE_RESUMO_DETALHES_PREPARADOS', 'true');
    const fetcher = vi.fn().mockResolvedValue(Response.json({ cod_empresa_bi: '10041', filiais: [2, 3],
      hoje: '2026-12-02', itens: [], totais: { titulos: 10, saldo_aberto_centavos: 100, recebido_centavos: 0,
        pedidos_abertos: 0, pedidos_centavos: 0 }, diagnostico: { kpis: { totalAberto: 1 }, pdd: { porFaixa: [] },
        clientes: [], aging: [], projecao: [], alertas: [], funil: [], anos: ['2008', '2026'] },
    }, { headers: { 'X-Data-As-Of': new Date().toISOString(), 'X-Data-Version': 'v1' } }));
    vi.stubGlobal('fetch', fetcher);
    render(page());
    expect(await screen.findByRole('tabpanel', { name: 'Diagnóstico' })).toBeInTheDocument();
    expect(document.querySelector('.financial-metric-strip')).toBeInTheDocument();
    expect(state.consulta).toHaveBeenLastCalledWith(expect.any(Object), false);
    expect(fetcher).toHaveBeenCalledWith('/api/financeiro/preparado/resumo?cod_empresa_bi=10041&visao=diagnostico&limit=1',
      expect.objectContaining({ headers: { Authorization: 'Bearer sessao' } }));
  });

  it.each([
    ['transmissao', '1004', [1], '1004'],
    ['chevrolet', '10041', [2, 3], 'true'],
  ])('abre Faturado a Receber em %s na réplica de títulos e sem Buscar', async (filial, empresa, filiais, configuracao) => {
    state.ativo = true;
    state.hasSearched = false;
    state.filial = filial;
    vi.stubEnv('VITE_RESUMO_TITULOS_PREPARADOS', configuracao);
    const fetcher = vi.fn().mockResolvedValue(Response.json({ cod_empresa_bi: empresa, filiais,
      hoje: '2026-12-02', itens: [], totais: { titulos: 10, saldo_aberto_centavos: 100, recebido_centavos: 50 },
    }, { headers: { 'X-Data-As-Of': new Date().toISOString(), 'X-Data-Version': 'CT' } }));
    vi.stubGlobal('fetch', fetcher);
    render(page());

    fireEvent.keyDown(screen.getByRole('tab', { name: 'Faturado a Receber' }), { key: 'Enter' });
    expect(await screen.findByRole('tabpanel', { name: 'Faturado a Receber' })).toBeInTheDocument();
    expect(state.consulta).toHaveBeenLastCalledWith(expect.any(Object), false);
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith(expect.stringContaining(`cod_empresa_bi=${empresa}&visao=titulos`),
      expect.objectContaining({ headers: { Authorization: 'Bearer sessao' } })));
    expect(await screen.findByText(/10 duplicatas/)).toBeVisible();
  });
});
