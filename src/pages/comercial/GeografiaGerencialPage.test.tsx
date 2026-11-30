import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import GeografiaGerencialPage from './GeografiaGerencialPage';
import { TooltipProvider } from '@/components/ui/tooltip';

vi.mock('@/pages/visitas/portalSession', () => ({ tokenPortal: async () => 'sessao-teste' }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'gestor' }, canAccessRoute: () => true }),
}));
vi.mock('@/hooks/useEmpresaAtiva', () => ({
  useEmpresaAtiva: () => ({ empresa: null, codEmpresaAtiva: '10041', isLoading: false }),
}));
vi.mock('@/contexts/FilialSelecionadaContext', () => ({
  useFilialSelecionada: () => ({ filialAtiva: 'chevrolet' }),
}));
vi.mock('@/components/comercial/geografia/GeoMap', () => ({ GeoMap: () => <div>Mapa</div> }));

function renderGeography(fetcher: typeof fetch) {
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <GeografiaGerencialPage unavailable={() => <p>Distribuição do Comercial</p>} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('Geografia gerencial no Comercial', () => {
  it.each([200, 405, 503])('abre a distribuição de Clientes quando a API retorna HTML (%s)', async (status) => {
    renderGeography(async () => new Response('<!doctype html>', { status, headers: { 'Content-Type': 'text/html' } }));
    expect(await screen.findByText('Distribuição do Comercial')).toBeVisible();
  });

  it('mantém o bloqueio da API quando o perfil não tem acesso', async () => {
    renderGeography(async () => new Response('<!doctype html>', { status: 403, headers: { 'Content-Type': 'text/html' } }));
    expect(await screen.findByText('Seu perfil não tem acesso a esta consulta de Geografia.')).toBeVisible();
    expect(screen.queryByText('Distribuição do Comercial')).not.toBeInTheDocument();
  });

  it('mantém outras regiões selecionáveis no ranking enquanto recalcula os totais fiscais', async () => {
    const locais = [{ key: 'Sudeste', label: 'Sudeste', value: 400 }, { key: 'Sul', label: 'Sul', value: 300 }];
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith('/serie')) return Response.json({ points: [] });
      const { filters } = JSON.parse(String(init?.body)) as { filters: { regions: string[] } };
      const locations = locais.filter(item => !filters.regions.length || filters.regions.includes(item.key));
      return Response.json({
        kpis: { venda: locations.reduce((value, item) => value + item.value, 0) },
        coverage: 'complete', locations, mapCoverage: { all: true, keys: [] },
        neverBilled: [], opportunities: { declines: [] }, unknownReturns: 0,
      });
    });
    renderGeography(fetcher);
    const ranking = await screen.findByRole('region', { name: 'Ranking' });
    const sudeste = within(ranking).getByRole('button', { name: /^1 Sudeste/ });
    const sul = within(ranking).getByRole('button', { name: /^2 Sul/ });
    fireEvent.keyDown(sudeste, { key: 'Enter' });
    const totals = await screen.findByRole('region', { name: 'Indicadores do recorte' });
    expect(totals).toHaveTextContent(/400,00/);
    expect(sul).toBeVisible();
    fireEvent.keyDown(sul, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(screen.getByRole('region', { name: 'Indicadores do recorte' })).toHaveTextContent(/700,00/));
    expect(sudeste).toHaveAttribute('aria-pressed', 'true');
    expect(sul).toHaveAttribute('aria-pressed', 'true');
  });
});
