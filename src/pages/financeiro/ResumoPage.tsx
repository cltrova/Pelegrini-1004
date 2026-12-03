import { useCallback, useMemo, useState } from 'react';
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
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { LoadingIndicator, LoadingState } from '@/components/common/LoadingState';
import { ErrorState } from '@/components/common/ErrorState';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { resolveCodEmpresaBiParam } from '@/utils/filialEndpoint';
import { filiaisDoResumo, ResumoDetalhesPreparados, useResumoDiagnosticoPreparado } from '@/components/resumo/ResumoDetalhesPreparados';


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
  const [aplicados, setAplicados] = useState<ResumoFilters>(initialFilters);
  const [atualizacao, setAtualizacao] = useState(0);
  const [activeTab, setActiveTab] = useState('diagnostico');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { hasSearched, markSearched, resetSearch } = useFinanceiroSearch();
  const { empresa, isMaster, usuarioId } = useEmpresaAtiva();
  const { filialAtiva } = useFilialSelecionada();
  const codigo = filialAtiva === 'transmissao' && ['1004', '10041'].includes(String(empresa?.cod_empresa_bi))
    ? '1004' : String(resolveCodEmpresaBiParam(empresa, filialAtiva) || '');
  const configuracao = import.meta.env.VITE_RESUMO_DETALHES_PREPARADOS;
  const acessoPreparado = Boolean(usuarioId && (isMaster || empresa?.modulo_resumo) && ['1004', '10041'].includes(codigo));
  const detalhesPreparados = acessoPreparado && (configuracao === 'true' || configuracao === codigo);
  const configuracaoTitulos = import.meta.env.VITE_RESUMO_TITULOS_PREPARADOS;
  const titulosPreparados = detalhesPreparados || (acessoPreparado && (configuracaoTitulos === 'true' || configuracaoTitulos === codigo));
  const [anosDosTitulos, setAnosDosTitulos] = useState<{ escopo: string; anos: string[] }>();
  const escopoDosTitulos = `${usuarioId}:${codigo}:${aplicados.empresa}`;
  const atualizarAnosDosTitulos = useCallback((anos: string[]) => {
    setAnosDosTitulos({ escopo: escopoDosTitulos, anos });
  }, [escopoDosTitulos]);
  const visaoPreparada = activeTab === 'duplicatas' && titulosPreparados ? 'duplicatas'
    : activeTab === 'pedidos' && detalhesPreparados ? 'pedidos' : null;
  const diagnosticoPreparado = detalhesPreparados && activeTab === 'diagnostico';
  const carteiraPreparada = detalhesPreparados && activeTab === 'clientes';
  const agentePreparado = titulosPreparados && activeTab === 'agente';
  const acompanhamentoDireto = titulosPreparados && activeTab === 'acompanhamento';
  const visaoLegada = !visaoPreparada && !diagnosticoPreparado && !carteiraPreparada && !agentePreparado && !acompanhamentoDireto;
  const diagnostico = useResumoDiagnosticoPreparado(codigo, usuarioId ?? '', aplicados.empresa, diagnosticoPreparado && hasSearched);
  const acompanhamento = useCobrancaIntervencoes();
  const { pendentes, refetch: atualizarIntervencoes } = acompanhamento;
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
  } = useResumoComputed(filters, visaoLegada);

  const handleFunilSelect = (estagio: 'EM_ABERTO' | 'FATURADO_A_RECEBER' | 'RECEBIDO') => {
    if (estagio === 'EM_ABERTO') setActiveTab('pedidos');
    else setActiveTab('duplicatas');
  };

  const anosDisponiveis = useMemo(() => (
    diagnostico.data?.anos ?? (anosDosTitulos?.escopo === escopoDosTitulos ? anosDosTitulos.anos : undefined) ??
    Array.from(new Set(duplicatas.map((d) => d.dataVencimento?.slice(0, 4)).filter(Boolean) as string[])).sort().reverse()
  ), [duplicatas, diagnostico.data?.anos, anosDosTitulos, escopoDosTitulos]);

  const showResults = hasSearched && visaoLegada && !isLoading && hasSource && !error;
  const showTabs = showResults || titulosPreparados;
  const painel = diagnosticoPreparado ? diagnostico.data : {
    kpis, clientes: clientesAnalytics, aging, projecao, pdd, alertas, funil,
  };
  const showPanels = showResults || (hasSearched && diagnosticoPreparado && !!painel);
  const atualizando = diagnosticoPreparado ? diagnostico.isFetching : visaoLegada && isFetching;
  const atualizar = () => {
    if (diagnosticoPreparado) void diagnostico.refetch();
    else if (visaoPreparada || carteiraPreparada || agentePreparado) setAtualizacao(n => n + 1);
    else if (acompanhamentoDireto) void atualizarIntervencoes();
    else void refetch();
  };
  const hasActiveFilters = Boolean(
    filters.search || filters.status !== 'todos' || filters.empresa !== 'todas' ||
    filters.anos?.length || filters.meses?.length || filters.dataInicio || filters.dataFim,
  );

  return (
    <Tabs
      value={activeTab}
      onValueChange={aba => {
        setActiveTab(aba);
        if (!hasSearched && titulosPreparados &&
            (['duplicatas', 'agente', 'acompanhamento'].includes(aba) ||
             (detalhesPreparados && ['pedidos', 'clientes'].includes(aba)))) {
          markSearched();
        }
      }}
      className="financial-workspace enterprise-page-shell financial-resumo-workspace financial-resumo-tabs w-full"
    >
      <EnterprisePageHeader title="Resumo Financeiro" />
      <WorkspaceToolbar
        className="financial-toolbar flex-nowrap"
        actions={
          <>
            <WorkspaceIconButton
              label="Atualizar"
              onClick={atualizar}
              disabled={atualizando || !hasSearched}
              aria-busy={atualizando || undefined}
              className="financial-filter-control"
            >
              {atualizando ? <LoadingIndicator size="sm" /> : <RefreshCw aria-hidden="true" className="size-4" />}
            </WorkspaceIconButton>
            <FinanceiroFilterPanel active={hasActiveFilters} open={filtersOpen} onOpenChange={setFiltersOpen} className="w-[min(30rem,calc(100vw-1rem))]">
              <ResumoFinanceiroFilters filters={filters} onChange={setFilters}
                empresas={titulosPreparados ? filiaisDoResumo(codigo) : empresasDisponiveis} anos={anosDisponiveis} />
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                {hasActiveFilters && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setFilters(initialFilters)}>Limpar filtros</Button>
                )}
                <Button type="button" variant="outline" size="sm" onClick={() => { setFilters(initialFilters); setAplicados(initialFilters); resetSearch(); }}>
                  Limpar
                </Button>
                <Button type="button" size="sm" onClick={() => { setAplicados(filters); markSearched(); setFiltersOpen(false); }}>Buscar</Button>
              </div>
            </FinanceiroFilterPanel>
          </>
        }
      >
        {showTabs && (
          <FinanceiroTabsList label="Visões do resumo financeiro">
            <TabsTrigger value="diagnostico">Diagnóstico</TabsTrigger>
            <TabsTrigger value="clientes">Análise de Cliente</TabsTrigger>
            <TabsTrigger value="duplicatas">Faturado a Receber{titulosPreparados ? '' : ` (${duplicatas.length})`}</TabsTrigger>
            <TabsTrigger value="pedidos">Em Aberto{titulosPreparados ? '' : ` (${pedidos.length})`}</TabsTrigger>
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

      {showPanels && painel && painel.alertas.length > 0 && <AlertasCriticosBanner alertas={painel.alertas} />}

      {hasSearched && visaoLegada && !hasSource && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Fonte de dados não configurada</AlertTitle>
          <AlertDescription>
            Configure o JSON do módulo Resumo no cadastro da empresa para visualizar os dados.
          </AlertDescription>
        </Alert>
      )}

      {hasSearched && visaoLegada && error && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Erro ao carregar dados</AlertTitle>
          <AlertDescription>{error.message}</AlertDescription>
        </Alert>
      )}

      {hasSearched && visaoLegada && !error && offlineError && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Fonte externa indisponível</AlertTitle>
          <AlertDescription>
            O endpoint financeiro configurado não respondeu dados válidos. Os indicadores estão zerados até a API externa disponibilizar a rota.
          </AlertDescription>
        </Alert>
      )}

      {hasSearched && ((visaoLegada && isLoading) || (diagnosticoPreparado && diagnostico.isLoading)) && (
        <LoadingState message="Carregando resumo financeiro" variant="content" className="min-h-[120px]" />
      )}

      {hasSearched && diagnosticoPreparado && diagnostico.error && <ErrorState
        title="Diagnóstico Financeiro indisponível" message={diagnostico.error.message} onRetry={atualizar} />}

      {!hasSearched && <FinanceiroSearchPrompt />}

      {hasSearched && visaoPreparada && usuarioId && (
        <TabsContent value={visaoPreparada} className="financial-data-viewport mt-2 min-h-0 flex-1 overflow-auto">
          <ResumoDetalhesPreparados key={JSON.stringify([codigo, usuarioId, visaoPreparada, aplicados])}
            visao={visaoPreparada === 'duplicatas' ? 'titulos' : 'lista-pedidos'}
            empresa={codigo} usuario={usuarioId} filtros={aplicados} atualizacao={atualizacao} onAnos={atualizarAnosDosTitulos} />
        </TabsContent>
      )}

      {hasSearched && carteiraPreparada && usuarioId && (
        <TabsContent value="clientes" className="financial-data-viewport mt-2 min-h-0 flex-1 overflow-auto">
          <AnaliseClienteTab key={`${codigo}:${usuarioId}`} clientes={[]} duplicatas={[]} empresas={filiaisDoResumo(codigo)}
            carteiraPreparada atualizacao={atualizacao} fontePerfil={{ empresa: codigo, usuario: usuarioId }} />
        </TabsContent>
      )}

      {hasSearched && agentePreparado && usuarioId && (
        <TabsContent value="agente" className="financial-data-viewport mt-2 min-h-0 flex-1 overflow-auto">
          <AgenteCobrancaTab key={`${codigo}:${usuarioId}`} duplicatas={[]} atualizacao={atualizacao}
            fonte={{ empresa: codigo, usuario: usuarioId }} />
        </TabsContent>
      )}

      {hasSearched && acompanhamentoDireto && (
        <TabsContent value="acompanhamento" className="financial-data-viewport mt-2 min-h-0 flex-1 overflow-auto">
          <AcompanhamentoTab {...acompanhamento} />
        </TabsContent>
      )}

      {showPanels && painel && (
        <>
          <div className="financial-metric-strip min-w-0">
            <ResumoVitalsKPIs kpis={painel.kpis} pdd={painel.pdd} />
          </div>

          <FunilCarteiraBar segmentos={painel.funil} onSelect={handleFunilSelect} />

          <TabsContent value="diagnostico" className="financial-data-viewport mt-2 min-h-0 flex-1 overflow-auto">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-7 space-y-4">
                <ProjecaoRecebimentosChart buckets={painel.projecao} />
                <AgingDetalhado faixas={painel.aging} />
                <PDDBreakdown pdd={painel.pdd} />
              </div>
              <div className="lg:col-span-5 space-y-4">
                <TopRiscoTable clientes={painel.clientes} />
              </div>
            </div>
          </TabsContent>

          {!carteiraPreparada && <TabsContent value="clientes" className="financial-data-viewport mt-2 min-h-0 flex-1 overflow-auto">
            <AnaliseClienteTab clientes={clientesAnalytics} duplicatas={duplicatas} pedidos={pedidos} empresas={empresasDisponiveis}
              fontePerfil={detalhesPreparados && usuarioId ? { empresa: codigo, usuario: usuarioId } : undefined} />
          </TabsContent>}

          <TabsContent value="duplicatas" className="financial-data-viewport mt-2 min-h-0 flex-1 space-y-3 overflow-auto">
            <ResumoDuplicatasTable duplicatas={filtradas} />
          </TabsContent>

          <TabsContent value="pedidos" className="financial-data-viewport mt-2 min-h-0 flex-1 overflow-auto">
            <PedidosAbertosTable pedidos={pedidos} />
          </TabsContent>

          {!agentePreparado && <TabsContent value="agente" className="financial-data-viewport mt-2 min-h-0 flex-1 overflow-auto">
            <AgenteCobrancaTab duplicatas={duplicatas} />
          </TabsContent>}

          {!acompanhamentoDireto && <TabsContent value="acompanhamento" className="financial-data-viewport mt-2 min-h-0 flex-1 overflow-auto">
            <AcompanhamentoTab {...acompanhamento} />
          </TabsContent>}
        </>
      )}
    </Tabs>
  );
}
