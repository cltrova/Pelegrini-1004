import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import GeografiaGerencialPage from './GeografiaGerencialPage';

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

function renderGeography(response: Response) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <GeografiaGerencialPage unavailable={() => <p>Distribuição do Comercial</p>} />
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('Geografia gerencial no Comercial', () => {
  it.each([200, 405, 503])('abre a distribuição de Clientes quando a API retorna HTML (%s)', async (status) => {
    renderGeography(new Response('<!doctype html>', { status, headers: { 'Content-Type': 'text/html' } }));
    expect(await screen.findByText('Distribuição do Comercial')).toBeVisible();
  });

  it('mantém o bloqueio da API quando o perfil não tem acesso', async () => {
    renderGeography(new Response('<!doctype html>', { status: 403, headers: { 'Content-Type': 'text/html' } }));
    expect(await screen.findByText('Seu perfil não tem acesso a esta consulta de Geografia.')).toBeVisible();
    expect(screen.queryByText('Distribuição do Comercial')).not.toBeInTheDocument();
  });
});
