import { useMemo, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsTrigger } from '@/components/ui/tabs';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { useResumoComputed } from '@/hooks/useResumoData';
import { ResumoFilters } from '@/types/resumo';
import { ResumoVitalsKPIs } from '@/components/resumo/ResumoVitalsKPIs';
import { FunilCarteiraBar } from '@/components/resumo/FunilCarteiraBar';
import { AlertasCriticosBanner } from '@/components/resumo/AlertasCriticosBanner';
import { ProjecaoRecebimentosChart } from '@/components/resumo/ProjecaoRecebimentosChart';
import { AgingDetalhado } from '@/components/resumo/AgingDetalhado';
import { TopRiscoTable } from '@/components/resumo/TopRiscoTable';
import { PDDBreakdown } from '@/components/resumo/PDDBreakdown';
import { AnaliseClienteTab } from '@/components/resumo/AnaliseClienteTab';
import { FinanceiroFilterPanel } from '@/components/financeiro/FinanceiroFilterPanel';
import { FinanceiroTabsList } from '@/components/financeiro/FinanceiroTabsList';
import { ResumoFinanceiroFilters } from '@/components/financeiro/ResumoFinanceiroFilters';
import { WorkspaceIconButton, WorkspaceToolbar } from '@/components/enterprise/WorkspaceToolbar';
import { ResumoDuplicatasTable } from '@/components/resumo/ResumoDuplicatasTable';
import { AgenteCobrancaTab } from '@/components/resumo/AgenteCobrancaTab';
import { AcompanhamentoTab } from '@/components/resumo/AcompanhamentoTab';
import { PedidosAbertosTable } from '@/components/resumo/PedidosAbertosTable';
import { useCobrancaIntervencoes } from '@/hooks/useCobrancaIntervencoes';
import { EnterpriseBadge, EnterprisePageHeader } from '@/components/enterprise';
import { FinanceiroSearchPrompt } from '@/components/financeiro/FinanceiroSearchPrompt';
import { useFinanceiroSearch } from '@/contexts/FinanceiroSearchContext';
import { LoadingIndicator, LoadingState } from '@/components/common/LoadingState';


const initialFilters: ResumoFilters = {
  search: '',
  status: 'todos',
  empresa: 'todas',
  anos: [],
  meses: [],
  dataInicio: null,
  dataFim: null,
};

export default function ResumoPage() {
  const [filters, setFilters] = useState<ResumoFilters>(initialFilters);
  const [activeTab, setActiveTab] = useState('diagnostico');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { hasSearched, markSearched, resetSearch } = useFinanceiroSearch();
  const { pendentes } = useCobrancaIntervencoes();
  const {
    duplicatas,
    pedidos,
    kpis,
    clientesAnalytics,
    aging,
    projecao,
    pdd,
    alertas,
    filtradas,
    empresasDisponiveis,
    funil,
    isLoading,
    isFetching,
    error,
    offlineError,
    hasSource,
    refetch,
  } = useResumoComputed(filters);

  const handleFunilSelect = (estagio: 'EM_ABERTO' | 'FATURADO_A_RECEBER' | 'RECEBIDO') => {
    if (estagio === 'EM_ABERTO') setActiveTab('pedidos');
    else setActiveTab('duplicatas');
  };

  const anosDisponiveis = useMemo(() => (
    Array.from(new Set(duplicatas.map((d) => d.dataVencimento?.slice(0, 4)).filter(Boolean) as string[])).sort().reverse()
  ), [duplicatas]);

  const showResults = hasSearched && !isLoading && hasSource && !error;
  const hasActiveFilters = Boolean(
    filters.search || filters.status !== 'todos' || filters.empresa !== 'todas' ||
    filters.anos?.length || filters.meses?.length || filters.dataInicio || filters.dataFim,
  );

  return (
    <Tabs
      value={activeTab}
      onValueChange={setActiveTab}
      className="financial-workspace enterprise-page-shell financial-resumo-workspace financial-resumo-tabs w-full"
    >
      <EnterprisePageHeader title="Resumo Financeiro" />
      <WorkspaceToolbar
        className="financial-toolbar flex-nowrap"
        actions={
          <>
            <WorkspaceIconButton
              label="Atualizar"
              onClick={() => refetch()}
              disabled={isFetching || !hasSearched}
              aria-busy={isFetching || undefined}
              className="financial-filter-control"
            >
              {isFetching ? <LoadingIndicator size="sm" /> : <RefreshCw aria-hidden="true" className="size-4" />}
            </WorkspaceIconButton>
            <FinanceiroFilterPanel active={hasActiveFilters} open={filtersOpen} onOpenChange={setFiltersOpen} className="w-[min(30rem,calc(100vw-1rem))]">
              <ResumoFinanceiroFilters filters={filters} onChange={setFilters} empresas={empresasDisponiveis} anos={anosDisponiveis} />
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                {hasActiveFilters && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setFilters(initialFilters)}>Limpar filtros</Button>
                )}
                <Button type="button" variant="outline" size="sm" onClick={() => { setFilters(initialFilters); resetSearch(); }}>
                  Limpar
                </Button>
                <Button type="button" size="sm" onClick={() => { markSearched(); setFiltersOpen(false); }}>Buscar</Button>
              </div>
            </FinanceiroFilterPanel>
          </>
        }
      >
        {showResults && (
          <FinanceiroTabsList label="Visões do resumo financeiro">
            <TabsTrigger value="diagnostico">Diagnóstico</TabsTrigger>
            <TabsTrigger value="clientes">Análise de Cliente</TabsTrigger>
            <TabsTrigger value="duplicatas">Faturado a Receber ({duplicatas.length})</TabsTrigger>
            <TabsTrigger value="pedidos">Em Aberto ({pedidos.length})</TabsTrigger>
            <TabsTrigger value="agente">🤖 Agente</TabsTrigger>
            <TabsTrigger value="acompanhamento">
              📥 Acompanhamento
              {pendentes.length > 0 && (
                <EnterpriseBadge tone="negative" className="ml-1 h-5 px-1.5">{pendentes.length}</EnterpriseBadge>
              )}
            </TabsTrigger>
          </FinanceiroTabsList>
        )}
      </WorkspaceToolbar>

      {showResults && alertas.length > 0 && <AlertasCriticosBanner alertas={alertas} />}

      {hasSearched && !hasSource && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Fonte de dados não configurada</AlertTitle>
          <AlertDescription>
            Configure o JSON do módulo Resumo no cadastro da empresa para visualizar os dados.
          </AlertDescription>
        </Alert>
      )}

      {hasSearched && error && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Erro ao carregar dados</AlertTitle>
          <AlertDescription>{error.message}</AlertDescription>
        </Alert>
      )}

      {hasSearched && !error && offlineError && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Fonte externa indisponível</AlertTitle>
          <AlertDescription>
            O endpoint financeiro configurado não respondeu dados válidos. Os indicadores estão zerados até a API externa disponibilizar a rota.
          </AlertDescription>
        </Alert>
      )}

      {hasSearched && isLoading && (
        <LoadingState message="Carregando resumo financeiro" variant="content" className="min-h-[120px]" />
      )}

      {!hasSearched && <FinanceiroSearchPrompt />}

      {showResults && (
        <>
          <div className="financial-metric-strip min-w-0">
            <ResumoVitalsKPIs kpis={kpis} pdd={pdd} />
          </div>

          <FunilCarteiraBar segmentos={funil} onSelect={handleFunilSelect} />

          <TabsContent value="diagnostico" className="financial-data-viewport mt-2 min-h-0 flex-1 overflow-auto">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-7 space-y-4">
                <ProjecaoRecebimentosChart buckets={projecao} />
                <AgingDetalhado faixas={aging} />
                <PDDBreakdown pdd={pdd} />
              </div>
              <div className="lg:col-span-5 space-y-4">
                <TopRiscoTable clientes={clientesAnalytics} />
              </div>
            </div>
          </TabsContent>

          <TabsContent value="clientes" className="financial-data-viewport mt-2 min-h-0 flex-1 overflow-auto">
            <AnaliseClienteTab clientes={clientesAnalytics} duplicatas={duplicatas} pedidos={pedidos} empresas={empresasDisponiveis} />
          </TabsContent>

          <TabsContent value="duplicatas" className="financial-data-viewport mt-2 min-h-0 flex-1 space-y-3 overflow-auto">
            <ResumoDuplicatasTable duplicatas={filtradas} />
          </TabsContent>

          <TabsContent value="pedidos" className="financial-data-viewport mt-2 min-h-0 flex-1 overflow-auto">
            <PedidosAbertosTable pedidos={pedidos} />
          </TabsContent>

          <TabsContent value="agente" className="financial-data-viewport mt-2 min-h-0 flex-1 overflow-auto">
            <AgenteCobrancaTab duplicatas={duplicatas} />
          </TabsContent>

          <TabsContent value="acompanhamento" className="financial-data-viewport mt-2 min-h-0 flex-1 overflow-auto">
            <AcompanhamentoTab />
          </TabsContent>
        </>
      )}
    </Tabs>
  );
}
