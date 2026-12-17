import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { lazy, Suspense, useEffect } from "react";
import { PelegriniThemeProvider } from "@/components/common/PelegriniThemeProvider";
import { AuthProvider } from "@/contexts/AuthContext";
import { EmpresaSelecionadaProvider, useEmpresaSelecionada } from "@/contexts/EmpresaSelecionadaContext";
import { FilialSelecionadaProvider, lerFilialSelecionada, useFilialSelecionada } from "@/contexts/FilialSelecionadaContext";
import { FinanceiroLayout } from "@/components/layout/FinanceiroLayout";
import { ComercialLayout } from "@/components/layout/ComercialLayout";
import { WhatsappLayout } from "@/components/layout/WhatsappLayout";
import { OperacionalLayout } from "@/components/layout/OperacionalLayout";
import { EcommerceLayout } from "@/components/layout/EcommerceLayout";
import { GeografiaVendedorLayout } from "@/components/layout/GeografiaVendedorLayout";
import { AppErrorBoundary } from "@/components/common/AppErrorBoundary";
import { AppInstallBranding } from "@/components/common/AppInstallBranding";
import { LoadingState } from "@/components/common/LoadingState";
import { RequireModule } from "@/components/auth/RequireModule";
import { RequireEcommerceBranch } from "@/components/auth/RequireEcommerceBranch";
import { RequireRole } from "@/components/auth/RequireRole";
import { ForceChangePassword } from "@/components/auth/ForceChangePassword";
import { useAuth } from "@/contexts/AuthContext";
import { useEmpresaAtiva } from "@/hooks/useEmpresaAtiva";
import { useUserModulePermissions } from "@/hooks/useUserModulePermissions";
import { filialPermiteRelatoriosVisitas } from "@/utils/acessoRelatoriosVisitas";
import { anteciparProdutosPreparados } from "@/hooks/useProdutosPreparados";
import { anteciparEstoquePreparado } from "@/hooks/estoquePreparado";
const DrePage = lazy(() => import('./pages/financeiro/DrePage'));
const VariacaoPage = lazy(() => import('./pages/financeiro/VariacaoPage'));
const RevenueScenarioPage = lazy(() => import('./pages/financeiro/RevenueScenarioPage'));
const ResumoPage = lazy(() => import('./pages/financeiro/ResumoPage'));
const SaldoAVencerPage = lazy(() => import('./pages/financeiro/SaldoAVencerPage'));

// ComercialDashboardPage removido do roteamento: layout antigo (MetasVendedoresPage) restaurado para todas as empresas.
const MetasVendedoresPage = lazy(() => import('./pages/comercial/MetasVendedoresPage'));
const ClientesAnalysePage = lazy(() => import('./pages/comercial/ClientesAnalysePage'));
const GrafoCarteiraPage = lazy(() => import('./pages/comercial/GrafoCarteiraPage'));
const GeografiaVendedorPage = lazy(() => import('./pages/comercial/GeografiaVendedorPage'));
const ProdutosPage = lazy(() => import('./pages/comercial/ProdutosPage'));
const ComissaoPage = lazy(() => import('./pages/comercial/ComissaoPage'));
const CotacoesAbertasPage = lazy(() => import('./pages/comercial/CotacoesAbertasPage'));
const VendasPerdidasPage = lazy(() => import('./pages/comercial/VendasPerdidasPage'));
const VisitasGerenciaPage = lazy(() => import('./pages/visitas/VisitasGerenciaPage'));
const TvDisplayPage = lazy(() => import('./pages/comercial/TvDisplayPage'));
const ExpedicaoPage = lazy(() => import('./pages/operacional/ExpedicaoPage'));
const ProdutividadePage = lazy(() => import('./pages/operacional/ProdutividadePage'));
const EstoquePage = lazy(() => import('./pages/operacional/EstoquePage'));
const DistribuidoresPage = lazy(() => import('./pages/operacional/DistribuidoresPage'));
const EstoqueRetroativoPage = lazy(() => import('./pages/operacional/EstoqueRetroativoPage'));
const ChatPage = lazy(() => import('./pages/whatsapp/ChatPage'));
const SettingsPage = lazy(() => import('./pages/whatsapp/SettingsPage'));
const RelatorioPage = lazy(() => import('./pages/whatsapp/RelatorioPage'));
const AgentesPage = lazy(() => import('./pages/whatsapp/AgentesPage'));
const ConfiguracoesPage = lazy(() => import('./pages/ConfiguracoesPage'));
const UsuariosPage = lazy(() => import('./pages/configuracoes/UsuariosPage'));
const EmpresasPage = lazy(() => import('./pages/configuracoes/EmpresasPage'));
const EstoqueAssistantSettingsPage = lazy(() => import('./pages/configuracoes/EstoqueAssistantSettingsPage'));
const EcommerceOverviewPage = lazy(() => import('./pages/ecommerce/EcommerceOverviewPage'));
const EcommerceListingsPage = lazy(() => import('./pages/ecommerce/EcommerceListingsPage'));
const EcommerceOrdersPage = lazy(() => import('./pages/ecommerce/EcommerceOrdersPage'));
const EcommerceIntegrationPage = lazy(() => import('./pages/ecommerce/EcommerceIntegrationPage'));
import HomePage from "./pages/HomePage";
import NotFound from "./pages/NotFound";
import { PelegriniLoginPage } from "./pages/auth/PelegriniLoginPage";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 3,
    },
  },
});

function GuardSpinner() {
  return <LoadingState message="Carregando aplicacao" variant="screen" />;
}

export function PrecarregarAcesso() {
  useUserModulePermissions();
  useEmpresaAtiva();
  return null;
}

function PrecarregarProdutos() {
  const { user, codEmpresa, isMaster } = useAuth();
  const { empresaSelecionada } = useEmpresaSelecionada();
  const usuario = user?.id;
  const empresa = isMaster ? empresaSelecionada : codEmpresa ?? empresaSelecionada;
  useEffect(() => {
    if (usuario && empresa && window.location.pathname === '/comercial/produtos') {
      const filial = empresa === '10041' ? 'chevrolet' : lerFilialSelecionada(empresa);
      anteciparProdutosPreparados(queryClient, usuario, filial);
    }
  }, [usuario, empresa]);
  return null;
}

function PrecarregarEstoque() {
  const { user, codEmpresa, isMaster } = useAuth();
  const { empresaSelecionada } = useEmpresaSelecionada();
  const usuario = user?.id;
  const empresa = isMaster ? empresaSelecionada : codEmpresa ?? empresaSelecionada;
  useEffect(() => {
    if (usuario && (empresa === '1004' || empresa === '10041') && window.location.pathname === '/operacional/estoque') {
      const filial = empresa === '10041' ? 'chevrolet' : lerFilialSelecionada(empresa);
      anteciparEstoquePreparado(queryClient, usuario, filial);
    }
  }, [usuario, empresa]);
  return null;
}

// Enquanto auth/empresa ainda carregam, nenhum guard pode redirecionar
// (isso causava o "pisca e volta para a tela de módulos").
function useGuardContext() {
  const { codEmpresaAtiva, isLoading } = useEmpresaAtiva();
  const { isLoading: authLoading } = useAuth();
  const pending = isLoading || authLoading || !codEmpresaAtiva;
  return { codEmpresaAtiva, pending };
}

function RequirePelegrini({ children, redirectTo }: { children: React.ReactNode; redirectTo: string }) {
  const { codEmpresaAtiva, pending } = useGuardContext();
  if (pending) return <GuardSpinner />;
  if (codEmpresaAtiva !== '1004' && codEmpresaAtiva !== '10041') return <Navigate to={redirectTo} replace />;
  return <>{children}</>;
}

export function RequireCotacoesPelegrini({ children, redirectTo }: { children: React.ReactNode; redirectTo: string }) {
  const { codEmpresaAtiva, pending } = useGuardContext();
  if (pending) return <GuardSpinner />;
  if (codEmpresaAtiva !== '1004' && codEmpresaAtiva !== '10041') return <Navigate to={redirectTo} replace />;
  return <>{children}</>;
}

function VendasPerdidasRoute() {
  return (
    <RequireCotacoesPelegrini redirectTo="/comercial/dashboard">
      <VendasPerdidasPage />
    </RequireCotacoesPelegrini>
  );
}

export const VENDAS_PERDIDAS_ROUTE = {
  path: 'perdidas',
  Component: VendasPerdidasRoute,
} as const;

function RotaRelatoriosVisitas() {
  const { codEmpresaAtiva, pending: carregandoContexto } = useGuardContext();
  const { filialAtiva, carregandoFilial } = useFilialSelecionada();

  if (carregandoContexto || carregandoFilial) return <GuardSpinner />;
  if (!filialPermiteRelatoriosVisitas(codEmpresaAtiva, filialAtiva)) {
    return <Navigate to="/comercial/dashboard" replace />;
  }

  return (
    <RequireRole allowedRoles={['master', 'gerencial']}>
      <VisitasGerenciaPage />
    </RequireRole>
  );
}

function ComercialDashboardByEmpresa() {
  // Layout validado do módulo Comercial Pelegrini.
  return (
    <AppErrorBoundary label="Dashboard Comercial" resetKey="comercial-dashboard">
      <MetasVendedoresPage />
    </AppErrorBoundary>
  );
}




function FinanceiroIndexRedirect() {
  const { empresa, isLoading: empresaLoading, isMaster } = useEmpresaAtiva();
  const { permissions, isLoading: permissionsLoading } = useUserModulePermissions();

  if (empresaLoading || permissionsLoading) {
    return <GuardSpinner />;
  }

  if (isMaster || permissions?.modulo_resumo) {
    if (!empresa || empresa.modulo_resumo) return <Navigate to="/financeiro/resumo" replace />;
  }
  if (isMaster || permissions?.modulo_dre) {
    if (!empresa || empresa.modulo_dre) return <Navigate to="/financeiro/dre" replace />;
  }
  if (isMaster || permissions?.modulo_variacao) {
    if (!empresa || empresa.modulo_variacao) return <Navigate to="/financeiro/variacao" replace />;
  }

  return <Navigate to="/" replace />;
}

export function PasswordGate({ children }: { children: React.ReactNode }) {

  const { isAuthenticated, mustChangePassword, isLoading } = useAuth();

  if (isLoading) return <GuardSpinner />;
  if (!isAuthenticated) return <PelegriniLoginPage />;

  return (
    <>
      {children}
      {mustChangePassword && <ForceChangePassword />}
    </>
  );
}

function SimuladorReleaseBoundary({ children }: { children: React.ReactNode }) {
  const { pathname, search, hash } = useLocation();
  const redirect = import.meta.env.VITE_SIMULADOR_RELEASE_ISOLADA === 'true'
    && pathname.replace(/\/$/, '') !== '/financeiro/simulador-receita';
  useEffect(() => {
    if (redirect) window.location.replace(pathname + search + hash);
  }, [pathname, search, hash, redirect]);
  return redirect ? null : children;
}

const App = () => (
  <PelegriniThemeProvider>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <EmpresaSelecionadaProvider>
          <PrecarregarAcesso />
          {import.meta.env.VITE_PRODUTOS_PREPARADOS === 'true' && <PrecarregarProdutos />}
          {(import.meta.env.VITE_ESTOQUE_PREPARADO_CT === 'true' || import.meta.env.VITE_ESTOQUE_PREPARADO_CCH === 'true') && <PrecarregarEstoque />}
          <FilialSelecionadaProvider>
            <AppInstallBranding />
          <TooltipProvider>
            <Toaster />
            <Sonner />
            <BrowserRouter>
              <SimuladorReleaseBoundary>
              <PasswordGate>
              <Suspense fallback={<GuardSpinner />}>
              <Routes>

              <Route path="/" element={<HomePage />} />

              <Route path="/mobile" element={<Navigate to="/comercial/dashboard" replace />} />

              <Route path="/meus-clientes" element={
                <RequireRole allowedRoles={['vendedor']}>
                  <RequireModule moduleKey="comercial">
                    <RequirePelegrini redirectTo="/whatsapp"><GeografiaVendedorLayout /></RequirePelegrini>
                  </RequireModule>
                </RequireRole>
              }>
                <Route index element={<Navigate to="/meus-clientes/geografia" replace />} />
                <Route path="geografia" element={<AppErrorBoundary label="Geografia" resetKey="seller-geography"><GeografiaVendedorPage /></AppErrorBoundary>} />
              </Route>

              {/* E-Commerce - exclusivo da filial Casa do Chevrolet */}
              <Route path="/ecommerce" element={
                <RequireEcommerceBranch>
                  <EcommerceLayout />
                </RequireEcommerceBranch>
              }>
                <Route index element={<EcommerceOverviewPage />} />
                <Route path="anuncios" element={<EcommerceListingsPage />} />
                <Route path="pedidos" element={<EcommerceOrdersPage />} />
                <Route path="configuracoes" element={<EcommerceIntegrationPage />} />
              </Route>

              
              {/* Módulo Financeiro - cada rota protegida pelo seu módulo específico */}
              <Route path="/financeiro" element={
                <RequireRole allowedRoles={['master', 'gerencial']}>
                  <FinanceiroLayout />
                </RequireRole>
              }>
                <Route index element={<FinanceiroIndexRedirect />} />
                <Route path="dre" element={
                  <RequireModule moduleKey="dre">
                    <DrePage />
                  </RequireModule>
                } />
                <Route path="variacao" element={
                  <RequireModule moduleKey="variacao">
                    <VariacaoPage />
                  </RequireModule>
                } />
                <Route path="resumo" element={
                  <RequireModule moduleKey="resumo">
                    <ResumoPage />
                  </RequireModule>
                } />
                <Route path="duplicatas" element={
                  <Navigate to="/financeiro" replace />
                } />
                <Route path="simulador-receita" element={
                  <RequireModule moduleKey="resumo">
                    <RevenueScenarioPage />
                  </RequireModule>
                } />
                <Route path="saldo-a-vencer" element={<SaldoAVencerPage />} />
                <Route path="fluxo-caixa" element={
                  <Navigate to="/financeiro" replace />
                } />
              </Route>
              
              {/* Módulo Comercial - protegido por módulo */}
              <Route path="/comercial" element={
                <RequireModule moduleKey="comercial">
                  <AppErrorBoundary label="Modulo Comercial" resetKey="comercial-layout">
                    <ComercialLayout />
                  </AppErrorBoundary>
                </RequireModule>
              }>
                <Route index element={<Navigate to="/comercial/dashboard" replace />} />
                <Route path="dashboard" element={<ComercialDashboardByEmpresa />} />
                <Route path="cotacoes" element={
                  <RequireCotacoesPelegrini redirectTo="/comercial/dashboard">
                    <CotacoesAbertasPage />
                  </RequireCotacoesPelegrini>
                } />
                <Route {...VENDAS_PERDIDAS_ROUTE} />
                <Route path="visitas" element={<RotaRelatoriosVisitas />} />
                <Route path="progresso-vendedor" element={
                  <Navigate to="/comercial/dashboard" replace />
                } />
                <Route path="metas-diarias" element={<Navigate to="/comercial/dashboard" replace />} />
                <Route path="clientes" element={<ClientesAnalysePage />} />
                <Route path="tv-display" element={<TvDisplayPage />} />
                <Route path="grafo-carteira" element={
                  <RequirePelegrini redirectTo="/comercial/dashboard">
                    <RequireRole allowedRoles={['master', 'gerencial']}><GrafoCarteiraPage /></RequireRole>
                  </RequirePelegrini>
                } />
                <Route path="vendas-e-resultados/geografia" element={<Navigate to="/comercial/clientes?aba=geografica" replace />} />
                <Route path="produtos" element={<ProdutosPage />} />
                <Route path="marcas" element={<Navigate to="/comercial/produtos" replace />} />
                <Route path="queda-clientes" element={<Navigate to="/comercial/clientes" replace />} />
                <Route path="comissao" element={
                  <RequirePelegrini redirectTo="/comercial/dashboard">
                    <ComissaoPage />
                  </RequirePelegrini>
                } />
                <Route path="autenticacao" element={
                  <Navigate to="/comercial/dashboard" replace />
                } />

              </Route>

              {/* Módulo Operacional - protegido por módulo */}
              <Route path="/operacional" element={
                <RequireModule moduleKey="operacional">
                  <OperacionalLayout />
                </RequireModule>
              }>
                <Route index element={<Navigate to="/operacional/estoque" replace />} />
                <Route path="estoque" element={<EstoquePage />} />
                <Route path="produtividade" element={<ProdutividadePage />} />
                <Route path="expedicao" element={<ExpedicaoPage />} />
                <Route path="distribuidores" element={<DistribuidoresPage />} />
                <Route path="estoque/retroativo" element={
                  <RequirePelegrini redirectTo="/operacional/estoque">
                    <EstoqueRetroativoPage />
                  </RequirePelegrini>
                } />
              </Route>
              
              {/* Módulo WhatsApp CRM - protegido por módulo */}
              <Route path="/whatsapp" element={
                <RequireModule moduleKey="whatsapp">
                  <WhatsappLayout />
                </RequireModule>
              }>
                <Route index element={<ChatPage />} />
                <Route path="relatorio" element={<RelatorioPage />} />
                <Route path="agentes" element={<AgentesPage />} />
                <Route path="settings" element={<SettingsPage />} />
              </Route>
              
              {/* Configurações - protegido por role master */}
              <Route path="/configuracoes" element={
                <RequireRole allowedRoles={['master']}>
                  <ConfiguracoesPage />
                </RequireRole>
              } />
              <Route path="/configuracoes/usuarios" element={<UsuariosPage />} />
              <Route path="/configuracoes/assistente-estoque" element={<EstoqueAssistantSettingsPage />} />
              <Route path="/configuracoes/empresas" element={
                <RequireRole allowedRoles={['master']}>
                  <EmpresasPage />
                </RequireRole>
              } />
              
              {/* 404 */}
                <Route path="*" element={<NotFound />} />
              </Routes>
              </Suspense>
              </PasswordGate>

              </SimuladorReleaseBoundary>
            </BrowserRouter>
          </TooltipProvider>
          </FilialSelecionadaProvider>
        </EmpresaSelecionadaProvider>
      </AuthProvider>
    </QueryClientProvider>
  </PelegriniThemeProvider>
);

export default App;
