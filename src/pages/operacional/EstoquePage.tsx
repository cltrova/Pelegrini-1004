import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, RefreshCw, Search, X } from 'lucide-react';

import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { FilterDropdownChip, MultiSelectOptions, SingleSelectOptions } from '@/components/common/FilterDropdownChip';
import { LoadingIndicator, LoadingState } from '@/components/common/LoadingState';
import { WorkspaceIconButton, WorkspaceToolbar } from '@/components/enterprise/WorkspaceToolbar';
import { EstoqueCommandCenter } from '@/components/operacional/estoque/EstoqueCommandCenter';
import { GiroFilterPopover } from '@/components/operacional/estoque/GiroFilterPopover';
import { countVisibleGiroFilters, GIRO_STATUS_LABELS, summarizeVisibleGiroFilters } from '@/components/operacional/estoque/giroFilterPresentation';
import {
  EstoqueDataViewport,
  EstoqueWorkspace,
  EstoqueWorkspaceHeader,
} from '@/components/operacional/estoque/EstoqueWorkspace';
import { PelegriniTabs } from '@/components/pelegrini';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { useEstoqueData } from '@/hooks/useEstoqueData';
import type { GiroRecorte } from '@/hooks/estoquePreparado';
import type { EstoqueRecord, GiroFiltersState, GiroStatus, ViewMode } from '@/types/estoque';
import type { StockQuickFilter } from '@/components/operacional/estoque/estoqueIntelligence';
import { defaultStockPageQuery, type StockPageQuery } from '@/components/operacional/estoque/stockPagedApi';
import { toast } from 'sonner';

function calcDiasSemVenda(dataUltimaVenda: string | null): number {
  if (!dataUltimaVenda) return 9999;
  return Math.floor((Date.now() - new Date(dataUltimaVenda).getTime()) / (1000 * 60 * 60 * 24));
}

function exportToExcel(data: EstoqueRecord[]) {
  const header = ['Código', 'Produto', 'Marca', 'Fabricante', 'Nr Fabricante', 'Grupo', 'Filial', 'Curva', 'Qtd Estoque', 'Valor em Estoque', 'Custo Médio', 'Última Venda', 'Dias sem Venda'];
  const rows = data.map(r => [
    String(r.cod_produto), r.produto, r.marca, r.cod_fabricante, r.nr_fabricante, r.grupo, r.empresa, r.classe_abc,
    String(r.quantidade_estoque),
    r.valor_estoque.toFixed(2).replace('.', ','),
    r.custo_medio_consolidado === null ? '' : r.custo_medio.toFixed(2).replace('.', ','),
    r.data_ultima_venda ? new Date(r.data_ultima_venda).toLocaleDateString('pt-BR') : '—',
    String(calcDiasSemVenda(r.data_ultima_venda) === 9999 ? 'N/A' : calcDiasSemVenda(r.data_ultima_venda)),
  ]);
  const csvContent = [header, ...rows].map(r => r.map(c => `"${c}"`).join(';')).join('\n');
  const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `estoque_${new Date().toLocaleDateString('pt-BR').replace(/\//g, '-')}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  toast.success(`${data.length} itens exportados com sucesso!`);
}

const PERIODO_MESES_OPTIONS = [
  { value: 3, label: '3 meses' },
  { value: 6, label: '6 meses' },
  { value: 12, label: '12 meses' },
];
const STATUS_OPTIONS = [
  { key: 'atendendo' as GiroStatus, label: '🟢 Atendendo' },
  { key: 'alerta' as GiroStatus, label: '🟡 Alerta' },
  { key: 'faltando' as GiroStatus, label: '🔴 Faltando' },
  { key: 'excesso' as GiroStatus, label: '🔵 Excesso' },
];
const DEFAULT_GIRO_FILTERS: GiroFiltersState = {
  periodoMeses: 3, statusFilter: [], empresas: [], marcas: [], grupos: [], searchTerm: '',
};

const carregarEstoqueOverview = () => import('@/components/operacional/estoque/EstoqueOverview').then(({ EstoqueOverview }) => ({ default: EstoqueOverview }));
const carregarGiroEstoque = () => import('@/components/operacional/GiroEstoqueTab').then(({ GiroEstoqueTab }) => ({ default: GiroEstoqueTab }));
const LazyEstoqueOverview = lazy(carregarEstoqueOverview);
const LazyGiroEstoqueTab = lazy(carregarGiroEstoque);
const LazyEstoqueAssistantTab = lazy(() => import('@/components/operacional/EstoqueAssistantTab').then(({ EstoqueAssistantTab }) => ({ default: EstoqueAssistantTab })));

function EstoqueTabFallback() {
  return (
    <EstoqueDataViewport className="p-4">
      <LoadingState message="Carregando visão do estoque" variant="content" />
    </EstoqueDataViewport>
  );
}

type EstoqueTab = 'overview' | 'central' | 'giro' | 'assistente';

interface EstoquePageProps {
  initialTab?: EstoqueTab;
}

export function EstoqueProdutosPage({ initialTab = 'overview' }: EstoquePageProps) {
  const [overviewMonths, setOverviewMonths] = useState<number>();
  const [overviewFilters, setOverviewFilters] = useState({brand: '', group: '', branch: ''});
  const [giroFilters, setGiroFilters] = useState<GiroFiltersState>(DEFAULT_GIRO_FILTERS);
  const [activeTab, setActiveTab] = useState<EstoqueTab>(initialTab);
  const [viewActions, setViewActions] = useState<HTMLDivElement | null>(null);
  const [requestedQuickFilter, setRequestedQuickFilter] = useState<StockQuickFilter | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('consolidado');
  const [stockPageQuery, setStockPageQuery] = useState<StockPageQuery>(defaultStockPageQuery);
  const updateStockPageQuery = useCallback((next: StockPageQuery) => setStockPageQuery(current => JSON.stringify(current) === JSON.stringify(next) ? current : next), []);
  const [giroCompleto, setGiroCompleto] = useState(false);
  const [analiseGiroAberta, setAnaliseGiroAberta] = useState(false);
  const [ordemGiro, setOrdemGiro] = useState<GiroRecorte>({});
  const recorteGiro: GiroRecorte = { ...ordemGiro };
  if (giroFilters.marcas.length) recorteGiro.marcas = giroFilters.marcas;
  if (giroFilters.grupos.length) recorteGiro.grupos = giroFilters.grupos;
  if (giroFilters.empresas.length) recorteGiro.empresas = giroFilters.empresas;
  if (giroFilters.filialFisica) recorteGiro.filial = giroFilters.filialFisica;
  if (giroFilters.statusFilter.length) recorteGiro.status = giroFilters.statusFilter;
  if (giroFilters.searchTerm) recorteGiro.busca = giroFilters.searchTerm;
  const { periodMonths, usaGiroPreparado, giroAtual, usaAssistentePreparado, giroCompletoCarregado, giroCompletoErro,
    usaAnaliseGiroPreparada, analiseGiroAtual, erroAnaliseGiro, refetchAnaliseGiro,
    activeCompanyCode, consolidadoData, detalhadoData, giroData, overviewData, overviewError, overviewStatus,
    overviewLastUpdated, isLoading, isInitialLoading, empresa, sourceErrors, sourceStatus, sourceLastUpdated,
    lastSuccessfulUpdate, partialSources, recoveredSources, recoveryStatus, isFetching, refetch, isServerPagedStock,
    stockPage, stockPageLoading, stockColumnFiltersSupported } = useEstoqueData(
    activeTab === 'giro' ? giroFilters.periodoMeses : overviewMonths,
    activeTab, overviewFilters, viewMode, stockPageQuery, giroCompleto, recorteGiro, analiseGiroAberta);
  const { codEmpresaContexto, filialAtiva } = useFilialSelecionada();

  const [pendingGiro, setPendingGiro] = useState<GiroFiltersState>(DEFAULT_GIRO_FILTERS);
  const [requestedProductCode, setRequestedProductCode] = useState<string | null>(null);
  const [sourceNoticeDismissed, setSourceNoticeDismissed] = useState(false);

  useEffect(() => {
    if (!empresa?.modulo_operacional) return;
    if (activeTab === 'overview') void carregarEstoqueOverview().catch(() => {});
    if (activeTab === 'giro') void carregarGiroEstoque().catch(() => {});
  }, [activeTab, empresa?.modulo_operacional]);

  const estoqueData = useMemo(
    () => viewMode === 'consolidado' ? consolidadoData : detalhadoData,
    [consolidadoData, detalhadoData, viewMode],
  );
  const activeSource = activeTab === 'overview'
    ? 'consolidado'
    : activeTab === 'central' ? viewMode : 'giro';
  const activeSourceData = activeSource === 'consolidado'
    ? consolidadoData
    : activeSource === 'detalhado' ? detalhadoData : giroData;
  const isOverview = activeTab === 'overview';
  const hasCurrentViewData = (activeTab === 'giro' && Boolean(giroAtual)) || (isOverview ? Boolean(overviewData) : activeSourceData.length > 0 || Boolean(isServerPagedStock && stockPage));
  const branchKey = `${codEmpresaContexto ?? empresa?.cod_empresa_bi ?? 'empresa'}:${filialAtiva ?? 'sem-filial'}`;
  const activeSourceError = isOverview ? overviewError : sourceErrors?.[activeSource];
  const activeSourceState = isOverview
    ? overviewStatus
    : sourceStatus?.[activeSource];
  const stockSource = isOverview || activeSource === 'giro' ? null : activeSource;
  const stockData = stockSource === 'consolidado' ? consolidadoData : stockSource === 'detalhado' ? detalhadoData : [];
  const stockError = stockSource ? sourceErrors?.[stockSource] : null;
  const movementError = sourceErrors?.giro;
  const stockUnavailable = Boolean(stockError && stockData.length === 0);
  const movementUnavailable = Boolean(movementError);
  const overviewMovementIssue = false;
  const movementAvailable = !movementUnavailable && (
    sourceStatus?.giro === undefined || sourceStatus.giro === 'ready' || (sourceStatus.giro === 'fetching' && giroData.length > 0)
  );
  const detailedStockLoading = activeTab === 'central' && viewMode === 'detalhado'
    && sourceStatus?.detalhado === 'loading' && detalhadoData.length === 0;
  const movementLoading = !usaGiroPreparado && (activeTab === 'giro' || activeTab === 'assistente') && sourceStatus?.giro === 'loading' && giroData.length === 0;
  const overviewDependencyLoading = isOverview && overviewStatus === 'loading' && !overviewData;
  const activeSourceLoading = overviewDependencyLoading || (!isOverview && !hasCurrentViewData && !activeSourceError && (
    activeSourceState === 'loading'
    || ((activeSourceState === 'idle' || activeSourceState === undefined) && (isLoading || isInitialLoading))
  ));
  const partialStock = Boolean(stockSource && partialSources?.[stockSource]);
  const recoveredStock = Boolean(stockSource && recoveredSources?.[stockSource]);
  const recoveringStock = recoveryStatus === 'loading' && (partialStock || stockUnavailable);
  const activeSourceUnavailable = Boolean(activeSourceError && !hasCurrentViewData);
  const activeError = activeSourceUnavailable && !(stockSource && recoveringStock) ? activeSourceError : null;
  const sourceHasActiveIssue = Boolean(
    (activeSourceError && !recoveredStock) || partialStock || recoveringStock || overviewMovementIssue,
  );
  const activeSourceUpdate = isOverview ? overviewLastUpdated : sourceLastUpdated?.[activeSource];
  const displayedUpdate = sourceLastUpdated === undefined ? lastSuccessfulUpdate : activeSourceUpdate;
  const lastUpdateLabel = displayedUpdate
    ? `Atualizado as ${displayedUpdate.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
    : 'Aguardando primeira atualizacao';
  const sourceStateLabel = recoveringStock
    ? 'Recuperando estoque completo'
    : activeSourceUnavailable
      ? 'Estoque indisponivel'
      : overviewMovementIssue
        ? 'Movimentacoes indisponiveis'
      : recoveredStock
        ? 'Estoque recuperado'
      : partialStock
        ? 'Fonte parcial'
        : activeSourceError
          ? 'Ultimos dados preservados'
          : activeSourceState === 'fetching'
            ? 'Atualizando dados'
            : activeSourceState === 'ready'
              ? 'Dados atualizados'
              : 'Fonte aguardando consulta';

  const filterOptions = useMemo(() => giroAtual?.opcoes ?? ({
    marcas: [...new Set(estoqueData.map(r => r.marca))].sort(),
    grupos: [...new Set(estoqueData.map(r => (r.grupo && String(r.grupo).trim()) || 'Sem grupo'))].sort(),
  }), [estoqueData, giroAtual]);

  const applyGiroFilters = () => {
    setOrdemGiro(current => ({ ...current, offset: 0 }));
    setGiroFilters({ ...pendingGiro });
  };

  const filiaisGiro = giroAtual?.cod_empresas ?? [];
  const giroActiveCount = useMemo(() => countVisibleGiroFilters(giroFilters), [giroFilters]);
  const giroSummary = useMemo(() => summarizeVisibleGiroFilters(giroFilters), [giroFilters]);
  const pendingGiroCount = useMemo(() => countVisibleGiroFilters(pendingGiro), [pendingGiro]);

  const clearGiroFilters = () => {
    setOrdemGiro(current => ({ ...current, offset: 0 }));
    setPendingGiro(DEFAULT_GIRO_FILTERS);
    setGiroFilters(DEFAULT_GIRO_FILTERS);
  };

  const applyGiroStatusFilter = (statusFilter: GiroStatus[]) => {
    setOrdemGiro(current => ({ ...current, offset: 0 }));
    setPendingGiro(current => ({ ...current, statusFilter }));
    setGiroFilters(current => ({ ...current, statusFilter }));
  };

  const openProductFromAssistant = (productCode: string) => {
    setViewMode('consolidado');
    setRequestedProductCode(productCode);
    setActiveTab('central');
  };

  const openCentralFromOverview = (filter?: StockQuickFilter) => {
    setRequestedQuickFilter(filter ?? null);
    setActiveTab('central');
  };

  const sourceNoticeFingerprint = sourceHasActiveIssue
    ? [branchKey, activeSource, partialStock, recoveringStock, activeSourceError?.message, overviewMovementIssue ? movementError?.message : ''].join('|')
    : `healthy:${branchKey}:${activeSource}`;

  useEffect(() => {
    setSourceNoticeDismissed(false);
  }, [sourceNoticeFingerprint]);

  useEffect(() => {
    setGiroCompleto(false);
    setAnaliseGiroAberta(false);
    setOrdemGiro({});
    setOverviewMonths(undefined);
    setOverviewFilters({brand: '', group: '', branch: ''});
    setGiroFilters(DEFAULT_GIRO_FILTERS);
    setPendingGiro(DEFAULT_GIRO_FILTERS);
    setRequestedProductCode(null);
    setStockPageQuery(defaultStockPageQuery());
  }, [branchKey]);

  const sourceNotice = sourceHasActiveIssue && !sourceNoticeDismissed ? (
    <Alert className="shrink-0 rounded-none border-x-0 border-t-0 py-1.5" role="status">
      <AlertTriangle className="h-4 w-4" />
      <AlertTitle className="pr-10 text-xs">
        {recoveringStock ? 'Recuperando estoque completo' : partialStock ? 'Estoque parcial' : overviewMovementIssue ? 'Movimentacoes indisponiveis' : 'Dados com atualizacao pendente'}
      </AlertTitle>
      <AlertDescription className="pr-10 text-xs">
        {recoveringStock
          ? 'Reconstruindo o estoque pelo historico completo de movimentacoes.'
          : partialStock
          ? 'Exibindo produtos presentes no giro do periodo enquanto a fonte principal e recuperada.'
          : overviewMovementIssue
            ? 'Movimentacoes indisponiveis; indicadores da Visao geral podem estar incompletos.'
          : activeSource === 'giro'
            ? 'Movimentacoes indisponiveis; indicadores de giro podem estar incompletos.'
            : 'Os ultimos dados carregados foram preservados e podem estar desatualizados.'}
        <Button aria-busy={isFetching || undefined} variant="ghost" size="sm" className="ml-2 h-7 min-w-32" disabled={isFetching} onClick={() => { void refetch(); }}>
          {isFetching ? <LoadingIndicator size="sm" className="mr-1" /> : <RefreshCw aria-hidden="true" className="mr-1 h-3.5 w-3.5" />}
          Tentar novamente
        </Button>
      </AlertDescription>
      <Button
        aria-label="Fechar aviso da fonte"
        className="absolute right-2 top-1.5 h-7 w-7"
        onClick={() => setSourceNoticeDismissed(true)}
        size="icon"
        type="button"
        variant="ghost"
      >
        <X aria-hidden="true" className="h-3.5 w-3.5" />
      </Button>
    </Alert>
  ) : null;

  const companyContextLoading = !empresa && (isLoading || isInitialLoading);

  if (companyContextLoading || (!usaGiroPreparado && activeSourceLoading && isLoading && !detailedStockLoading && !movementLoading)) {
    return (
      <EstoqueWorkspace>
        <EstoqueDataViewport className="p-4"><LoadingState variant="content" /></EstoqueDataViewport>
      </EstoqueWorkspace>
    );
  }

  if (!empresa?.modulo_operacional) {
    return (
      <div className="p-6">
        <EmptyState message="O módulo Operacional não está ativado para esta empresa." />
      </div>
    );
  }

  if (activeSourceLoading && !usaGiroPreparado && !detailedStockLoading && !movementLoading) {
    return (
      <EstoqueWorkspace>
        <EstoqueDataViewport
          className="p-4"
        >
          <LoadingState
            message={isOverview ? 'Carregando dados para Visao geral' : 'Carregando dados completos do estoque'}
            variant="content"
          />
        </EstoqueDataViewport>
      </EstoqueWorkspace>
    );
  }

  return (
    <EstoqueWorkspace className="bg-background">
      <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value as EstoqueTab)} className="contents">
        <EstoqueWorkspaceHeader>
          <WorkspaceToolbar className="w-full [&>div:first-child]:basis-28" actions={(
            <>
              <span
                aria-label={`Estado da fonte de estoque: ${sourceStateLabel}`}
                className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-500 data-[issue=true]:bg-amber-500"
                data-issue={sourceHasActiveIssue || undefined}
                role="status"
                title={sourceStateLabel}
              />
              <span className="hidden shrink-0 text-xs tabular-nums text-muted-foreground lg:inline">{lastUpdateLabel}</span>
              <WorkspaceIconButton
                aria-busy={isFetching || undefined}
                disabled={isFetching}
                label="Atualizar dados do estoque"
                onClick={() => { void refetch(); }}
              >
                {isFetching
                  ? <LoadingIndicator size="sm" />
                  : <RefreshCw aria-hidden="true" className="h-4 w-4" />}
              </WorkspaceIconButton>
              <div className="contents" ref={setViewActions} />
            </>
          )}>
            <PelegriniTabs
              ariaLabel="Visões do estoque"
              className="estoque-tabs"
              value={activeTab}
              onValueChange={value => setActiveTab(value as EstoqueTab)}
              items={[
                { value: 'overview', label: 'Visão geral' },
                { value: 'central', label: 'Central de Estoque' },
                { value: 'giro', label: 'Giro de Estoque' },
                { value: 'assistente', label: 'Assistente' },
              ]}
            />
          </WorkspaceToolbar>
        </EstoqueWorkspaceHeader>

        {detailedStockLoading ? (
          <EstoqueDataViewport className="p-4">
            <LoadingState message="Carregando dados detalhados do estoque" variant="content" />
          </EstoqueDataViewport>
        ) : movementLoading ? (
          <EstoqueDataViewport className="p-4">
            <LoadingState message="Carregando movimentacoes do estoque" variant="content" />
          </EstoqueDataViewport>
        ) : activeError ? (
          <EstoqueDataViewport className="p-4" role="alert">
            <ErrorState
              title="Estoque indisponivel"
              message={`${activeError.message} Os dados nao puderam ser consultados; isso nao significa estoque zerado.`}
              onRetry={isFetching ? undefined : () => { void refetch(); }}
            />
            {isFetching && (
              <LoadingState
                className="w-full p-3"
                message="Consultando novamente"
                size="sm"
                variant="inline"
              />
            )}
          </EstoqueDataViewport>
        ) : (
          <>
        <TabsContent className="m-0 min-h-0 flex-1 data-[state=active]:flex data-[state=active]:flex-col" aria-labelledby="pelegrini-tab-central" id="pelegrini-tabpanel-central" value="central">
          {recoveringStock && estoqueData.length === 0 ? (
            <EstoqueDataViewport
              className="p-4"
            >
              {sourceNotice}
              <LoadingState message="Recuperando dados completos do estoque" variant="content" />
            </EstoqueDataViewport>
          ) : (
            <EstoqueCommandCenter
              actionsContainer={viewActions}
              stockData={estoqueData}
              movementData={giroData}
              serverPaged={isServerPagedStock}
              serverPage={isServerPagedStock ? stockPage : undefined}
              serverPageLoading={stockPageLoading}
              stockColumnFiltersSupported={stockColumnFiltersSupported}
              stockPageQuery={stockPageQuery}
              onStockPageQueryChange={updateStockPageQuery}
              movementAvailable={movementAvailable}
              branchKey={branchKey}
              viewMode={viewMode}
              onViewModeChange={mode => { setStockPageQuery(current => ({ ...current, page: 1 })); setViewMode(mode); }}
              onExport={exportToExcel}
              requestedProductCode={requestedProductCode}
              onRequestedProductHandled={() => setRequestedProductCode(null)}
              sourceNotice={sourceNotice}
              requestedQuickFilter={requestedQuickFilter}
              onRequestedQuickFilterHandled={() => setRequestedQuickFilter(null)}
            />
          )}
        </TabsContent>

        <TabsContent className="m-0 min-h-0 flex-1 overflow-hidden data-[state=active]:flex data-[state=active]:flex-col" aria-labelledby="pelegrini-tab-overview" id="pelegrini-tabpanel-overview" value="overview">
          {sourceNotice}
          <Suspense fallback={<EstoqueTabFallback />}>
            <LazyEstoqueOverview
              activeCompanyCode={activeCompanyCode}
              actionsContainer={viewActions}
              isFetching={isFetching}
              months={periodMonths}
              onPeriodChange={setOverviewMonths}
              movementData={giroData}
              onOpenCentral={openCentralFromOverview}
              stockData={consolidadoData}
              precomputed={overviewData}
              onFilterChange={setOverviewFilters}
            />
          </Suspense>
        </TabsContent>

        <TabsContent className="m-0 min-h-0 flex-1 overflow-hidden data-[state=active]:flex data-[state=active]:flex-col" aria-labelledby="pelegrini-tab-giro" id="pelegrini-tabpanel-giro" value="giro">
          <Suspense fallback={<EstoqueTabFallback />}>
            <LazyGiroEstoqueTab
              prepared={usaGiroPreparado && !giroCompleto ? giroAtual : undefined}
              busy={usaGiroPreparado && (giroCompleto ? !giroCompletoCarregado : !giroAtual)}
              loadError={usaGiroPreparado ? (giroCompleto ? giroCompletoErro : !giroAtual ? sourceErrors?.giro : null)?.message : undefined}
              onRetry={usaGiroPreparado && !giroCompleto ? () => { void refetch(); } : undefined}
              onRequestFull={usaGiroPreparado && !usaAnaliseGiroPreparada ? () => setGiroCompleto(true) : undefined}
              onAnalysisChange={usaAnaliseGiroPreparada ? setAnaliseGiroAberta : undefined}
              analisePreparada={usaAnaliseGiroPreparada ? analiseGiroAtual : undefined}
              erroAnalise={usaAnaliseGiroPreparada ? erroAnaliseGiro?.message : undefined}
              onRetryAnalysis={usaAnaliseGiroPreparada ? () => { void refetchAnaliseGiro(); } : undefined}
              onQueryChange={usaGiroPreparado && !giroCompleto ? (v) => setOrdemGiro(old => ({ ...old, ...v })) : undefined}
              activeCompanyCode={activeCompanyCode}
              giroData={giroData}
              estoqueData={estoqueData}
              filters={giroFilters}
              onStatusFilterChange={applyGiroStatusFilter}
              toolbarContent={(
              <>
                <div className="relative min-w-[10rem] flex-1 sm:max-w-md">
                  <Search aria-hidden="true" className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    aria-label="Buscar produtos no giro"
                    className="h-8 pl-8"
                    placeholder="Buscar produto, fabricante, marca..."
                    value={pendingGiro.searchTerm}
                    onChange={(event) => setPendingGiro(filters => ({ ...filters, searchTerm: event.target.value }))}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') applyGiroFilters();
                    }}
                  />
                </div>
                {viewActions && createPortal(
                <GiroFilterPopover
                  appliedCount={giroActiveCount}
                  appliedSummary={giroSummary}
                  onApply={applyGiroFilters}
                  onClear={clearGiroFilters}
                  pendingCount={pendingGiroCount}
                >
              <FilterDropdownChip label="Período" displayValue={pendingGiro.periodoMeses ? `${pendingGiro.periodoMeses} meses` : 'Todo o histórico'} isActive={false} onClear={() => setPendingGiro(filters => ({ ...filters, periodoMeses: 3 }))}>
                <SingleSelectOptions options={[
                  ...(activeCompanyCode === '1004' ? PERIODO_MESES_OPTIONS : PERIODO_MESES_OPTIONS.slice(0, 1)),
                  ...(usaAnaliseGiroPreparada ? [{ value: 0, label: 'Todo o histórico' }] : []),
                ]} selected={pendingGiro.periodoMeses} onChange={(value) => setPendingGiro(filters => ({ ...filters, periodoMeses: Number(value) }))} />
              </FilterDropdownChip>
              {usaAnaliseGiroPreparada && filiaisGiro.length > 1 && (
                <FilterDropdownChip label="Filial" displayValue={pendingGiro.filialFisica ? `Filial ${pendingGiro.filialFisica}` : 'Todas'}
                  isActive={Boolean(pendingGiro.filialFisica)} onClear={() => setPendingGiro(filters => ({ ...filters, filialFisica: undefined }))}>
                  <SingleSelectOptions options={[{ value: 0, label: 'Todas' }, ...filiaisGiro.map(codigo => ({ value: codigo, label: `Filial ${codigo}` }))]}
                    selected={pendingGiro.filialFisica ?? 0} onChange={(codigo: number) => setPendingGiro(filters => ({ ...filters, filialFisica: codigo || undefined }))} />
                </FilterDropdownChip>
              )}
              <FilterDropdownChip label="Status" displayValue={pendingGiro.statusFilter.length > 0 ? pendingGiro.statusFilter.map(status => GIRO_STATUS_LABELS[status]).join(', ') : 'Todos'} isActive={pendingGiro.statusFilter.length > 0} onClear={() => setPendingGiro(filters => ({ ...filters, statusFilter: [] }))}>
                <MultiSelectOptions options={STATUS_OPTIONS.map(option => option.label)} selected={pendingGiro.statusFilter.map(status => STATUS_OPTIONS.find(option => option.key === status)?.label || '')} onChange={(labels) => { const statuses = labels.map(label => STATUS_OPTIONS.find(option => option.label === label)?.key).filter(Boolean) as GiroStatus[]; setPendingGiro(filters => ({ ...filters, statusFilter: statuses })); }} allLabel="Todos" />
              </FilterDropdownChip>
              <FilterDropdownChip label="Marca" displayValue={pendingGiro.marcas.length > 0 ? `${pendingGiro.marcas.length} selecionada(s)` : 'Todas'} isActive={pendingGiro.marcas.length > 0} onClear={() => setPendingGiro(filters => ({ ...filters, marcas: [] }))}>
                <MultiSelectOptions options={filterOptions.marcas} selected={pendingGiro.marcas} onChange={(value) => setPendingGiro(filters => ({ ...filters, marcas: value }))} searchable allLabel="Todas" />
              </FilterDropdownChip>
              <FilterDropdownChip label="Grupo" displayValue={pendingGiro.grupos.length > 0 ? `${pendingGiro.grupos.length} selecionado(s)` : 'Todos'} isActive={pendingGiro.grupos.length > 0} onClear={() => setPendingGiro(filters => ({ ...filters, grupos: [] }))}>
                <MultiSelectOptions options={filterOptions.grupos} selected={pendingGiro.grupos} onChange={(value) => setPendingGiro(filters => ({ ...filters, grupos: value }))} searchable allLabel="Todos" />
              </FilterDropdownChip>
                </GiroFilterPopover>,
                viewActions)}
              </>
              )}
            />
          </Suspense>
        </TabsContent>

        <TabsContent className="m-0 min-h-0 flex-1 overflow-hidden data-[state=active]:flex data-[state=active]:flex-col" aria-labelledby="pelegrini-tab-assistente" id="pelegrini-tabpanel-assistente" value="assistente">
          <Suspense fallback={<EstoqueTabFallback />}>
            <LazyEstoqueAssistantTab key={activeCompanyCode} preparada={usaAssistentePreparado}
              giroData={giroData} estoqueData={estoqueData} onProductAction={openProductFromAssistant} />
          </Suspense>
        </TabsContent>
          </>
        )}
      </Tabs>
    </EstoqueWorkspace>
  );
}

export default function EstoquePage(props: EstoquePageProps) {
  return <EstoqueProdutosPage {...props} />;
}
