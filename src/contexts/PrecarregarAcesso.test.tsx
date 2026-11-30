import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { PrecarregarAcesso } from '@/App';
import { AuthProvider, useAuth } from './AuthContext';
import { EmpresaSelecionadaProvider } from './EmpresaSelecionadaContext';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: mocks.from,
    auth: { getSession: mocks.getSession, onAuthStateChange: mocks.onAuthStateChange },
  },
}));
vi.mock('@/config/supabase', () => ({ isSupabaseConfigured: () => true }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it('inicia permissoes e empresa durante a leitura do perfil, mantendo o acesso bloqueado ate concluir', async () => {
  vi.stubEnv('VITE_LOCAL_PREVIEW', 'false');
  localStorage.clear();
  let concluirPerfil!: (result: { data: { cod_empresa_bi: string }; error: null }) => void;
  const perfil = new Promise<Parameters<typeof concluirPerfil>[0]>((resolve) => { concluirPerfil = resolve; });
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'usuario-teste' } } } });
  mocks.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  mocks.from.mockImplementation((table: string) => ({
    select: () => ({
      eq: () => table === 'user_roles'
        ? Promise.resolve({ data: [{ role: 'gerencial' }], error: null })
        : { maybeSingle: () => table === 'profiles'
          ? perfil
          : Promise.resolve({ data: {}, error: null }) },
    }),
  }));

  function Guard() {
    const { isLoading } = useAuth();
    return <span>{isLoading ? 'Aguardando autenticacao' : 'Conteudo autorizado'}</span>;
  }

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><AuthProvider><EmpresaSelecionadaProvider>
    <PrecarregarAcesso /><Guard />
  </EmpresaSelecionadaProvider></AuthProvider></QueryClientProvider>);

  await waitFor(() => {
    expect(mocks.from).toHaveBeenCalledWith('user_module_permissions');
    expect(mocks.from).toHaveBeenCalledWith('empresas');
  });
  expect(screen.getByText('Aguardando autenticacao')).toBeVisible();
  expect(screen.queryByText('Conteudo autorizado')).not.toBeInTheDocument();
  concluirPerfil({ data: { cod_empresa_bi: '1004' }, error: null });
  expect(await screen.findByText('Conteudo autorizado')).toBeVisible();
});

it('nao consulta permissoes nem empresa sem sessao', async () => {
  vi.stubEnv('VITE_LOCAL_PREVIEW', 'false');
  mocks.getSession.mockResolvedValue({ data: { session: null } });
  mocks.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  function Guard() {
    const { isLoading } = useAuth();
    return <span>{isLoading ? 'Carregando' : 'Sem sessao'}</span>;
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><AuthProvider><EmpresaSelecionadaProvider>
    <PrecarregarAcesso /><Guard />
  </EmpresaSelecionadaProvider></AuthProvider></QueryClientProvider>);
  expect(await screen.findByText('Sem sessao')).toBeVisible();
  expect(mocks.from).not.toHaveBeenCalled();
});
