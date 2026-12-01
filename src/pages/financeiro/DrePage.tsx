import { lazy, Suspense, useState, useMemo, useCallback } from 'react';
import { MobileHeader } from '@/components/layout/MobileHeader';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';
import { EnterpriseDreFilters } from '@/components/dre/EnterpriseDreFilters';
import { DreIndicators } from '@/components/dre/DreIndicators';
import { LoadingState } from '@/components/common/LoadingState';
import { ErrorState } from '@/components/common/ErrorState';
import { EmptyState } from '@/components/common/EmptyState';
import {
  useDreData,
  filterDreData,
  extractFilterOptions,
  calculateIndicators,
  calculateGroupSummary,
} from '@/hooks/useDreData';
import { DreFilters as DreFiltersType } from '@/types/dre';
import { RefreshCw, LayoutDashboard, Table, GitCompare, Bot, Filter } from 'lucide-react';
import { WorkspaceIconButton, WorkspaceToolbar } from '@/components/enterprise/WorkspaceToolbar';
import { Tabs, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { FinanceiroFilterPanel } from '@/components/financeiro/FinanceiroFilterPanel';
import { FinanceiroTabsList } from '@/components/financeiro/FinanceiroTabsList';
import { useIsMobile } from '@/hooks/use-mobile';
import { useDreExpenseAccountConfig } from '@/hooks/useDreExpenseAccountConfig';
import { FinanceiroSearchPrompt } from '@/components/financeiro/FinanceiroSearchPrompt';
import { useFinanceiroSearch } from '@/contexts/FinanceiroSearchContext';
import { EnterprisePageHeader } from '@/components/enterprise';

const LazyDreDashboard = lazy(() => import('@/components/dre/DreDashboard').then(({ DreDashboard }) => ({ default: DreDashboard })));
const LazyDreComparativo = lazy(() => import('@/components/dre/DreComparativo').then(({ DreComparativo }) => ({ default: DreComparativo })));
const LazyDreGroupedTable = lazy(() => import('@/components/dre/DreGroupedTable').then(({ DreGroupedTable }) => ({ default: DreGroupedTable })));
const LazyDreMobileView = lazy(() => import('@/components/dre/DreMobileView').then(({ DreMobileView }) => ({ default: DreMobileView })));
const LazyDreAssistant = lazy(() => import('@/components/assistente/DreAssistant').then(({ DreAssistant }) => ({ default: DreAssistant })));

function DreTabFallback() {
  return (
    <div className="flex min-h-24 items-center justify-center rounded-lg border border-border/50 bg-card/30 p-4">
      <LoadingState message="Preparando visualização..." />
    </div>
  );
}

export default function DrePage() {
  const { data, isLoading, isError, refetch } = useDreData();
  const { hasSearched, markSearched, resetSearch } = useFinanceiroSearch();
  // Estado neutro: nenhum filtro padrão (sem mês/ano atual)
  const [pendingFilters, setPendingFilters] = useState<DreFiltersType>({});
  const [appliedFilters, setAppliedFilters] = useState<DreFiltersType>({});
  const [activeTab, setActiveTab] = useState<'dashboard' | 'comparativo' | 'detalhe' | 'assistente'>('dashboard');
  const [mobileTab, setMobileTab] = useState<'resumo' | 'detalhe'>('resumo');
  const [isFilterBarOpen, setIsFilterBarOpen] = useState(false);
  const [exportTarget, setExportTarget] = useState<HTMLDivElement | null>(null);
  const isMobile = useIsMobile();

  // Lifted state for expense account sets (shared between Dashboard and Assistant)
  const {
    contasDespVar,
    contasDespFixas,
    excludedContasDespFixas,
    excludedContasDespVar,
    setContasDespVar,
    setContasDespFixas,
    setExcludedContasDespFixas,
    setExcludedContasDespVar,
  } = useDreExpenseAccountConfig();

  const anosFallback = useMemo(() => {
    const atual = new Date().getFullYear();
    return [atual + 1, atual, atual - 1, atual - 2, atual - 3].map(String);
  }, []);

  const filterOptions = useMemo(() => {
    if (!data) return { empresas: [], periodos: [], anos: anosFallback, grupos: [], codigos: [], codigoDescricaoMap: new Map<string, string>(), vendedoresInternos: [], vendedoresExternos: [], empresasVendedorInterno: [], empresasVendedorExterno: [] };
    return extractFilterOptions(data);
  }, [data, anosFallback]);

  // Filtrar dados usando filtros APLICADOS (não pendentes)
  const filteredData = useMemo(() => {
    if (!data) return [];
    return filterDreData(data, appliedFilters);
  }, [data, appliedFilters]);

  const indicators = useMemo(() => {
    if (filteredData.length === 0) return [];
    return calculateIndicators(filteredData);
  }, [filteredData]);

  const groupSummary = useMemo(() => {
    if (filteredData.length === 0) return [];
    return calculateGroupSummary(filteredData);
  }, [filteredData]);

  // Contagem de filtros ativos (usando filtros aplicados para exibição)
  const activeFiltersCount = [
    appliedFilters.empresa,
    appliedFilters.anos?.length,
    appliedFilters.meses?.length,
    appliedFilters.dataInicio || appliedFilters.dataFim,
    appliedFilters.grupos?.length,
    appliedFilters.codigos?.length,
    appliedFilters.vendedoresInternos?.length,
    appliedFilters.vendedoresExternos?.length,
    appliedFilters.empresasVendedorInterno?.length,
    appliedFilters.empresasVendedorExterno?.length,
  ].filter(Boolean).length;

  // Handler de busca - aplica filtros pendentes e colapsa a barra
  const handleSearch = useCallback(() => {
    setAppliedFilters(pendingFilters);
    markSearched();
    setIsFilterBarOpen(false);
  }, [pendingFilters, markSearched]);

  // Handler de limpar filtros
  const handleClearFilters = useCallback(() => {
    setPendingFilters({});
    setAppliedFilters({});
    setMobileTab('resumo');
    resetSearch();
  }, [resetSearch]);

  const showTabs = hasSearched && !isLoading && !isError && filteredData.length > 0;
  const hasActiveFilters = activeFiltersCount > 0;
  const filterForm = (
    <EnterpriseDreFilters
      anos={filterOptions.anos}
      codigos={filterOptions.codigos}
      codigoDescricaoMap={filterOptions.codigoDescricaoMap}
      empresas={filterOptions.empresas}
      empresasVendedorExterno={filterOptions.empresasVendedorExterno}
      empresasVendedorInterno={filterOptions.empresasVendedorInterno}
      filters={pendingFilters}
      grupos={filterOptions.grupos}
      onClear={hasActiveFilters ? handleClearFilters : undefined}
      onFiltersChange={setPendingFilters}
      onSearch={handleSearch}
      periodos={filterOptions.periodos}
      vendedoresExternos={filterOptions.vendedoresExternos}
      vendedoresInternos={filterOptions.vendedoresInternos}
    />
  );
  const refresh = (
    <WorkspaceIconButton label="Atualizar dados" onClick={() => refetch()} className="financial-filter-control">
      <RefreshCw aria-hidden="true" className="size-4" />
    </WorkspaceIconButton>
  );

  // Versão Mobile
  if (isMobile) {
    return (
      <Tabs
        value={mobileTab}
        onValueChange={(value) => setMobileTab(value as typeof mobileTab)}
        className="financial-workspace financial-mobile-workspace flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
      >
        <MobileHeader
          title="DRE"
          className="financial-mobile-header [&>div]:w-full"
          actions={
            <WorkspaceToolbar
              className="financial-toolbar w-full flex-nowrap"
              actions={
                <>
                  {refresh}
                  <Sheet open={isFilterBarOpen} onOpenChange={setIsFilterBarOpen}>
                    <SheetTrigger asChild>
                      <WorkspaceIconButton label="Abrir filtros" active={hasActiveFilters} className="financial-filter-control">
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
                </>
              }
            >
              {showTabs && (
                <FinanceiroTabsList label="Visões do DRE">
                  <TabsTrigger value="resumo" className="gap-1.5">
                    <LayoutDashboard aria-hidden="true" className="hidden size-4 shrink-0 sm:block" />
                    Resumo
                  </TabsTrigger>
                  <TabsTrigger value="detalhe" className="gap-1.5">
                    <Table aria-hidden="true" className="hidden size-4 shrink-0 sm:block" />
                    Detalhe
                  </TabsTrigger>
                </FinanceiroTabsList>
              )}
            </WorkspaceToolbar>
          }
        />

        {/* Conteúdo */}
        <div className="financial-data-viewport min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
          {!hasSearched ? (
            <div className="p-4">
              <FinanceiroSearchPrompt />
            </div>
          ) : isLoading ? (
            <div className="flex-1 flex items-center justify-center p-4">
              <LoadingState message="Carregando..." />
            </div>
          ) : isError ? (
            <div className="p-4">
              <ErrorState
                title="Erro ao carregar"
                message="Não foi possível carregar os dados."
                onRetry={() => refetch()}
              />
            </div>
          ) : !data || data.length === 0 ? (
            <div className="p-4">
              <EmptyState
                title="Sem dados"
                message="Nenhum dado disponível."
              />
            </div>
          ) : filteredData.length === 0 ? (
            <div className="p-4">
              <EmptyState
                title="Nenhum resultado"
                message="Nenhum dado encontrado com os filtros."
              />
            </div>
          ) : (
            <div className="financial-metric-strip min-w-0 max-w-full">
              <Suspense fallback={<DreTabFallback />}>
                <LazyDreMobileView
                  data={filteredData}
                  indicators={indicators}
                  groupSummary={groupSummary}
                />
              </Suspense>
            </div>
          )}
        </div>

        <MobileBottomNav />
      </Tabs>
    );
  }

  // Versão Desktop
  return (
    <div className="financial-workspace flex h-full min-h-0 min-w-0 max-w-full flex-1 overflow-hidden bg-background">
      <div className="enterprise-page-shell min-w-0 max-w-[1600px] overflow-hidden">
        <EnterprisePageHeader title="DRE" />
        <Tabs
          value={activeTab}
          onValueChange={(value) => setActiveTab(value as typeof activeTab)}
          className="flex min-h-0 min-w-0 max-w-full flex-1 flex-col gap-2 overflow-hidden"
        >
          <WorkspaceToolbar
            className="financial-toolbar flex-nowrap"
            actions={
              <>
                {refresh}
                <div ref={setExportTarget} className="empty:hidden" />
                <FinanceiroFilterPanel active={hasActiveFilters} open={isFilterBarOpen} onOpenChange={setIsFilterBarOpen}>
                  {filterForm}
                </FinanceiroFilterPanel>
              </>
            }
          >
            {showTabs && (
              <FinanceiroTabsList label="Visões do DRE">
                <TabsTrigger
                  value="dashboard"
                  className="h-8 gap-2 px-3"
                >
                  <LayoutDashboard aria-hidden="true" className="size-4 shrink-0" />
                  Visão Geral
                </TabsTrigger>
                <TabsTrigger
                  value="comparativo"
                  className="h-8 gap-2 px-3"
                >
                  <GitCompare aria-hidden="true" className="size-4 shrink-0" />
                  Comparativo
                </TabsTrigger>
                <TabsTrigger
                  value="detalhe"
                  className="h-8 gap-2 px-3"
                >
                  <Table aria-hidden="true" className="size-4 shrink-0" />
                  Detalhe
                </TabsTrigger>
                <TabsTrigger
                  value="assistente"
                  className="h-8 gap-2 px-3"
                >
                  <Bot aria-hidden="true" className="size-4 shrink-0" />
                  Assistente
                </TabsTrigger>
              </FinanceiroTabsList>
            )}
          </WorkspaceToolbar>

          {!hasSearched ? (
            <FinanceiroSearchPrompt />
          ) : isLoading ? (
            <LoadingState message="Carregando dados da DRE..." />
          ) : isError ? (
            <ErrorState
              title="Erro ao carregar DRE"
              message="Não foi possível carregar os dados da DRE. Verifique sua conexão e tente novamente."
              onRetry={() => refetch()}
            />
          ) : !data || data.length === 0 ? (
            <EmptyState
              title="Nenhum dado disponível"
              message="Não há dados de DRE disponíveis no momento."
            />
          ) : filteredData.length === 0 ? (
            <EmptyState
              title="Nenhum resultado"
              message="Nenhum dado encontrado com os filtros selecionados."
            />
          ) : (
            <>
              <div className="financial-metric-strip min-w-0 max-w-full overflow-x-auto">
                <DreIndicators indicators={indicators} />
              </div>

              <TabsContent value="dashboard" className="financial-data-viewport mt-0 min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
                <Suspense fallback={<DreTabFallback />}>
                  <LazyDreDashboard
                    data={filteredData}
                    groupSummary={groupSummary}
                    contasDespVar={contasDespVar}
                    contasDespFixas={contasDespFixas}
                    excludedContasDespFixas={excludedContasDespFixas}
                    excludedContasDespVar={excludedContasDespVar}
                    onContasDespVarChange={setContasDespVar}
                    onContasDespFixasChange={setContasDespFixas}
                    onExcludedContasDespFixasChange={setExcludedContasDespFixas}
                    onExcludedContasDespVarChange={setExcludedContasDespVar}
                  />
                </Suspense>
              </TabsContent>

              <TabsContent value="comparativo" className="financial-data-viewport mt-0 min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
                <Suspense fallback={<DreTabFallback />}>
                  <LazyDreComparativo data={filteredData} groupSummary={groupSummary} />
                </Suspense>
              </TabsContent>

              <TabsContent value="detalhe" className="financial-data-viewport mt-0 min-h-0 min-w-0 flex-1 overflow-auto">
                <Suspense fallback={<DreTabFallback />}>
                  <LazyDreGroupedTable data={filteredData} exportTarget={exportTarget} />
                </Suspense>
              </TabsContent>

              <TabsContent value="assistente" className="financial-data-viewport mt-0 min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
                <Suspense fallback={<DreTabFallback />}>
                  <LazyDreAssistant dreData={filteredData} indicators={indicators} contasDespVar={contasDespVar} contasDespFixas={contasDespFixas} onUpdateDespVar={setContasDespVar} onUpdateDespFixas={setContasDespFixas} />
                </Suspense>
              </TabsContent>
            </>
          )}
        </Tabs>
      </div>
    </div>
  );
}
