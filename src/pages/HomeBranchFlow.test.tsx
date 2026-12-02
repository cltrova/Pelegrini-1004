import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import HomePage from './HomePage';
import HomeMobilePage from './HomeMobilePage';

const testState = vi.hoisted(() => ({
  isAuthenticated: true,
  isVendedor: false,
  canAccessSettings: true,
  isMaster: false,
  isMobile: false,
  filialAtiva: null as string | null,
  profile: { filiais_permitidas: ['transmissao', 'chevrolet'], filial_id: null },
  permissions: {
    modulo_dre: true,
    modulo_variacao: true,
    modulo_comercial: true,
    modulo_assistente_ia: true,
    modulo_whatsapp: true,
    modulo_operacional: true,
    modulo_resumo: true,
  },
  empresaModules: new Set(['whatsapp', 'comercial', 'operacional', 'financeiro', 'resumo', 'dre', 'variacao']),
  userModules: new Set(['whatsapp', 'comercial', 'operacional', 'financeiro', 'resumo', 'dre', 'variacao']),
  setFilialAtivaForEmpresa: vi.fn(),
  setEmpresaSelecionada: vi.fn(),
  setTheme: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    isAuthenticated: testState.isAuthenticated,
    isVendedor: testState.isVendedor,
    canAccessSettings: testState.canAccessSettings,
    isMaster: testState.isMaster,
    codEmpresa: '1004',
    user: { id: 'user-1', email: 'user@example.com' },
    profile: testState.profile,
    logout: vi.fn(),
  }),
}));

vi.mock('@/contexts/FilialSelecionadaContext', () => ({
  useFilialSelecionada: () => ({
    filialAtiva: testState.filialAtiva,
    setFilialAtivaForEmpresa: testState.setFilialAtivaForEmpresa,
  }),
}));

vi.mock('@/contexts/EmpresaSelecionadaContext', () => ({
  useEmpresaSelecionada: () => ({ setEmpresaSelecionada: testState.setEmpresaSelecionada }),
}));

vi.mock('@/hooks/useEmpresaConfig', () => ({
  useEmpresaConfig: () => ({
    isMaster: testState.isMaster,
    hasModulo: (moduleKey: string) => testState.empresaModules.has(moduleKey),
  }),
}));

vi.mock('@/hooks/useUserModulePermissions', () => ({
  useUserModulePermissions: () => ({
    permissions: testState.permissions,
    hasUserModuleAccess: (moduleKey: string) => testState.userModules.has(moduleKey),
  }),
}));

vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => testState.isMobile }));
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'dark', setTheme: testState.setTheme }) }));
vi.mock('@/components/auth/LoginDialog', () => ({ LoginDialog: () => null }));

function RouteDestination() {
  const location = useLocation();
  return <p>Destination: {location.pathname}</p>;
}

function renderHome(component: React.ReactElement) {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={component} />
        <Route path="*" element={<RouteDestination />} />
      </Routes>
    </MemoryRouter>,
  );
}

function expectDestination(path: string) {
  expect(screen.getByText(`Destination: ${path}`)).toBeInTheDocument();
}

function chooseCasaDaTransmissao() {
  fireEvent.click(screen.getByRole('button', { name: /Casa da Transmissão/i }));
}

describe('Home branch flow', () => {
  beforeEach(() => {
    testState.isAuthenticated = true;
    testState.isVendedor = false;
    testState.canAccessSettings = true;
    testState.isMaster = false;
    testState.isMobile = false;
    testState.filialAtiva = null;
    testState.permissions.modulo_resumo = true;
    testState.permissions.modulo_dre = true;
    testState.permissions.modulo_variacao = true;
    testState.empresaModules = new Set(['whatsapp', 'comercial', 'operacional', 'financeiro', 'resumo', 'dre', 'variacao']);
    testState.userModules = new Set(['whatsapp', 'comercial', 'operacional', 'financeiro', 'resumo', 'dre', 'variacao']);
    testState.setFilialAtivaForEmpresa.mockClear();
    testState.setEmpresaSelecionada.mockClear();
  });

  afterEach(() => vi.clearAllMocks());

  it('opens the modules directly when a branch is already active', () => {
    testState.filialAtiva = 'chevrolet';
    renderHome(<HomePage />);

    expect(screen.getByRole('heading', { name: 'Módulos' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Casa do Chevrolet' })).toHaveAttribute('src', '/brand/casa-chevrolet-wordmark.png');
    expect(screen.queryByText(/Filial selecionada/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Escolha a filial' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Comercial/i })).toBeInTheDocument();
  });

  it('shows E-Commerce for Chevrolet with an explicit module grant', () => {
    testState.userModules.add('ecommerce');
    testState.filialAtiva = 'chevrolet';
    renderHome(<HomePage />);

    expect(screen.getByRole('button', { name: /E-Commerce/i })).toBeInTheDocument();
  });

  it('does not inherit E-Commerce access from Comercial', () => {
    testState.filialAtiva = 'chevrolet'; renderHome(<HomePage />);
    expect(screen.queryByRole('button', { name: /E-Commerce/i })).not.toBeInTheDocument();
  });
  it('lets a seller with E-Commerce access select the branch', () => {
    testState.isVendedor=true; testState.userModules.add('ecommerce'); renderHome(<HomePage />);
    expect(screen.getByRole('button', { name: /Casa do Chevrolet/i })).toBeInTheDocument();
  });
  it('does not show E-Commerce in the Transmissao branch', () => {
    testState.filialAtiva = 'transmissao';
    renderHome(<HomePage />);

    expect(screen.queryByRole('button', { name: /E-Commerce/i })).not.toBeInTheDocument();
  });

  it('identifies the branch by its full logo and keeps the tools together at the top', () => {
    testState.filialAtiva = 'transmissao';
    renderHome(<HomePage />);

    const controls = screen.getByRole('group', { name: 'Ações da filial' });
    expect(within(controls).getByRole('button', { name: 'Trocar filial' })).toBeInTheDocument();
    expect(within(controls).getByRole('button', { name: 'Configurações' })).toBeInTheDocument();
    fireEvent.click(within(controls).getByRole('button', { name: 'Alternar tema' }));
    expect(testState.setTheme).toHaveBeenCalledWith('light');

    const hero = screen.getByRole('region', { name: 'Módulos' });
    const logo = within(hero).getByRole('img', { name: 'Casa da Transmissão' });
    expect(logo).toHaveAttribute('src', '/brand/home/transmissao-full-white.png');
    expect(logo).toHaveAttribute('data-transmission-full-logo');
    expect(within(hero).getAllByRole('img')).toHaveLength(1);
    expect(screen.queryByText(/Filial selecionada/i)).not.toBeInTheDocument();
  });

  it('lets the user pause and resume the wordmark loop', () => {
    testState.filialAtiva = 'chevrolet';
    renderHome(<HomePage />);

    const hero = screen.getByRole('region', { name: 'Módulos' });
    const wordmark = within(hero).getByRole('img', { name: 'Casa do Chevrolet' });
    const art = wordmark.closest('[data-wordmark-motion]');

    expect(art).toHaveAttribute('data-wordmark-motion', 'playing');
    fireEvent.click(within(hero).getByRole('button', { name: 'Pausar animação da logo' }));
    expect(art).toHaveAttribute('data-wordmark-motion', 'paused');
    fireEvent.click(within(hero).getByRole('button', { name: 'Retomar animação da logo' }));
    expect(art).toHaveAttribute('data-wordmark-motion', 'playing');
  });

  it('moves focus into the modules and returns it when switching branches', () => {
    renderHome(<HomePage />);
    fireEvent.click(screen.getByRole('button', { name: /Casa do Chevrolet/i }));
    expect(screen.getByRole('heading', { name: 'Módulos' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Trocar filial' }));
    expect(screen.getByRole('heading', { name: 'Escolha a filial' })).toHaveFocus();
  });

  it('stores the desktop branch before showing modules and then navigates directly', () => {
    renderHome(<HomePage />);

    const transmissionLogo = screen.getByRole('img', { name: 'Casa da Transmissão' });
    expect(transmissionLogo).toHaveAttribute('data-transmission-full-logo');
    expect(transmissionLogo).toHaveAttribute('src', '/brand/home/transmissao-full-white.png');
    chooseCasaDaTransmissao();
    expect(testState.setFilialAtivaForEmpresa).toHaveBeenCalledWith('1004', 'transmissao');
    expect(screen.getByRole('heading', { name: 'Módulos' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Trocar filial/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Comercial/i }));
    expectDestination('/comercial/dashboard');
  });

  it('uses the same branch-first flow on mobile', () => {
    testState.filialAtiva = null;
    renderHome(<HomeMobilePage />);

    expect(screen.getByRole('heading', { name: 'Escolha a filial' })).toBeInTheDocument();
    chooseCasaDaTransmissao();
    fireEvent.click(screen.getByRole('button', { name: /Operacional/i }));

    expectDestination('/operacional/estoque');
  });

  it('returns to branch selection without navigating when the user changes branch', () => {
    renderHome(<HomePage />);

    chooseCasaDaTransmissao();
    fireEvent.click(screen.getByRole('button', { name: /Trocar filial/i }));

    expect(screen.getByRole('heading', { name: 'Escolha a filial' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Comercial/i })).not.toBeInTheDocument();
  });

  it('keeps the mobile module entry free from a redundant one-item navigation bar', () => {
    renderHome(<HomeMobilePage />);

    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('preserves the Financeiro entry resolver after the initial branch choice', () => {
    testState.permissions.modulo_resumo = false;
    testState.empresaModules.delete('resumo');
    renderHome(<HomePage />);

    chooseCasaDaTransmissao();
    fireEvent.click(screen.getByRole('button', { name: /Financeiro/i }));

    expectDestination('/financeiro/dre');
  });

  it('places account actions above the branch cards and opens Settings directly', () => {
    renderHome(<HomePage />);

    const actions = screen.getByRole('main').firstElementChild as HTMLElement;
    const settings = within(actions).getByRole('button', { name: 'Configurações' });
    expect(within(actions).getByRole('button', { name: 'Sair' })).toBeInTheDocument();

    fireEvent.click(settings);

    expectDestination('/configuracoes');
  });

  it('keeps unauthorized module clicks on module details', () => {
    testState.isAuthenticated = false;
    renderHome(<HomePage />);

    chooseCasaDaTransmissao();
    fireEvent.click(screen.getByRole('button', { name: /Comercial/i }));

    expect(screen.getByText('Potencialize Suas Vendas')).toBeInTheDocument();
  });

  it('preserves the seller redirect', () => {
    testState.isVendedor = true;
    renderHome(<HomePage />);

    expectDestination('/whatsapp');
  });
});
