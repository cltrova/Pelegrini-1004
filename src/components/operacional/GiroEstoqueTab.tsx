import { useCallback, useState, useMemo, useRef, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import {
  XAxis, YAxis, CartesianGrid, ResponsiveContainer, Area, AreaChart, Bar, BarChart,
  Scatter, ScatterChart, ZAxis, Tooltip as ReTooltip
} from 'recharts';
import { CheckCircle2, AlertTriangle, XCircle, TrendingUp, TrendingDown, ArrowUpDown, BarChart3 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { EstoqueRecord, GiroRecord, GiroFiltersState, GiroProductSummary, GiroStatus } from '@/types/estoque';
import { analyzeSalesTrends, TrendDirection } from '@/utils/salesTrendAnalysis';
import { EstoqueTrendAlerts } from './EstoqueTrendAlerts';
import { GiroManagementPanel } from './estoque/GiroManagementPanel';
import { EstoqueDataViewport, EstoqueToolbar } from './estoque/EstoqueWorkspace';
import {
  buildGiroManagementSummary,
  GIRO_RECOMMENDED_ACTIONS,
  GIRO_STATUS_RULES,
} from './estoque/giroIntelligence';
import { giroProductKey, normalizeGiroProducts } from './estoque/normalizeGiroProducts';

interface Props {
  busy?: boolean;
  loadError?: string;
  onRetry?: () => void;
  prepared?: import('@/hooks/estoquePreparado').PreparedGiro;
  onRequestFull?: () => void;
  onAnalysisChange?: (open: boolean) => void;
  analisePreparada?: import('@/hooks/estoquePreparado').PreparedGiro;
  erroAnalise?: string;
  onRetryAnalysis?: () => void;
  onQueryChange?: (query: import('@/hooks/estoquePreparado').GiroRecorte) => void;
  giroData: GiroRecord[];
  estoqueData: EstoqueRecord[];
  filters: GiroFiltersState;
  onStatusFilterChange: (statuses: GiroStatus[]) => void;
  activeCompanyCode?: number | string | null;
  toolbarContent?: ReactNode;
}

const STATUS_CONFIG: Record<GiroStatus, { label: string; color: string; icon: typeof CheckCircle2; bg: string }> = {
  atendendo: { label: 'Atendendo', color: 'text-emerald-400', icon: CheckCircle2, bg: 'bg-emerald-500/10' },
  alerta: { label: 'Alerta', color: 'text-amber-400', icon: AlertTriangle, bg: 'bg-amber-500/10' },
  faltando: { label: 'Faltando', color: 'text-red-400', icon: XCircle, bg: 'bg-red-500/10' },
  excesso: { label: 'Excesso', color: 'text-blue-400', icon: TrendingUp, bg: 'bg-blue-500/10' },
};

const formatCurrency = (v: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(v);

const formatNumber = (v: number) =>
  new Intl.NumberFormat('pt-BR').format(v);

function sanitizeDomId(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '-');
}

interface LineTooltipEntry {
  color?: string;
  name?: string;
  value?: number;
}

interface LineTooltipProps {
  active?: boolean;
  payload?: LineTooltipEntry[];
  label?: string;
}

function LineChartTooltip({ active, payload, label }: LineTooltipProps) {
  if (!active || !payload?.length) return null;
  return (
    <div className="min-w-[160px] border border-border bg-card p-3 shadow-md">
      <p className="text-xs text-muted-foreground mb-2 font-medium">{label}</p>
      {payload.map((p, i) => (
        <div key={i} className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <div className="h-2.5 w-2.5 rounded-full" style={{ background: p.color }} />
            <span className="text-xs text-muted-foreground">{p.name}</span>
          </div>
          <span className="text-sm font-bold tabular-nums">{formatNumber(p.value ?? 0)}</span>
        </div>
      ))}
    </div>
  );
}

function GiroStatusHelp({ id, status }: { id: string; status: GiroStatus }) {
  const [open, setOpen] = useState(false);
  const config = STATUS_CONFIG[status];
  const descriptionId = `${id}-description`;

  return (
    <Tooltip open={open}>
      <TooltipTrigger asChild>
        <button
          aria-describedby={descriptionId}
          aria-label={`Explicar status ${config.label}`}
          className="inline-flex cursor-help rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onBlur={() => setOpen(false)}
          onFocus={() => setOpen(true)}
          onPointerEnter={() => setOpen(true)}
          onPointerLeave={() => setOpen(false)}
          type="button"
        >
          <span className={cn('inline-flex h-5 w-[4.75rem] items-center justify-center rounded-full border px-1.5 py-0 text-[11px] font-semibold leading-4', config.color, config.bg)}>
            {config.label}
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs" data-testid={`${id}-tooltip`} side="top">
        {GIRO_STATUS_RULES[status]}
      </TooltipContent>
      <span className="sr-only" id={descriptionId}>{GIRO_STATUS_RULES[status]}</span>
    </Tooltip>
  );
}

function AnalysisEmpty({ children }: { children: string }) {
  return <div className="flex min-h-32 items-center justify-center px-4 text-center text-sm text-muted-foreground" role="status">{children}</div>;
}

export function GiroEstoqueTab({ giroData, estoqueData, filters, onStatusFilterChange, activeCompanyCode, toolbarContent, prepared, onRequestFull, onAnalysisChange, analisePreparada, erroAnalise, onRetryAnalysis, onQueryChange, onRetry, busy, loadError }: Props) {
  const [sortField, setSortField] = useState<keyof GiroProductSummary>('valor_estoque');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [visibleCount, setVisibleCount] = useState(50);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const analysisTrigger = useRef<HTMLButtonElement>(null);
  const [referenceNow] = useState(() => new Date());
  const productIdentity = useCallback((record: { cod_empresa_bi?: number; cod_empresa?: number; cod_produto: number }) => {
    return giroProductKey(
      record.cod_empresa_bi || activeCompanyCode,
      record.cod_empresa,
      record.cod_produto,
    );
  }, [activeCompanyCode]);
  const movementIdentity = productIdentity;
  const analise = analisePreparada?.analise;

  const alternarAnalise = (open: boolean) => {
    setAnalysisOpen(open);
    onAnalysisChange?.(open);
  };

  // Compute date cutoff based on period
  const dateCutoff = useMemo(() => {
    const now = new Date();
    return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - filters.periodoMeses, 1);
  }, [filters.periodoMeses]);

  // Filter giro data by period
  const filteredGiro = useMemo(() => {
    return giroData.filter(r => {
      const timestamp = Date.parse(r.data_movimento);
      return Number.isFinite(timestamp) && timestamp >= dateCutoff;
    });
  }, [giroData, dateCutoff]);

  // Normalize stock and movements before applying presentation filters.
  const managementProducts = useMemo(() => {
    let summaries = prepared?.itens ?? normalizeGiroProducts(
      giroData,
      estoqueData,
      activeCompanyCode,
      filters.periodoMeses,
      referenceNow,
    );

    // Apply filters
    if (filters.empresas.length > 0) summaries = summaries.filter(s => filters.empresas.includes(s.empresa));
    if (filters.marcas.length > 0) summaries = summaries.filter(s => filters.marcas.includes(s.marca));
    if (filters.grupos.length > 0) summaries = summaries.filter(s => filters.grupos.includes(s.grupo));
    if (filters.searchTerm) {
      const term = filters.searchTerm.toLowerCase();
      summaries = summaries.filter(s => s.produto.toLowerCase().includes(term) || s.marca.toLowerCase().includes(term));
    }

    return summaries;
  }, [activeCompanyCode, estoqueData, filters, giroData, referenceNow, prepared]);

  const productSummaries = useMemo(() => (
    filters.statusFilter.length > 0
      ? managementProducts.filter(summary => filters.statusFilter.includes(summary.status))
      : managementProducts
  ), [filters.statusFilter, managementProducts]);

  const analysisGiroData = useMemo(() => {
    const identities = new Set(managementProducts.map(productIdentity));
    const stockIdentities = new Set(
      estoqueData
        .filter(record => {
          const companyCode = String(record.cod_empresa_bi ?? '').trim();
          return companyCode !== '' && companyCode !== '0';
        })
        .map(productIdentity),
    );

    return filteredGiro.filter(record => {
      const identity = movementIdentity(record);
      if (!identities.has(identity)) return false;

      const companyCode = String(record.cod_empresa_bi ?? '').trim();
      return (companyCode !== '' && companyCode !== '0') || stockIdentities.has(identity);
    });
  }, [estoqueData, filteredGiro, managementProducts, movementIdentity, productIdentity]);

  const managementSummary = useMemo(
    () => {
      if (analise && analisePreparada) {
        const { resumo } = analisePreparada;
        const statusDistribution = (Object.entries(resumo.counts) as [GiroStatus, number][])
          .filter(([, count]) => count > 0).map(([status, count]) => ({ status, count }));
        return { ...resumo, ...analise, statusDistribution };
      }
      return buildGiroManagementSummary(analysisOpen ? managementProducts : []);
    },
    [analysisOpen, managementProducts, analise, analisePreparada],
  );

  // Analyze sales trends
  const trendMap = useMemo(() => {
    const trends = analise?.alertas ?? analyzeSalesTrends(analysisGiroData, 3, productIdentity);
    const map = new Map<string, { trend: TrendDirection; dropPercent: number }>();
    trends.forEach(t => map.set(productIdentity(t), { trend: t.trend, dropPercent: t.dropPercent }));
    return map;
  }, [analysisGiroData, productIdentity, analise]);

  // Sort
  const sorted = useMemo(() => {
    if (prepared) return prepared.itens;
    return [...productSummaries].sort((a, b) => {
      const va = a[sortField] ?? 0;
      const vb = b[sortField] ?? 0;
      if (typeof va === 'string' && typeof vb === 'string') {
        return sortDir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
      }
      return sortDir === 'asc' ? Number(va) - Number(vb) : Number(vb) - Number(va);
    });
  }, [productSummaries, sortField, sortDir, prepared]);

  const topGiro = useMemo(() => {
    if (analise) return analise.topGiro;
    if (!analysisOpen) return [];
    return [...productSummaries]
      .sort((a, b) => b.giro - a.giro)
      .slice(0, 10)
      .map(s => ({
        name: s.produto.length > 25 ? s.produto.substring(0, 25) + '...' : s.produto,
        fullName: s.produto,
        giro: parseFloat(s.giro.toFixed(2)),
        marca: s.marca,
      }));
  }, [productSummaries, analysisOpen, analise]);

  const topParados = useMemo(() => {
    if (analise) return analise.topParados;
    if (!analysisOpen) return [];
    return [...productSummaries]
      .filter((s): s is GiroProductSummary & { dias_sem_venda: number } => s.dias_sem_venda !== null)
      .sort((a, b) => b.dias_sem_venda - a.dias_sem_venda)
      .slice(0, 10)
      .map(s => ({
        name: s.produto.length > 25 ? s.produto.substring(0, 25) + '...' : s.produto,
        fullName: s.produto,
        dias: s.dias_sem_venda,
        marca: s.marca,
      }));
  }, [productSummaries, analysisOpen, analise]);

  // Monthly evolution
  const evolucaoMensal = useMemo(() => {
    const map = new Map<string, { vendas: number; compras: number }>();
    if (analise) {
      for (const { mes, vendas } of analise.vendasMensais) map.set(mes, { vendas, compras: 0 });
      for (const { mes, compras } of analise.comprasMensais) {
        map.set(mes, { vendas: map.get(mes)?.vendas ?? 0, compras });
      }
    }
    analysisGiroData.forEach(r => {
      const mes = r.data_movimento.substring(0, 7); // YYYY-MM
      const entry = map.get(mes) || { vendas: 0, compras: 0 };
      if (r.tipo_movimento === 'Venda') entry.vendas += r.quantidade_movimentada;
      if (r.tipo_movimento === 'Compra') entry.compras += r.quantidade_movimentada;
      map.set(mes, entry);
    });
    return [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([mes, vals]) => ({
        mes: mes.substring(5) + '/' + mes.substring(2, 4),
        vendas: vals.vendas,
        compras: vals.compras,
      }));
  }, [analysisGiroData, analise]);

  const filteredMovementTotals = useMemo(() => evolucaoMensal.reduce(
    (total, month) => ({ vendas: total.vendas + month.vendas, compras: total.compras + month.compras }),
    { vendas: 0, compras: 0 },
  ), [evolucaoMensal]);

  const toggleSort = (field: keyof GiroProductSummary) => {
    onQueryChange?.({ ordem: field, dir: sortField === field && sortDir === 'desc' ? 'asc' : 'desc', offset: 0 });
    if (sortField === field) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortField(field); setSortDir('desc'); }
  };

  const sortDirection = (field: keyof GiroProductSummary) => (
    sortField === field ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'
  );

  if (loadError) return (
    <div className="space-y-2 p-4">
      <p role="alert">{loadError}</p>
      {onRetry && <Button onClick={onRetry} size="sm" variant="outline">Tentar novamente</Button>}
    </div>
  );
  if (busy) return <p className="p-4" role="status">Carregando os dados do giro…</p>;
  const total = prepared?.total ?? sorted.length;
  const pageSize = 50;
  const offset = prepared?.offset ?? 0;
  return (
    <TooltipProvider delayDuration={0}>
    <section aria-label="Giro de estoque" className="operational-giro flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <EstoqueToolbar aria-label="Comandos do giro de estoque">
        {toolbarContent}
        <Button ref={analysisTrigger} aria-label="Abrir analise de giro" className="h-8 gap-1.5 px-2.5 text-xs" onClick={() => { onRequestFull?.(); alternarAnalise(true); }} type="button" variant="outline">
          <BarChart3 aria-hidden="true" className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Analise de giro</span>
        </Button>
      </EstoqueToolbar>

      <Sheet onOpenChange={alternarAnalise} open={analysisOpen}>
        {analysisOpen && <SheetContent className="operational-overlay w-[min(96vw,48rem)] overflow-x-hidden overflow-y-auto p-0 sm:max-w-3xl" side="right"
          onCloseAutoFocus={event => { event.preventDefault(); analysisTrigger.current?.focus(); }}>
          <SheetHeader className="border-b border-border px-4 py-3 pr-12 text-left">
            <SheetTitle>Analise de giro</SheetTitle>
            <SheetDescription>Tendencia mensal e produtos que merecem acompanhamento.</SheetDescription>
          </SheetHeader>
          {onAnalysisChange && !analise ? (
            <div className="space-y-2 p-4">
              {erroAnalise ? <>
                <p role="alert">{erroAnalise}</p>
                {onRetryAnalysis && <Button onClick={onRetryAnalysis} size="sm" variant="outline">Tentar novamente</Button>}
              </> : <p role="status">Carregando análise do giro…</p>}
            </div>
          ) : <div className="space-y-4 p-4">
            <EstoqueTrendAlerts giroData={analysisGiroData} alertasPreparados={analise?.alertas} />
            <div className="grid min-w-0 gap-4 lg:grid-cols-2">
              <section aria-label="Distribuicao por status" className="min-w-0 space-y-2">
                <h3 className="text-sm font-semibold">Distribuicao por status</h3>
                <div className="flex flex-wrap gap-2" aria-label="Filtros da distribuicao por status">
                  {managementSummary.statusDistribution.map(item => (
                    <button
                      aria-label={`Filtrar status ${STATUS_CONFIG[item.status].label}`}
                      className="border border-border px-2 py-0.5 text-xs font-medium hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      key={item.status}
                      onClick={() => onStatusFilterChange([item.status])}
                      type="button"
                    >
                      {STATUS_CONFIG[item.status].label} {item.count}
                    </button>
                  ))}
                </div>
                <div className="h-40 min-w-0">
                  {managementSummary.statusDistribution.length === 0 ? (
                    <AnalysisEmpty>Sem dados para distribuicao por status.</AnalysisEmpty>
                  ) : (
                  <ResponsiveContainer height="100%" width="100%">
                    <BarChart data={managementSummary.statusDistribution}>
                      <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" strokeOpacity={0.3} />
                      <XAxis dataKey="status" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} />
                      <ReTooltip />
                      <Bar dataKey="count" fill="#38bdf8" name="Produtos" radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                  )}
                </div>
              </section>
              <section aria-label="Estoque versus vendas" className="min-w-0 space-y-2">
                <h3 className="text-sm font-semibold">Estoque versus vendas</h3>
                <div className="h-40 min-w-0">
                  {managementSummary.stockVersusSales.length === 0 ? (
                    <AnalysisEmpty>Sem dados para comparar estoque e vendas.</AnalysisEmpty>
                  ) : (
                  <ResponsiveContainer height="100%" width="100%">
                    <ScatterChart>
                      <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" strokeOpacity={0.3} />
                      <XAxis dataKey="estoque" name="Estoque" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} type="number" />
                      <YAxis dataKey="vendas" name="Vendas" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} type="number" />
                      <ZAxis dataKey="valor" range={[35, 220]} />
                      <ReTooltip cursor={{ strokeDasharray: '3 3' }} />
                      <Scatter data={managementSummary.stockVersusSales} fill="#3b82f6" name="Produtos" />
                    </ScatterChart>
                  </ResponsiveContainer>
                  )}
                </div>
              </section>
            </div>
            <section className="space-y-2" aria-label="Movimentacao mensal">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-semibold">Movimentação mensal</h3>
                <Badge variant="outline" className="text-[10px] text-muted-foreground">{filters.periodoMeses ? `${filters.periodoMeses} meses` : 'Todo o histórico'}</Badge>
              </div>
              <p className="sr-only">Movimentacao filtrada: {formatNumber(filteredMovementTotals.vendas)} vendas e {formatNumber(filteredMovementTotals.compras)} compras.</p>
              <div className="h-44 min-w-0">
                {evolucaoMensal.length === 0 ? (
                  <AnalysisEmpty>Sem movimentacoes no periodo filtrado.</AnalysisEmpty>
                ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={evolucaoMensal}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" strokeOpacity={0.3} />
                    <XAxis dataKey="mes" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} />
                    <YAxis tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} />
                    <ReTooltip content={<LineChartTooltip />} cursor={{ stroke: 'hsl(var(--muted-foreground))', strokeDasharray: '4 4' }} />
                    <Area type="monotone" dataKey="vendas" stroke="#f59e0b" strokeWidth={2} fill="#f59e0b" fillOpacity={0.08} name="Vendas" dot={false} activeDot={{ r: 4 }} animationDuration={180} />
                    <Area type="monotone" dataKey="compras" stroke="#3b82f6" strokeWidth={2} fill="#3b82f6" fillOpacity={0.06} name="Compras" dot={false} activeDot={{ r: 4 }} animationDuration={180} />
                  </AreaChart>
                </ResponsiveContainer>
                )}
              </div>
            </section>
            <div className="grid min-w-0 gap-4 lg:grid-cols-2">
              <section aria-label="Faixas sem venda" className="min-w-0 space-y-2">
                <h3 className="text-sm font-semibold">Faixas sem venda</h3>
                <div className="h-40 min-w-0">
                  {managementSummary.noSaleBuckets.length === 0 ? (
                    <AnalysisEmpty>Sem dados de tempo sem venda.</AnalysisEmpty>
                  ) : (
                  <ResponsiveContainer height="100%" width="100%">
                    <BarChart data={managementSummary.noSaleBuckets} layout="vertical">
                      <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" strokeOpacity={0.3} />
                      <XAxis allowDecimals={false} type="number" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} />
                      <YAxis dataKey="faixa" type="category" width={96} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} />
                      <ReTooltip />
                      <Bar dataKey="count" fill="#f59e0b" name="Produtos" radius={[0, 3, 3, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                  )}
                </div>
              </section>
              <section aria-label="Ranking de capital parado" className="min-w-0">
                <h3 className="border-b border-border pb-2 text-sm font-semibold">Ranking de capital parado</h3>
                <div className="divide-y divide-border/70">
                  {managementSummary.idleCapitalRanking.length === 0 ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">Nenhum capital parado identificado.</p>
                  ) : managementSummary.idleCapitalRanking.slice(0, 5).map((item, index) => (
                    <div className="flex h-9 min-w-0 items-center gap-2" key={`${item.empresa}-${item.cod_produto}`}>
                      <span className="w-5 text-xs text-muted-foreground">{index + 1}</span>
                      <span className="min-w-0 flex-1 truncate text-sm" title={item.produto}>{item.produto}</span>
                      <span className="whitespace-nowrap text-sm font-semibold tabular-nums">{formatCurrency(item.valor)}</span>
                    </div>
                  ))}
                </div>
              </section>
            </div>
            {managementSummary.abcValueDistribution.length > 0 && (
              <section aria-label="Valor por curva ABC" className="space-y-2">
                <h3 className="text-sm font-semibold">Valor por curva ABC</h3>
                <div className="grid gap-2 sm:grid-cols-3">
                  {managementSummary.abcValueDistribution.map(item => (
                    <div className="border border-border/70 p-2.5" key={item.classe}>
                      <p className="text-xs text-muted-foreground">Curva {item.classe} · {item.produtos} produtos</p>
                      <p className="mt-1 font-semibold tabular-nums">{formatCurrency(item.valor)}</p>
                    </div>
                  ))}
                </div>
              </section>
            )}
            <div className="grid min-w-0 gap-4 md:grid-cols-2">
              <section aria-label="Maior giro" className="min-w-0">
                <h3 className="border-b border-border pb-2 text-sm font-semibold">Maior giro</h3>
                <div className="divide-y divide-border/70">
                  {topGiro.slice(0, 5).map((item, index) => (
                    <div key={`${item.fullName}-${index}`} className="flex h-9 min-w-0 items-center gap-2">
                      <span className="w-5 text-xs text-muted-foreground">{index + 1}</span>
                      <span className="min-w-0 flex-1 truncate text-sm" title={item.fullName}>{item.fullName}</span>
                      <span className="whitespace-nowrap text-sm font-semibold tabular-nums">{item.giro.toFixed(2)}x</span>
                    </div>
                  ))}
                  {topGiro.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">Nenhum produto para o ranking de giro.</p>}
                </div>
              </section>
              <section aria-label="Mais tempo sem venda" className="min-w-0">
                <h3 className="border-b border-border pb-2 text-sm font-semibold">Mais tempo sem venda</h3>
                <div className="divide-y divide-border/70">
                  {topParados.slice(0, 5).map((item, index) => (
                    <div key={`${item.fullName}-${index}`} className="flex h-9 min-w-0 items-center gap-2">
                      <span className="w-5 text-xs text-muted-foreground">{index + 1}</span>
                      <span className="min-w-0 flex-1 truncate text-sm" title={item.fullName}>{item.fullName}</span>
                      <span className="whitespace-nowrap text-sm font-semibold tabular-nums text-amber-600 dark:text-amber-400">{item.dias}d</span>
                    </div>
                  ))}
                  {topParados.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma venda conhecida para o ranking.</p>}
                </div>
              </section>
            </div>
          </div>}
        </SheetContent>}
      </Sheet>

      <GiroManagementPanel
        activeStatuses={filters.statusFilter}
        onStatusFilterChange={onStatusFilterChange}
        prepared={prepared?.resumo}
        products={managementProducts}
      />

      <EstoqueDataViewport aria-label="Dados do giro de estoque">
          {sorted.length === 0 && (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground" role="status">Nenhum produto corresponde aos filtros.</p>
          )}
          <div aria-label="Rolagem dos produtos do giro" className="min-h-0 flex-1 overflow-auto" role="region">
          <div className="divide-y md:hidden">
            {sorted.slice(0, visibleCount).map(s => {
              const identity = productIdentity(s);
              const statusHelpId = `giro-status-mobile-${sanitizeDomId(identity)}`;
              return (
                <article key={identity} className="space-y-2 px-3 py-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold" title={`Codigo ${s.cod_produto}`}>{s.produto}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{s.marca || 'Sem marca'}</p>
                    </div>
                    <span className="shrink-0">
                      <GiroStatusHelp id={statusHelpId} status={s.status} />
                    </span>
                  </div>
                  <dl className="grid grid-cols-2 gap-2 text-xs min-[420px]:grid-cols-4">
                    <div><dt className="text-muted-foreground">Estoque</dt><dd className="mt-1 font-semibold tabular-nums">{formatNumber(s.quantidade_estoque)}</dd></div>
                    <div><dt className="text-muted-foreground">Valor</dt><dd className="mt-1 font-semibold tabular-nums">{formatCurrency(s.valor_estoque)}</dd></div>
                    <div><dt className="text-muted-foreground">Vendas</dt><dd className="mt-1 font-semibold tabular-nums">{formatNumber(s.total_vendas)}</dd></div>
                    <div><dt className="text-muted-foreground">Cobertura</dt><dd className="mt-1 font-semibold tabular-nums">{s.cobertura_meses == null ? 'Sem baseline' : `${s.cobertura_meses.toFixed(1)} meses`}</dd></div>
                    <div><dt className="text-muted-foreground">Acao</dt><dd className="mt-1 font-semibold">{GIRO_RECOMMENDED_ACTIONS[s.status]}</dd></div>
                  </dl>
                </article>
              );
            })}
          </div>
          <div className="hidden min-w-max md:block">
            <Table className="giro-density-table text-xs leading-none">
              <TableHeader className="sticky top-0 z-10 bg-muted">
                <TableRow>
                  <TableHead aria-label="Produto" aria-sort={sortDirection('produto')} className="h-8 min-w-[16rem] p-0 text-left">
                    <button aria-label="Ordenar por produto" className="flex h-8 w-full items-center justify-start gap-1 px-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" onClick={() => toggleSort('produto')} type="button">
                      Produto <ArrowUpDown aria-hidden="true" className="h-3 w-3" />
                    </button>
                  </TableHead>
                  <TableHead className="h-8 !px-2 !py-0 text-center">Marca</TableHead>
                  <TableHead className="h-8 !px-2 !py-0 text-center">Status</TableHead>
                  <TableHead aria-label="Estoque" aria-sort={sortDirection('quantidade_estoque')} className="h-8 p-0 text-center">
                    <button aria-label="Ordenar por estoque" className="flex h-8 w-full items-center justify-center gap-1 px-2 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" onClick={() => toggleSort('quantidade_estoque')} type="button">
                      Estoque <ArrowUpDown aria-hidden="true" className="h-3 w-3" />
                    </button>
                  </TableHead>
                  <TableHead aria-label="Valor Estoque" aria-sort={sortDirection('valor_estoque')} className="h-8 p-0 text-center">
                    <button aria-label="Ordenar por valor em estoque" className="flex h-8 w-full items-center justify-center gap-1 px-2 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" onClick={() => toggleSort('valor_estoque')} type="button">
                      Valor Estoque <ArrowUpDown aria-hidden="true" className="h-3 w-3" />
                    </button>
                  </TableHead>
                  <TableHead aria-label="Vendas" aria-sort={sortDirection('total_vendas')} className="h-8 p-0 text-center">
                    <button aria-label="Ordenar por vendas" className="flex h-8 w-full items-center justify-center gap-1 px-2 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" onClick={() => toggleSort('total_vendas')} type="button">
                      Vendas <ArrowUpDown aria-hidden="true" className="h-3 w-3" />
                    </button>
                  </TableHead>
                  <TableHead aria-label="Cobertura" aria-sort={sortDirection('cobertura_meses')} className="h-8 p-0 text-center">
                    <button aria-label="Ordenar por cobertura" className="flex h-8 w-full items-center justify-center gap-1 px-2 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" onClick={() => toggleSort('cobertura_meses')} type="button">
                      Cobertura <ArrowUpDown aria-hidden="true" className="h-3 w-3" />
                    </button>
                  </TableHead>
                  <TableHead className="h-8 min-w-[140px] !px-2 !py-0 text-center">Acao recomendada</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.slice(0, visibleCount).map(s => {
                  const identity = productIdentity(s);
                  const statusHelpId = `giro-status-table-${sanitizeDomId(identity)}`;
                  return (
                    <TableRow className="h-7" key={identity}>
                      <TableCell className="max-w-[16rem] !px-2 !py-0 text-left">
                        <span className="flex min-w-0 items-center justify-start gap-2 text-left" title={`Codigo ${s.cod_produto}`}>
                          <span className="truncate text-left text-[13px] font-medium leading-none">{s.produto}</span>
                        </span>
                      </TableCell>
                      <TableCell className="!px-2 !py-0 text-center text-xs">{s.marca}</TableCell>
                      <TableCell className="!px-2 !py-0 text-center">
                        <GiroStatusHelp id={statusHelpId} status={s.status} />
                      </TableCell>
                      <TableCell className="!px-2 !py-0 text-center font-mono">{s.quantidade_estoque}</TableCell>
                      <TableCell className="whitespace-nowrap !px-2 !py-0 text-center font-mono text-[13px]">{formatCurrency(s.valor_estoque)}</TableCell>
                      <TableCell className="!px-2 !py-0 text-center font-mono">{s.total_vendas}</TableCell>
                      <TableCell className="!px-2 !py-0 text-center">
                        {s.cobertura_meses == null ? 'Sem baseline' : `${s.cobertura_meses.toFixed(1)} meses`}
                      </TableCell>
                      <TableCell className="whitespace-nowrap !px-2 !py-0 text-center text-xs font-medium">
                        <span>{GIRO_RECOMMENDED_ACTIONS[s.status]}</span>
                        {(() => {
                          const t = trendMap.get(productIdentity(s));
                          if (!t) return null;
                          if (t.trend === 'declining') return (
                            <span aria-label={`Tendencia de queda de ${t.dropPercent.toFixed(0)}%`} className="ml-1.5 inline-flex items-center gap-0.5 text-red-400" title={`Queda de ${t.dropPercent.toFixed(0)}%`}>
                              <TrendingDown className="h-3.5 w-3.5" />
                              <span className="text-[11px] font-mono">-{t.dropPercent.toFixed(0)}%</span>
                            </span>
                          );
                          if (t.trend === 'growing') return (
                            <span aria-label="Tendencia de crescimento" className="ml-1.5 inline-flex items-center gap-0.5 text-emerald-400">
                              <TrendingUp className="h-3.5 w-3.5" />
                            </span>
                          );
                          return null;
                        })()}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          </div>
          {prepared ? (total > pageSize && (
            <nav aria-label="Paginação dos produtos do giro" className="flex h-9 shrink-0 items-center justify-center gap-2 border-t border-border/50 py-1">
              <Button variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={offset === 0}
                onClick={() => onQueryChange?.({ offset: offset - pageSize })}>Anterior</Button>
              <span className="text-xs text-muted-foreground">{offset + 1}–{offset + sorted.length} de {total}</span>
              <Button variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={offset + sorted.length >= total}
                onClick={() => onQueryChange?.({ offset: offset + pageSize })}>Próxima</Button>
            </nav>
          )) : visibleCount < total && (
            <div className="flex h-9 shrink-0 items-center justify-center gap-2 border-t border-border/50 py-1">
              <span className="text-xs text-muted-foreground">
                Mostrando {Math.min(visibleCount, sorted.length)} de {total}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => setVisibleCount(Math.min(visibleCount + 50, total))}
              >
                Carregar mais 50
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => setVisibleCount(total)}
              >
                Ver todos
              </Button>
            </div>
          )}
      </EstoqueDataViewport>
    </section>
    </TooltipProvider>
  );
}
