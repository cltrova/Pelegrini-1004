import { lazy, Suspense, useState, useCallback, useMemo } from 'react';
import { FilialBadge } from '@/components/common/FilialBadge';
import { MobileHeader } from '@/components/layout/MobileHeader';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';
import { DFCFilters } from '@/components/variacao/DFCFilters';
import { VariacaoFilters } from '@/components/variacao/VariacaoFilters';
import { LoadingState } from '@/components/common/LoadingState';
import { ErrorState } from '@/components/common/ErrorState';
import { EmptyState } from '@/components/common/EmptyState';
import { FinanceiroFilterPanel } from '@/components/financeiro/FinanceiroFilterPanel';
import { FinanceiroTabsList } from '@/components/financeiro/FinanceiroTabsList';
import { WorkspaceIconButton, WorkspaceToolbar } from '@/components/enterprise/WorkspaceToolbar';
import { useDFCCrossYear, useFluxoCaixaDashboard, useVariacaoData, DEFAULT_GRUPOS_ATIVOS_OPERACIONAIS, type DFCConfig, type DfcLinhaConfigRuntime } from '@/hooks/useVariacaoData';
import { useDfcLineConfig } from '@/hooks/useDfcLineConfig';
import { RefreshCw, FileText, BarChart3, Download, Bot, Settings2, Filter } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsTrigger } from '@/components/ui/tabs';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { useIsMobile } from '@/hooks/use-mobile';
import { FinanceiroSearchPrompt } from '@/components/financeiro/FinanceiroSearchPrompt';
import { useFinanceiroSearch } from '@/contexts/FinanceiroSearchContext';

const TODOS_MESES = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];

const LazyDFCTable = lazy(() => import('@/components/variacao/DFCTable').then(({ DFCTable }) => ({ default: DFCTable })));
const LazyDFCDashboard = lazy(() => import('@/components/variacao/DFCDashboard').then(({ DFCDashboard }) => ({ default: DFCDashboard })));
const LazyVariacaoAssistant = lazy(() => import('@/components/assistente/VariacaoAssistant').then(({ VariacaoAssistant }) => ({ default: VariacaoAssistant })));
const LazyDfcConfigTab = lazy(() => import('@/components/variacao/DfcConfigTab').then(({ DfcConfigTab }) => ({ default: DfcConfigTab })));

function VariacaoTabFallback() {
  return (
    <div className="flex min-h-24 items-center justify-center rounded-lg border border-border/50 bg-card/30 p-4">
      <LoadingState message="Preparando visualização..." />
    </div>
  );
}

export default function VariacaoPage() {
  // DFC Config state (shared with assistant)
  const [gruposAtivosOperacionais, setGruposAtivosOperacionais] = useState<Set<string>>(new Set(DEFAULT_GRUPOS_ATIVOS_OPERACIONAIS));

  // Configuração persistida por linha (modo grupo / grupo+contas / contas)
  const { config: lineConfigRows } = useDfcLineConfig();
  const lineConfigByLinhaId = useMemo(() => {
    const map = new Map<string, DfcLinhaConfigRuntime>();
    lineConfigRows.forEach(row => {
      map.set(row.linha_id, {
        modo: row.modo,
        grupo: row.grupo,
        contas: row.contas ?? [],
        invert_sinal: row.invert_sinal,
      });
    });
    return map;
  }, [lineConfigRows]);

  const dfcConfig: DFCConfig = useMemo(() => ({
    gruposInverterSinal: new Set<string>(),
    gruposAtivosOperacionais,
    lineConfigByLinhaId,
  }), [gruposAtivosOperacionais, lineConfigByLinhaId]);

  // DFC Demonstração - PENDENTES
  const [pendingAnoPeriodo1, setPendingAnoPeriodo1] = useState('');
  const [pendingMesPeriodo1, setPendingMesPeriodo1] = useState('12');
  const [pendingAnoPeriodo2, setPendingAnoPeriodo2] = useState('');
  const [pendingMesPeriodo2, setPendingMesPeriodo2] = useState('12');
  const [pendingEmpresa, setPendingEmpresa] = useState<string | undefined>();

  // DFC Demonstração - APLICADOS
  const [anoPeriodo1, setAnoPeriodo1] = useState('');
  const [mesPeriodo1, setMesPeriodo1] = useState('12');
  const [anoPeriodo2, setAnoPeriodo2] = useState('');
  const [mesPeriodo2, setMesPeriodo2] = useState('12');
  const [empresa, setEmpresa] = useState<string | undefined>();

  // Dashboard states
  const [pendingAnoDashboard, setPendingAnoDashboard] = useState('');
  const [pendingMesesSelecionados, setPendingMesesSelecionados] = useState<string[]>(TODOS_MESES);
  const [anoDashboard, setAnoDashboard] = useState('');
  const [mesesSelecionados, setMesesSelecionados] = useState<string[]>(TODOS_MESES);

  const [activeTab, setActiveTab] = useState<'demonstracao' | 'dashboard' | 'assistente' | 'configuracao'>('demonstracao');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { hasSearched, markSearched, resetSearch } = useFinanceiroSearch();

  const isMobile = useIsMobile();

  // Hook para DFC cross-year with config
  const { dfc, filterOptions, isLoading, isError, refetch } = useDFCCrossYear(
    empresa, anoPeriodo1, mesPeriodo1, anoPeriodo2, mesPeriodo2, dfcConfig
  );

  // Hook para Dashboard
  const dashboardData = useFluxoCaixaDashboard(empresa, anoDashboard, mesesSelecionados);

  // Hook para dados brutos (assistente)
  const { data: variacaoData } = useVariacaoData();

  // Mudanças pendentes
  const hasChangesDFC =
    pendingEmpresa !== empresa ||
    pendingAnoPeriodo1 !== anoPeriodo1 ||
    pendingMesPeriodo1 !== mesPeriodo1 ||
    pendingAnoPeriodo2 !== anoPeriodo2 ||
    pendingMesPeriodo2 !== mesPeriodo2;

  const hasChangesDashboard =
    pendingEmpresa !== empresa ||
    pendingAnoDashboard !== anoDashboard ||
    JSON.stringify(pendingMesesSelecionados) !== JSON.stringify(mesesSelecionados);

  const hasChanges = activeTab === 'demonstracao' ? hasChangesDFC : hasChangesDashboard;

  const activeFiltersCountDFC = [
    anoPeriodo1 && anoPeriodo2,
    empresa,
    mesPeriodo1 !== '12' || mesPeriodo2 !== '12',
  ].filter(Boolean).length;

  const activeFiltersCountDashboard = [
    anoDashboard,
    empresa,
    mesesSelecionados.length !== 12,
  ].filter(Boolean).length;

  const handleBuscar = useCallback(() => {
    setEmpresa(pendingEmpresa);
    if (activeTab === 'demonstracao') {
      setAnoPeriodo1(pendingAnoPeriodo1);
      setMesPeriodo1(pendingMesPeriodo1);
      setAnoPeriodo2(pendingAnoPeriodo2);
      setMesPeriodo2(pendingMesPeriodo2);
    } else {
      setAnoDashboard(pendingAnoDashboard);
      setMesesSelecionados([...pendingMesesSelecionados]);
    }
    markSearched();
    setFiltersOpen(false);
  }, [activeTab, markSearched, pendingEmpresa, pendingAnoPeriodo1, pendingMesPeriodo1, pendingAnoPeriodo2, pendingMesPeriodo2, pendingAnoDashboard, pendingMesesSelecionados]);

  const handleClearFilters = useCallback(() => {
    setPendingEmpresa(undefined);
    setEmpresa(undefined);
    setPendingAnoPeriodo1('');
    setPendingAnoPeriodo2('');
    setPendingMesPeriodo1('12');
    setPendingMesPeriodo2('12');
    setAnoPeriodo1('');
    setAnoPeriodo2('');
    setPendingAnoDashboard('');
    setAnoDashboard('');
    setPendingMesesSelecionados(TODOS_MESES);
    setMesesSelecionados(TODOS_MESES);
    resetSearch();
  }, [resetSearch]);

  // Anos disponíveis: sem dados carregados usamos uma lista estática (estado neutro)
  const anosFallback = useMemo(() => {
    const atual = new Date().getFullYear();
    return [atual + 1, atual, atual - 1, atual - 2, atual - 3].map(String);
  }, []);
  const anosOptions = filterOptions.anos.length > 0 ? filterOptions.anos : anosFallback;

  const temDadosDFC = dfc.linhas.length > 0;

  const visibleTab = isMobile && activeTab !== 'demonstracao' ? 'dashboard' : activeTab;
  const isDemonstracao = visibleTab === 'demonstracao';
  const activeFiltersCount = isDemonstracao ? activeFiltersCountDFC : activeFiltersCountDashboard;
  const desktopUnavailable = !isMobile && ((isLoading && hasSearched) || isError);
  const canFilter = !desktopUnavailable && (isDemonstracao || visibleTab === 'dashboard');
  const canExport = isDemonstracao && hasSearched && !isLoading && !isError && filterOptions.anos.length > 0 && temDadosDFC;

  const exportDemonstracao = async () => {
    const { exportDFCToExcel } = await import('@/utils/dfcExport');
    exportDFCToExcel({ linhas: dfc.linhas, anoPeriodo1, mesPeriodo1, anoPeriodo2, mesPeriodo2 });
  };

  const filterForm = isDemonstracao ? (
    <DFCFilters
      anos={anosOptions}
      anoPeriodo1={pendingAnoPeriodo1}
      mesPeriodo1={pendingMesPeriodo1}
      anoPeriodo2={pendingAnoPeriodo2}
      mesPeriodo2={pendingMesPeriodo2}
      onAnoPeriodo1Change={setPendingAnoPeriodo1}
      onMesPeriodo1Change={setPendingMesPeriodo1}
      onAnoPeriodo2Change={setPendingAnoPeriodo2}
      onMesPeriodo2Change={setPendingMesPeriodo2}
      empresa={pendingEmpresa}
      empresas={filterOptions.empresas}
      onEmpresaChange={setPendingEmpresa}
      onBuscar={handleBuscar}
      hasChanges={hasChanges}
    />
  ) : (
    <VariacaoFilters
      anos={anosOptions}
      anoSelecionado={pendingAnoDashboard}
      onAnoChange={setPendingAnoDashboard}
      mesesSelecionados={pendingMesesSelecionados}
      onMesesChange={setPendingMesesSelecionados}
      empresa={pendingEmpresa}
      empresas={filterOptions.empresas}
      onEmpresaChange={setPendingEmpresa}
      onBuscar={handleBuscar}
      hasChanges={hasChanges}
    />
  );

  const toolbar = (
    <WorkspaceToolbar
      className="financial-toolbar w-full flex-nowrap"
      actions={
        <>
          {!isMobile && <FilialBadge />}
          <WorkspaceIconButton label="Atualizar dados" onClick={() => refetch()} className="financial-filter-control">
            <RefreshCw aria-hidden="true" className="size-4" />
          </WorkspaceIconButton>
          {canExport && (
            <WorkspaceIconButton label="Exportar demonstração em Excel" onClick={exportDemonstracao} className="financial-filter-control">
              <Download aria-hidden="true" className="size-4" />
            </WorkspaceIconButton>
          )}
          {canFilter && (isMobile ? (
            <Sheet open={filtersOpen} onOpenChange={setFiltersOpen}>
              <SheetTrigger asChild>
                <WorkspaceIconButton label="Abrir filtros" active={activeFiltersCount > 0} className="financial-filter-control">
                  <Filter aria-hidden="true" className="size-4" />
                </WorkspaceIconButton>
              </SheetTrigger>
              <SheetContent side="bottom" aria-describedby={undefined} className="financial-overlay flex h-[70dvh] max-w-full flex-col overflow-hidden">
                <SheetHeader>
                  <SheetTitle>Filtros</SheetTitle>
                </SheetHeader>
                <div className="financial-filter-control mt-4 min-h-0 min-w-0 flex-1 overflow-y-auto">{filterForm}</div>
              </SheetContent>
            </Sheet>
          ) : (
            <FinanceiroFilterPanel
              active={activeFiltersCount > 0}
              open={filtersOpen}
              onOpenChange={setFiltersOpen}
              title={isDemonstracao ? 'Filtros - Demonstração' : 'Filtros - Dashboard'}
            >
              {filterForm}
              {activeFiltersCount > 0 && (
                <div className="mt-2 flex justify-end">
                  <Button type="button" size="sm" variant="outline" onClick={handleClearFilters}>Limpar</Button>
                </div>
              )}
            </FinanceiroFilterPanel>
          ))}
        </>
      }
    >
      {!desktopUnavailable && (
        <FinanceiroTabsList label="Visões da variação">
          <TabsTrigger value="demonstracao" className="gap-1.5">
            <FileText aria-hidden="true" className="hidden size-4 shrink-0 sm:block" />
            Demonstração
          </TabsTrigger>
          <TabsTrigger value="dashboard" className="gap-1.5">
            <BarChart3 aria-hidden="true" className="hidden size-4 shrink-0 sm:block" />
            Dashboard
          </TabsTrigger>
          {!isMobile && (
            <>
              <TabsTrigger value="assistente" className="gap-1.5">
                <Bot aria-hidden="true" className="size-4 shrink-0" />
                Assistente
              </TabsTrigger>
              <TabsTrigger value="configuracao" className="gap-1.5">
                <Settings2 aria-hidden="true" className="size-4 shrink-0" />
                Configuração
              </TabsTrigger>
            </>
          )}
        </FinanceiroTabsList>
      )}
    </WorkspaceToolbar>
  );

  const feedback = !hasSearched ? (
    <FinanceiroSearchPrompt />
  ) : isLoading ? (
    <LoadingState message="Carregando..." />
  ) : isError ? (
    <ErrorState title="Erro ao carregar" message="Não foi possível carregar os dados." onRetry={() => refetch()} />
  ) : filterOptions.anos.length < 1 ? (
    <EmptyState title="Dados insuficientes" message={isMobile ? 'É necessário ter pelo menos 1 ano de dados.' : 'É necessário ter pelo menos 1 ano de dados para visualização.'} />
  ) : null;

  // Desktop e mobile compartilham as abas, com cabeçalhos próprios.
  return (
    <Tabs
      value={visibleTab}
      onValueChange={(value) => {
        setActiveTab(value as typeof activeTab);
        setFiltersOpen(false);
      }}
      className={`financial-workspace flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${isMobile ? 'financial-mobile-workspace bg-background' : ''}`}
    >
      {isMobile ? (
        <MobileHeader title="Variação" className="financial-mobile-header [&>div]:w-full" actions={toolbar} />
      ) : (
        <h1 className="sr-only">Variação</h1>
      )}
      <div className={isMobile ? 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-2' : 'enterprise-page-shell min-w-0 max-w-[1600px] overflow-hidden'}>
        {!isMobile && toolbar}
        {desktopUnavailable ? (
          isLoading && hasSearched ? (
            <LoadingState message="Carregando dados de fluxo de caixa..." />
          ) : (
            <ErrorState
              title="Erro ao carregar dados"
              message="Não foi possível carregar os dados. Verifique sua conexão e tente novamente."
              onRetry={() => refetch()}
            />
          )
        ) : (
          <>
            <TabsContent value="demonstracao" className="financial-data-viewport mt-0 min-h-0 min-w-0 flex-1 space-y-3 overflow-auto">
              <Suspense fallback={<VariacaoTabFallback />}>
                {feedback ?? (!temDadosDFC ? (
                  <EmptyState title="Nenhum resultado" message="Nenhum dado encontrado para os períodos selecionados." />
                ) : (
                  <LazyDFCTable
                    linhas={dfc.linhas}
                    anoPeriodo1={anoPeriodo1}
                    mesPeriodo1={mesPeriodo1}
                    anoPeriodo2={anoPeriodo2}
                    mesPeriodo2={mesPeriodo2}
                  />
                ))}
              </Suspense>
            </TabsContent>

            <TabsContent value="dashboard" className="financial-data-viewport financial-metric-strip mt-0 min-h-0 min-w-0 flex-1 space-y-3 overflow-auto">
              <Suspense fallback={<VariacaoTabFallback />}>
                {feedback ?? (dashboardData.grupos.length === 0 ? (
                  <EmptyState title="Nenhum resultado" message="Nenhum dado encontrado para o ano selecionado." />
                ) : (
                  <LazyDFCDashboard grupos={dashboardData.grupos} totais={dashboardData.totais} ano={anoDashboard} />
                ))}
              </Suspense>
            </TabsContent>

            {!isMobile && (
              <>
                <TabsContent value="assistente" className="financial-data-viewport mt-0 min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden">
                  <Suspense fallback={<VariacaoTabFallback />}>
                  <LazyVariacaoAssistant
                    variacaoData={variacaoData || []}
                    gruposInverterSinal={new Set<string>()}
                    gruposAtivosOperacionais={gruposAtivosOperacionais}
                    onUpdateInverterSinal={() => {}}
                    onUpdateAtivosOperacionais={setGruposAtivosOperacionais}
                  />
                  </Suspense>
                </TabsContent>

                <TabsContent value="configuracao" className="financial-data-viewport mt-0 min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden">
                  <Suspense fallback={<VariacaoTabFallback />}>
                    <LazyDfcConfigTab />
                  </Suspense>
                </TabsContent>
              </>
            )}
          </>
        )}
      </div>
      {isMobile && <MobileBottomNav />}
    </Tabs>
  );
}
