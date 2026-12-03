import { lazy, Suspense, useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { isCliente1004 } from '@/config/cliente1004';
import { AppErrorBoundary } from '@/components/common/AppErrorBoundary';
import { normalizeState } from '@/components/comercial/geografia/geoMapData';
import { useQueryClient } from '@tanstack/react-query';
import { carteiraGeografica } from '@/components/comercial/geografia/geoCommercialInsights';
import { useHistoricoGeograficoPreparado } from '@/hooks/useHistoricoGeograficoPreparado';
import { useCarteiraPreparada } from '@/hooks/useCarteiraPreparada';
import { useComercialData } from '@/hooks/useComercialData';
import type { FilialDashboardPedidos } from '@/hooks/useDashboardPedidosPreparados';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { formatCurrency, formatPercent } from '@/utils/formatters';
import { LoadingIndicator, LoadingState } from '@/components/common/LoadingState';
import { ErrorState } from '@/components/common/ErrorState';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  TrendingUp,
  TrendingDown,
  MapPin,
  AlertTriangle,
  Sparkles,
  Target,
  ArrowUpRight,
  ArrowDownRight,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from 'recharts';
import { cn } from '@/lib/utils';
import {
  EnterpriseBadge,
  EnterpriseDataPanel,
  EnterpriseMetricCard,
  EnterpriseSearchFilter,
  EnterpriseTbody,
  EnterpriseTd,
  EnterpriseTh,
  EnterpriseThead,
  EnterpriseTr,
} from '@/components/enterprise';
import { EnterpriseComercialFilters } from '@/components/comercial/EnterpriseComercialFilters';
import { WorkspaceIconButton, WorkspaceToolbar } from '@/components/enterprise/WorkspaceToolbar';
import {
  ComercialCommandBar,
  ComercialCompactPage,
  ComercialDataViewport,
  ComercialMetricStrip,
} from '@/components/comercial/compact';
import type { ComercialFilters as ComercialFiltersType } from '@/types/comercial';

// Paleta enterprise: usa primário do sistema + neutros + status colors.
// Para itens secundários no ranking usamos variações sutis em torno do primário.
const RANK_COLORS = [
  'hsl(var(--primary))',
  'hsl(217, 70%, 55%)',
  'hsl(217, 50%, 48%)',
  'hsl(217, 35%, 42%)',
  'hsl(217, 22%, 38%)',
  'hsl(217, 18%, 45%)',
  'hsl(217, 15%, 50%)',
  'hsl(217, 12%, 55%)',
  'hsl(217, 10%, 60%)',
  'hsl(217, 8%, 62%)',
];

const GeografiaGerencialPage = lazy(() => import('./GeografiaGerencialPage'));
const ClientesGeografiaComercial = lazy(() => import('./ClientesGeografiaComercial'));
const abasClientes = ['ranking', 'evolucao', 'insights', 'geografica'];

const ANOS_DISPONIVEIS = ['2023', '2024', '2025', '2026'];
const CLIENTES_PER_PAGE = 50;

const hoje = new Date();
const anoAtual = String(hoje.getFullYear());
const mesAtual = String(hoje.getMonth() + 1).padStart(2, '0');

const filtrosIniciais: ComercialFiltersType = {
  anos: [anoAtual],
  meses: [mesAtual],
  periodo: {
    inicio: `${anoAtual}-${mesAtual}-01`,
    fim: `${anoAtual}-${mesAtual}-${String(hoje.getDate()).padStart(2, '0')}`,
  },
  status: 'todos',
};

function AtivarCarteiraParaGeografia({ setAtiva }: { setAtiva: (ativa: boolean) => void }) {
  useEffect(() => {
    setAtiva(true);
    return () => setAtiva(false);
  }, [setAtiva]);
  return null;
}

/* ------------------------------------------------------------------ */
/* Página                                                              */
/* ------------------------------------------------------------------ */
export default function ClientesPage() {
  const [geographyActions, setGeographyActions] = useState<HTMLDivElement | null>(null);
  const queryClient = useQueryClient();
  const { codEmpresaAtiva, isLoading: isLoadingEmpresa } = useEmpresaAtiva();
  const { filialAtiva } = useFilialSelecionada();
  const [searchTerm, setSearchTerm] = useState('');
  const [rankingPage, setRankingPage] = useState(1);
  const { user, isMaster, isGerencial } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const aba = searchParams.get('aba') ?? '';
  const activeTab = abasClientes.includes(aba) ? aba : 'ranking';
  const isGeographicTab = activeTab === 'geografica';
  const canViewDetailedGeography = isCliente1004(codEmpresaAtiva) && (isMaster || isGerencial);
  const [geografiaUsaCarteira, setGeografiaUsaCarteira] = useState(false);
  const consultarCarteira = !isGeographicTab || !canViewDetailedGeography || geografiaUsaCarteira;

  function selectTab(value: string) {
    setSearchParams(params => {
      const next = new URLSearchParams(params);
      if (value === 'ranking') next.delete('aba');
      else next.set('aba', value);
      return next;
    }, { replace: true });
  }

  const [pendingFilters, setPendingFilters] = useState<ComercialFiltersType>(filtrosIniciais);
  const [appliedFilters, setAppliedFilters] = useState<ComercialFiltersType>(filtrosIniciais);

  const escopo: FilialDashboardPedidos | undefined = isCliente1004(codEmpresaAtiva) && filialAtiva === 'chevrolet'
    ? { empresa: '10041', filial: 2 }
    : codEmpresaAtiva === '1004' && filialAtiva === 'transmissao'
      ? { empresa: '1004', filial: 1 } : undefined;
  const configuracao = import.meta.env.VITE_CARTEIRA_PREPARADA;
  const usarCarteiraPreparada = !!user && (isMaster || isGerencial) && !!escopo && consultarCarteira
    && (configuracao === 'true' || configuracao === escopo.empresa)
    && !!appliedFilters.periodo && !appliedFilters.cliente && !appliedFilters.uf;
  const vendedores = appliedFilters.vendedores?.length ? appliedFilters.vendedores
    : appliedFilters.vendedor ? [appliedFilters.vendedor] : [];
  const usarGeografiaPreparada = isGeographicTab && usarCarteiraPreparada;
  const historicoGeografico = useHistoricoGeograficoPreparado(usarGeografiaPreparada ? escopo : undefined,
    user?.id, appliedFilters.periodo, vendedores.map(String));
  const clientesGeograficos = useMemo(() => carteiraGeografica(historicoGeografico.data), [historicoGeografico.data]);
  const preparado = useCarteiraPreparada(usarCarteiraPreparada && !usarGeografiaPreparada ? escopo : undefined, user?.id,
    appliedFilters.periodo, vendedores.map(String));
  const legado = useComercialData(appliedFilters, {
    enabled: consultarCarteira && !usarCarteiraPreparada, consultarDevolucoes: false,
  });
  const carteira = usarCarteiraPreparada ? preparado.data : undefined;
  const clientesPerformance = usarCarteiraPreparada ? carteira?.clientes ?? [] : legado.clientesPerformance;
  const pedidos = legado.pedidos;
  const ufsUnicas = usarCarteiraPreparada ? carteira?.ufsUnicas ?? [] : legado.ufsUnicas;
  const totalClientes = usarCarteiraPreparada ? clientesPerformance.length : legado.kpis.qtdClientes;
  const vendedoresDisponiveis = usarGeografiaPreparada ? historicoGeografico.data?.vendedoresDisponiveis ?? []
    : usarCarteiraPreparada ? carteira?.vendedoresDisponiveis ?? [] : legado.vendedoresDisponiveis;
  const { isLoading, isFetching, error } = usarGeografiaPreparada ? historicoGeografico : usarCarteiraPreparada ? preparado : legado;

  const hasChanges = JSON.stringify(pendingFilters) !== JSON.stringify(appliedFilters);

  const handleBuscar = useCallback(() => {
    setAppliedFilters(pendingFilters);
    setRankingPage(1);
  }, [pendingFilters]);

  const handleClearFilters = useCallback(() => {
    setPendingFilters(filtrosIniciais);
    setAppliedFilters(filtrosIniciais);
    setRankingPage(1);
  }, []);

  const clientesFiltrados = clientesPerformance.filter(c =>
    c.razao.toLowerCase().includes(searchTerm.toLowerCase()) ||
    (c.fantasia?.toLowerCase().includes(searchTerm.toLowerCase()))
  );
  const totalRankingPages = Math.max(1, Math.ceil(clientesFiltrados.length / CLIENTES_PER_PAGE));
  const currentRankingPage = Math.min(rankingPage, totalRankingPages);
  const rankingStartIndex = (currentRankingPage - 1) * CLIENTES_PER_PAGE;
  const clientesDaPagina = clientesFiltrados.slice(rankingStartIndex, rankingStartIndex + CLIENTES_PER_PAGE);
  const rankingRangeStart = clientesFiltrados.length === 0 ? 0 : rankingStartIndex + 1;
  const rankingRangeEnd = Math.min(rankingStartIndex + CLIENTES_PER_PAGE, clientesFiltrados.length);
  const rankingViewportKey = `${currentRankingPage}:${searchTerm}:${JSON.stringify(appliedFilters)}`;

  const handleSearchChange = useCallback((value: string) => {
    setSearchTerm(value);
    setRankingPage(1);
  }, []);

  const distribuicaoPorUF = useMemo(() => {
    const ufMap = new Map<string, number>();
    let totalGeral = 0;
    clientesPerformance.forEach(c => {
      const uf = normalizeState(c.uf) ?? 'N/D';
      ufMap.set(uf, (ufMap.get(uf) || 0) + c.faturamentoLiquido);
      totalGeral += c.faturamentoLiquido;
    });
    return Array.from(ufMap.entries())
      .map(([uf, valor]) => ({
        uf,
        valor,
        percentual: totalGeral > 0 ? (valor / totalGeral) * 100 : 0,
      }))
      .sort((a, b) => b.valor - a.valor);
  }, [clientesPerformance]);

  const top5Codigos = clientesPerformance.slice(0, 5).map(c => c.codigo);
  const evolucaoTop5 = useMemo(() => {
    if (usarCarteiraPreparada) return carteira?.evolucaoTop5 ?? [];
    const mesMap = new Map<string, Record<string, number>>();
    pedidos.filter(p => top5Codigos.includes(p.cliente_codigo)).forEach(p => {
      const mes = p.data_pedido.substring(0, 7);
      const clienteKey = String(p.cliente_codigo);
      const existing = mesMap.get(mes) || {};
      existing[clienteKey] = (existing[clienteKey] || 0) + (p.valor_liquido || 0);
      mesMap.set(mes, existing);
    });
    return Array.from(mesMap.entries())
      .map(([mes, valores]) => {
        const total = Object.values(valores).reduce((a, b) => a + b, 0);
        return { mes, total, ...valores };
      })
      .sort((a, b) => a.mes.localeCompare(b.mes));
  }, [pedidos, top5Codigos, usarCarteiraPreparada, carteira?.evolucaoTop5]);

  const evolucaoStats = useMemo(() => {
    if (evolucaoTop5.length < 1) return null;
    const ultimo = evolucaoTop5[evolucaoTop5.length - 1]?.total || 0;
    const anterior = evolucaoTop5[evolucaoTop5.length - 2]?.total || 0;
    const delta = anterior > 0 ? ((ultimo - anterior) / anterior) * 100 : 0;
    const maxMes = evolucaoTop5.reduce((m, c) => (c.total > m.total ? c : m), evolucaoTop5[0]);
    const total = evolucaoTop5.reduce((a, b) => a + b.total, 0);
    return { ultimo, anterior, delta, maxMes, total };
  }, [evolucaoTop5]);

  const clientesEmRisco = useMemo(() => {
    const limite = new Date(hoje.getFullYear(), hoje.getMonth() - 3, 1);
    return clientesPerformance.filter(c => {
      if (!c.ultimaCompra) return true;
      return new Date(c.ultimaCompra) < limite;
    }).slice(0, 10);
  }, [clientesPerformance]);

  const novosClientes = useMemo(() => {
    const limite = new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1);
    return clientesPerformance.filter(c => {
      if (!c.primeiraCompra) return false;
      return new Date(c.primeiraCompra) >= limite;
    });
  }, [clientesPerformance]);

  const insightsIA = useMemo(() => {
    const arr: { tipo: 'risco' | 'oportunidade' | 'alerta' | 'tendencia'; titulo: string; descricao: string; icon: React.ReactNode; tone: 'success' | 'warning' | 'danger' | 'default' }[] = [];
    const top3 = clientesPerformance.slice(0, 3);
    const totalFat = clientesPerformance.reduce((a, b) => a + b.faturamentoLiquido, 0);
    const concentracao = top3.reduce((a, b) => a + b.faturamentoLiquido, 0);
    const pctConc = totalFat > 0 ? (concentracao / totalFat) * 100 : 0;
    if (pctConc > 40) {
      arr.push({
        tipo: 'alerta',
        titulo: 'Alta concentração de receita',
        descricao: `Os top 3 clientes representam ${pctConc.toFixed(1)}% do faturamento. Considere diversificar a base.`,
        icon: <AlertTriangle className="h-4 w-4" />,
        tone: 'warning',
      });
    }
    if (clientesEmRisco.length > 0) {
      const valorRisco = clientesEmRisco.reduce((a, b) => a + b.faturamentoLiquido, 0);
      arr.push({
        tipo: 'risco',
        titulo: `${clientesEmRisco.length} clientes em risco`,
        descricao: `Sem compras há 3+ meses · ${formatCurrency(valorRisco, true)} em receita histórica em risco.`,
        icon: <TrendingDown className="h-4 w-4" />,
        tone: 'danger',
      });
    }
    if (novosClientes.length > 0) {
      arr.push({
        tipo: 'oportunidade',
        titulo: `${novosClientes.length} novos clientes captados`,
        descricao: `Atenção pós-venda nos próximos 30 dias pode aumentar a retenção em até 25%.`,
        icon: <Sparkles className="h-4 w-4" />,
        tone: 'success',
      });
    }
    const topUf = distribuicaoPorUF[0];
    if (topUf && topUf.percentual > 35) {
      arr.push({
        tipo: 'tendencia',
        titulo: `${topUf.uf} lidera com ${topUf.percentual.toFixed(1)}%`,
        descricao: `Concentração geográfica acima do ideal. Avalie expansão regional para reduzir risco.`,
        icon: <MapPin className="h-4 w-4" />,
        tone: 'default',
      });
    }
    if (evolucaoStats && evolucaoStats.delta > 10) {
      arr.push({
        tipo: 'tendencia',
        titulo: `Aceleração de ${evolucaoStats.delta.toFixed(1)}%`,
        descricao: `Top 5 cresceram vs mês anterior. Momento ideal para upsell e cross-sell.`,
        icon: <TrendingUp className="h-4 w-4" />,
        tone: 'success',
      });
    }
    return arr;
  }, [clientesPerformance, clientesEmRisco, novosClientes, distribuicaoPorUF, evolucaoStats]);

  const formatMes = (mes: string) => {
    const [year, month] = mes.split('-');
    const months = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    return `${months[parseInt(month) - 1]}/${year.slice(2)}`;
  };

  const resolvedScopeRef = useRef<string | null>(null);
  const companyKey = String(codEmpresaAtiva ?? '').trim();
  const branchKey = String(filialAtiva ?? '').trim() || 'sem-filial';
  const dataScopeKey = companyKey ? `${companyKey}:${branchKey}` : '';
  if (consultarCarteira && !isLoadingEmpresa && companyKey && !isLoading && !isFetching && !error) {
    resolvedScopeRef.current = dataScopeKey;
  }
  const hasResolvedData = usarGeografiaPreparada ? !!historicoGeografico.data : usarCarteiraPreparada ? !!carteira
    : resolvedScopeRef.current === dataScopeKey && dataScopeKey !== '';
  const hasClientData = (usarGeografiaPreparada ? clientesGeograficos : clientesPerformance).length > 0;
  const isRefreshing = (isLoading || isFetching) && hasResolvedData;
  const blockingError = error && !hasResolvedData;
  const showBlockingLoading = isLoadingEmpresa || (!error && !hasResolvedData);
  const pageClassName = cn('clientes-page commercial-clients overflow-hidden overflow-x-hidden px-3 pb-3 pt-2 sm:px-4',
    isGeographicTab ? 'h-full max-h-full flex-1' : 'h-[calc(100dvh-9.5rem)] max-h-[calc(100dvh-9.5rem)] md:h-full md:max-h-full');

  const showCommercialData = !showBlockingLoading && !blockingError;
  const retryClientes = () => {
    if (usarGeografiaPreparada) void historicoGeografico.refetch();
    else if (usarCarteiraPreparada) void preparado.refetch();
    else void queryClient.refetchQueries({ queryKey: ['comercial', 'raw', codEmpresaAtiva], type: 'active' });
  };
  const toneBg = (t: 'success' | 'warning' | 'danger' | 'default') => ({
    success: 'text-success bg-success/10 ring-success/15',
    warning: 'text-warning bg-warning/10 ring-warning/15',
    danger: 'text-destructive bg-destructive/10 ring-destructive/15',
    default: 'text-primary bg-primary/10 ring-primary/15',
  }[t]);

  const filtrosComerciais = (
    <EnterpriseComercialFilters
      pendingFilters={pendingFilters}
      appliedFilters={appliedFilters}
      onPendingFiltersChange={setPendingFilters}
      onApply={handleBuscar}
      isApplying={isRefreshing}
      onClear={handleClearFilters}
      hasChanges={hasChanges}
      anos={ANOS_DISPONIVEIS}
      vendedores={vendedoresDisponiveis}
      showFullHistory={usarCarteiraPreparada}
      showVendedorFilter
      useNativeControls
      presentation="popover"
      hideActiveCount
    />
  );
  const renderCommercialGeography = () => (
    <ClientesGeografiaComercial key={dataScopeKey}
      clientes={usarGeografiaPreparada ? clientesGeograficos : hasResolvedData ? clientesPerformance : []}
      periodo={appliedFilters.periodo} filtros={filtrosComerciais} toolbarTarget={geographyActions} filters={appliedFilters}
      preparado={usarGeografiaPreparada ? historicoGeografico : undefined}
      carregando={showBlockingLoading || isLoading} erro={!!error && !hasClientData}
      onRetryComercial={retryClientes} />
  );
  const renderDetailedGeographyFallback = () => (
    <>
      <AtivarCarteiraParaGeografia setAtiva={setGeografiaUsaCarteira} />
      {geografiaUsaCarteira
        ? renderCommercialGeography()
        : <LoadingState message="Carregando a distribuição geográfica" variant="content" className="grow" />}
    </>
  );

  return (
    <ComercialCompactPage
      as="div"
      className={pageClassName}
    >
      <ComercialCommandBar title="Clientes" />
      <Tabs value={activeTab} onValueChange={selectTab} className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
        <div data-testid="clientes-navigation" className="min-w-0 shrink-0 space-y-2">
          <WorkspaceToolbar actions={isGeographicTab ? (
            <div ref={setGeographyActions} className="flex size-9 shrink-0 items-center justify-end" data-testid="geografia-filtros-slot" />
          ) : showCommercialData && (
            <>
              {filtrosComerciais}
              {error && hasClientData && (
                <WorkspaceIconButton label="Tentar atualizar clientes novamente" disabled={isRefreshing} onClick={retryClientes}>
                  {isRefreshing ? <LoadingIndicator size="sm" /> : <RefreshCw aria-hidden="true" />}
                </WorkspaceIconButton>
              )}
            </>
          )}>
            <div className="overflow-x-auto overscroll-x-contain">
              <TabsList
                aria-label="Visões da carteira de clientes"
                className="commercial-tab-strip h-9 w-max min-w-full justify-start gap-1 [&>[role=tab]]:flex-1 [&>[role=tab]]:px-2 [&>[role=tab]]:text-xs"
              >
                <TabsTrigger value="ranking">Ranking</TabsTrigger>
                <TabsTrigger value="evolucao">Evolução</TabsTrigger>
                <TabsTrigger value="insights">Carteira</TabsTrigger>
                <TabsTrigger value="geografica">Geográfica</TabsTrigger>
              </TabsList>
            </div>
          </WorkspaceToolbar>
          {!isGeographicTab && showCommercialData && hasClientData && (
            <div className="flex min-w-0 items-center justify-end gap-2">
              {usarCarteiraPreparada && preparado.atualizando && preparado.origem && (
                <span role="status" className="min-w-0 text-xs text-warning">
                  Atualizando carteira. Dados de {new Date(preparado.origem).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.
                </span>
              )}
              {error && !preparado.atualizando && (
                <span role="status" aria-label="Falha ao atualizar clientes" title="Falha ao atualizar clientes. Dados anteriores mantidos." className="min-w-0 truncate text-xs text-warning">
                  Falha ao atualizar
                </span>
              )}
              <EnterpriseSearchFilter
                label="Buscar clientes"
                value={searchTerm}
                onChange={handleSearchChange}
                placeholder="Nome, razão social ou fantasia"
              />
            </div>
          )}
        </div>
        {!isGeographicTab && showCommercialData && (
          <ComercialMetricStrip
            ariaLabel="Indicadores da carteira"
            metrics={[
              { label: 'Total de clientes', value: totalClientes },
              { label: 'Novos em 30 dias', value: novosClientes.length, tone: 'success' },
              { label: 'Em risco', value: clientesEmRisco.length, tone: 'warning' },
              { label: 'Estados atendidos', value: ufsUnicas.length },
            ]}
          />
        )}

        {!isGeographicTab && (!showCommercialData || !hasClientData) && (
          <ComercialDataViewport ariaLabel="Estado da carteira de clientes" className="flex flex-1 items-center justify-center">
            {showBlockingLoading ? (
              <LoadingState message="Carregando clientes" variant="content" className="w-full max-w-md" surface={false} />
            ) : blockingError ? (
              <ErrorState message="Erro ao carregar clientes" onRetry={retryClientes} />
            ) : (
              <p className="p-8 text-center text-sm text-muted-foreground">Nenhum cliente encontrado no período.</p>
            )}
          </ComercialDataViewport>
        )}
        {showCommercialData && hasClientData && <>
        {/* =================================================== RANKING */}
        <TabsContent value="ranking" className="mt-0 flex h-full max-h-full min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden">
          <ComercialDataViewport
            key={rankingViewportKey}
            ariaLabel="Ranking completo de clientes"
            className="commercial-table-frame h-full max-h-full"
          >
            <table aria-label="Ranking completo de clientes" className="w-full min-w-max border-collapse text-xs">
              <caption className="sr-only">Ranking completo de clientes</caption>
              <EnterpriseThead>
                <EnterpriseTr>
                  <EnterpriseTh numeric>#</EnterpriseTh>
                  <EnterpriseTh>Cliente</EnterpriseTh>
                  <EnterpriseTh>Cidade/UF</EnterpriseTh>
                  <EnterpriseTh numeric>Faturamento</EnterpriseTh>
                  <EnterpriseTh numeric>Pedidos</EnterpriseTh>
                  <EnterpriseTh numeric>Ticket</EnterpriseTh>
                  <EnterpriseTh numeric>Part. %</EnterpriseTh>
                  <EnterpriseTh numeric>Última Compra</EnterpriseTh>
                </EnterpriseTr>
              </EnterpriseThead>
              <EnterpriseTbody>
                    {clientesDaPagina.map((c, i) => {
                      const ranking = rankingStartIndex + i;
                      return (
                      <EnterpriseTr key={c.codigo} className="h-11">
                        <EnterpriseTd numeric>
                          {ranking < 3 ? (
                            <EnterpriseBadge tone={ranking === 0 ? 'info' : 'neutral'} className="justify-center">
                              {ranking + 1}°
                            </EnterpriseBadge>
                          ) : (
                            <span className="text-muted-foreground italic">{ranking + 1}</span>
                          )}
                        </EnterpriseTd>
                        <EnterpriseTd>
                          <div className="min-w-0">
                            <p className="truncate font-medium" title={c.fantasia || c.razao}>{c.fantasia || c.razao}</p>
                            {c.fantasia && (
                              <p className="truncate text-xs text-muted-foreground" title={c.razao}>{c.razao}</p>
                            )}
                          </div>
                        </EnterpriseTd>
                        <EnterpriseTd className="text-muted-foreground">
                          {c.cidade ? `${c.cidade}/${c.uf}` : c.uf || '-'}
                        </EnterpriseTd>
                        <EnterpriseTd numeric className="mono-value font-semibold">
                          {formatCurrency(c.faturamentoLiquido)}
                        </EnterpriseTd>
                        <EnterpriseTd numeric className="mono-value">{c.totalPedidos}</EnterpriseTd>
                        <EnterpriseTd numeric className="mono-value text-muted-foreground">
                          {formatCurrency(c.ticketMedio)}
                        </EnterpriseTd>
                        <EnterpriseTd numeric>
                          {formatPercent(c.participacao)}
                        </EnterpriseTd>
                        <EnterpriseTd numeric className="text-muted-foreground">
                          {c.ultimaCompra
                            ? new Date(c.ultimaCompra).toLocaleDateString('pt-BR')
                            : '-'}
                        </EnterpriseTd>
                      </EnterpriseTr>
                      );
                    })}
              </EnterpriseTbody>
            </table>
          </ComercialDataViewport>
          <nav
            aria-label="Paginação do ranking"
            className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-2 py-1.5"
          >
            <span aria-live="polite" className="text-xs tabular-nums text-muted-foreground">
              {rankingRangeStart}–{rankingRangeEnd} de {clientesFiltrados.length}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Página anterior"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                disabled={currentRankingPage === 1}
                onClick={() => setRankingPage(currentRankingPage - 1)}
              >
                <ChevronLeft aria-hidden="true" className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="Próxima página"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                disabled={currentRankingPage === totalRankingPages}
                onClick={() => setRankingPage(currentRankingPage + 1)}
              >
                <ChevronRight aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>
          </nav>
        </TabsContent>

        {/* =================================================== EVOLUÇÃO */}
        <TabsContent value="evolucao" className="mt-0 flex h-full max-h-full min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden">
          <ComercialDataViewport ariaLabel="Evolução dos clientes" className="h-full max-h-full space-y-3">
          {evolucaoStats && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <EnterpriseMetricCard label="Último mês" value={formatCurrency(evolucaoStats.ultimo, true)} />
              <EnterpriseMetricCard label="Mês anterior" value={formatCurrency(evolucaoStats.anterior, true)} />
              <EnterpriseMetricCard
                label="Variação"
                value={`${Math.abs(evolucaoStats.delta).toFixed(1)}%`}
                icon={evolucaoStats.delta >= 0 ? <ArrowUpRight className="h-4 w-4" /> : <ArrowDownRight className="h-4 w-4" />}
                tone={evolucaoStats.delta >= 0 ? 'positive' : 'negative'}
              />
              <EnterpriseMetricCard
                label="Meta atingida"
                value={`${Math.min(((evolucaoStats.ultimo / (evolucaoStats.anterior || 1)) * 100), 200).toFixed(0)}%`}
                icon={<Target className="h-4 w-4" />}
                tone="info"
              />
            </div>
          )}

          <EnterpriseDataPanel
            title="Evolução de Vendas · Top 5 Clientes"
            density="compact"
            className="commercial-chart-frame"
          >
            <div className="h-[360px] min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={evolucaoTop5}>
                  <defs>
                    {top5Codigos.map((codigo, i) => {
                      const color = RANK_COLORS[i % RANK_COLORS.length];
                      return (
                        <linearGradient key={String(codigo)} id={`area-${codigo}`} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={color} stopOpacity={0.25} />
                          <stop offset="100%" stopColor={color} stopOpacity={0} />
                        </linearGradient>
                      );
                    })}
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-border/30" />
                  <XAxis dataKey="mes" tickFormatter={formatMes} tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 11 }} />
                  <YAxis tickFormatter={(v) => formatCurrency(v, true)} tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 11 }} />
                  <Tooltip
                    formatter={(value: number) => formatCurrency(value)}
                    labelFormatter={formatMes}
                    contentStyle={{
                      backgroundColor: 'hsl(var(--card))',
                      border: '1px solid hsl(var(--border))',
                      borderRadius: '8px',
                      fontSize: 12,
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  {top5Codigos.map((codigo, i) => {
                    const cliente = clientesPerformance.find(c => c.codigo === codigo);
                    const color = RANK_COLORS[i % RANK_COLORS.length];
                    return (
                      <Area
                        key={String(codigo)}
                        type="monotone"
                        dataKey={String(codigo)}
                        name={(cliente?.fantasia || cliente?.razao || `Cliente ${codigo}`).substring(0, 22)}
                        stroke={color}
                        strokeWidth={2}
                        fill={`url(#area-${codigo})`}
                        dot={false}
                        activeDot={{ r: 4 }}
                        animationDuration={1000}
                        animationEasing="ease-out"
                      />
                    );
                  })}
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </EnterpriseDataPanel>
          </ComercialDataViewport>
        </TabsContent>

        {/* =================================================== CARTEIRA */}
        <TabsContent value="insights" className="mt-0 flex h-full max-h-full min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden">
          <ComercialDataViewport ariaLabel="Alertas e oportunidades da carteira" className="h-full max-h-full space-y-3">
          {insightsIA.length > 0 && (
            <EnterpriseDataPanel
              title="Alertas e oportunidades"
              density="compact"
              className="commercial-detail-panel"
              actions={<EnterpriseBadge tone="info">{insightsIA.length} alertas</EnterpriseBadge>}
            >
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {insightsIA.map((ins, i) => (
                  <div
                    key={i}
                    className="min-w-0 rounded-lg border border-border bg-muted/20 p-3.5 transition-colors hover:border-border"
                  >
                    <div className="flex items-start gap-3">
                      <div className={cn('h-8 w-8 rounded-md flex items-center justify-center shrink-0 ring-1', toneBg(ins.tone))}>
                        {ins.icon}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="mb-1 truncate text-sm font-semibold">{ins.titulo}</p>
                        <p className="text-xs text-muted-foreground leading-relaxed">{ins.descricao}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </EnterpriseDataPanel>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <EnterpriseDataPanel
              title="Clientes em Risco"
              description="Sem compras há 3+ meses"
              density="compact"
              className="commercial-detail-panel"
            >
              {clientesEmRisco.length === 0 ? (
                <p className="text-muted-foreground text-sm py-4 text-center">
                  Nenhum cliente em risco identificado
                </p>
              ) : (
                <div className="space-y-1.5">
                  {clientesEmRisco.map((c) => (
                    <div
                      key={c.codigo}
                      className="flex min-w-0 items-center justify-between rounded-md border border-border/60 p-2.5 transition-colors hover:bg-muted/30"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-sm truncate">{c.fantasia || c.razao}</p>
                        <p className="text-xs text-muted-foreground">
                          Última compra: {c.ultimaCompra ? new Date(c.ultimaCompra).toLocaleDateString('pt-BR') : 'Nunca'}
                        </p>
                      </div>
                      <div className="text-right shrink-0 ml-3">
                        <p className="font-semibold text-sm mono-value tabular-nums">{formatCurrency(c.faturamentoLiquido, true)}</p>
                        <p className="text-xs text-muted-foreground">{c.totalPedidos} pedidos</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </EnterpriseDataPanel>

            <EnterpriseDataPanel
              title="Novos Clientes"
              description="Último mês"
              density="compact"
              className="commercial-detail-panel"
            >
              {novosClientes.length === 0 ? (
                <p className="text-muted-foreground text-sm py-4 text-center">
                  Nenhum novo cliente no período
                </p>
              ) : (
                <div className="space-y-1.5">
                  {novosClientes.slice(0, 10).map((c) => (
                    <div
                      key={c.codigo}
                      className="flex min-w-0 items-center justify-between rounded-md border border-border/60 p-2.5 transition-colors hover:bg-muted/30"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-sm truncate">{c.fantasia || c.razao}</p>
                        <p className="text-xs text-muted-foreground">
                          Primeira compra: {c.primeiraCompra ? new Date(c.primeiraCompra).toLocaleDateString('pt-BR') : '-'}
                        </p>
                      </div>
                      <div className="text-right shrink-0 ml-3">
                        <p className="font-semibold text-sm mono-value tabular-nums text-success">{formatCurrency(c.faturamentoLiquido, true)}</p>
                        <p className="text-xs text-muted-foreground">{c.totalPedidos} pedidos</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </EnterpriseDataPanel>
          </div>
          </ComercialDataViewport>
        </TabsContent>

        </>}
        <TabsContent value="geografica" className="mt-0 flex h-full max-h-full min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden">
          {isGeographicTab && (
            <AppErrorBoundary label="Inteligência geográfica" resetKey={dataScopeKey}>
              <Suspense fallback={<LoadingState message="Carregando a Inteligência geográfica" variant="content" className="grow" />}>
                {isLoadingEmpresa ? (
                  <LoadingState message="Carregando a filial" variant="content" className="grow" />
                ) : canViewDetailedGeography ? (
                  <GeografiaGerencialPage unavailable={renderDetailedGeographyFallback} toolbarTarget={geographyActions} />
                ) : renderCommercialGeography()}
              </Suspense>
            </AppErrorBoundary>
          )}
        </TabsContent>
      </Tabs>
    </ComercialCompactPage>
  );
}
