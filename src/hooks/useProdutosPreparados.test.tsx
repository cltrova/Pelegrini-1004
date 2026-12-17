import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { dadosProdutosAtuais, useProdutosPreparados } from './useProdutosPreparados';

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'gestor' } }),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({
    data: { session: { user: { id: 'gestor' }, access_token: 'sessao' } },
  }) } },
}));

afterEach(() => vi.unstubAllGlobals());

it.each([120, 330, 610])('verifica o limite do painel de Produtos com dados de %s segundos', async idade => {
  const origem = new Date(Date.now() - idade * 1000).toISOString();
  const versao = 'comprovada';
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    origem, versao, porMarca: [{ marca: 'Marca' }],
  }), { headers: { 'X-Data-As-Of': origem, 'X-Data-Version': versao } })));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, unmount } = renderHook(() => useProdutosPreparados({
    empresa: '10041', filtros: {}, aba: 'marcas', busca: '', marca: null, tipo: 'receitas',
    pagina: 0, abrirFiltros: false, codigoDetalhe: null, paginaRanking: 0, buscaRanking: '',
  }), { wrapper });

  await waitFor(() => expect(result.current.carregando).toBe(false));
  if (idade < 600) {
    expect(result.current.visao).toMatchObject({ origem, versao });
    expect(result.current.erro).toBeNull();
  } else {
    expect(result.current.visao).toBeUndefined();
    expect(result.current.erro).toBeInstanceOf(Error);
  }
  expect(dadosProdutosAtuais(origem)).toBe(false);
  unmount();
  client.clear();
});
