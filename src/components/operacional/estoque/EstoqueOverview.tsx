import { useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useReducedMotion } from 'framer-motion';
import { Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, ArrowDownRight, ArrowUpRight, BarChart3, CircleDollarSign, Filter, Package, PackageCheck, RefreshCw, ShoppingCart, TrendingUp, X } from 'lucide-react';

import type { EstoqueRecord, GiroRecord } from '@/types/estoque';
import type { StockQuickFilter } from './estoqueIntelligence';
import { WorkspaceIconButton } from '@/components/enterprise/WorkspaceToolbar';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { EmptyState } from '@/components/common/EmptyState';
import { cn } from '@/lib/utils';
import { LoadingIndicator } from '@/components/common/LoadingState';
import { buildStockOverviewProducts, buildStockOverviewSummary, type OverviewMetric, type OverviewRankItem, type StockOverviewResponse } from './estoqueOverviewData';

interface Props {
  stockData: EstoqueRecord[];
  movementData: GiroRecord[];
  activeCompanyCode?: number | string | null;
  onOpenCentral: (filter?: StockQuickFilter) => void;
  actionsContainer?: HTMLElement | null;
  isFetching?: boolean;
  onRefresh?: () => void;
  months?: number;
  onPeriodChange?: (months: number) => void;
  precomputed?: StockOverviewResponse;
  onFilterChange?: (filters: { brand: string; group: string; branch: string }) => void;
}

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const colors = ['hsl(var(--chart-1))', 'hsl(var(--chart-2))', 'hsl(var(--chart-4))', '#a89abf', 'hsl(var(--chart-3))', '#94a3b8'];

function Metric({ label, value, icon: Icon, tone = 'normal', onClick }: { label: string; value: string; icon: typeof Package; tone?: string; onClick?: () => void }) {
  const content = (
    <>
      <div className="flex min-w-0 items-start gap-1.5">
        <Icon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span className="pelegrini-metric-label min-w-0">{label}</span>
      </div>
      <strong className={cn(
        'pelegrini-metric-value mt-1 block min-w-0 text-base leading-tight lg:text-lg',
        tone === 'danger' && 'text-destructive',
        tone === 'attention' && 'text-warning',
        tone === 'positive' && 'text-success',
      )}>{value}</strong>
    </>
  );
  return onClick
    ? <button className="operational-overview-metric min-w-0 px-3 py-2.5 text-left focus-visible:-outline-offset-2" onClick={onClick} type="button">{content}</button>
    : <div className="min-w-0 bg-card px-3 py-2.5">{content}</div>;
}

function Panel({ title, action, children, className }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={cn('operational-panel flex h-auto min-h-0 min-w-0 flex-col overflow-hidden border border-border/70 bg-card/60 p-2.5', className)}><div className="mb-2 flex shrink-0 items-center justify-between gap-2"><h2 className="min-w-0 truncate text-xs font-semibold text-foreground">{title}</h2>{action}</div><div className="min-h-0 overflow-hidden">{children}</div></section>;
}

export function EstoqueOverview({ stockData, movementData, activeCompanyCode, onOpenCentral, actionsContainer, isFetching = false, onRefresh, months: suppliedMonths, onPeriodChange, precomputed, onFilterChange }: Props) {
  const reduceMotion = useReducedMotion();
  const [localMonths, setLocalMonths] = useState(3);
  const months = suppliedMonths ?? localMonths;
  const setMonths = (value: number) => { setLocalMonths(value); onPeriodChange?.(value); };
  const [brand, setBrand] = useState('');
  const [group, setGroup] = useState('');
  const [localBranch, setBranch] = useState('');
  const filiais = precomputed?.filiais_disponiveis;
  const branch = filiais ? String(precomputed?.cod_empresas?.[0]) : localBranch;
  const [chartMetric, setChartMetric] = useState<OverviewMetric>('value');
  const [distributionMetric, setDistributionMetric] = useState<OverviewMetric>('value');
  const [hoveredBrand, setHoveredBrand] = useState('');
  const [brandChartActive, setBrandChartActive] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const changeFilters = (next: { brand: string; group: string; branch: string }) => {
    setBrand(next.brand); setGroup(next.group); setBranch(next.branch);
    onFilterChange?.(next);
  };
  const products = useMemo(() => buildStockOverviewProducts(stockData, movementData, months, activeCompanyCode), [activeCompanyCode, months, movementData, stockData]);
  const options = useMemo(() => ({
    brands: [...new Set(products.map((product) => product.marca))].sort(),
    groups: [...new Set(products.map((product) => product.grupo))].sort(),
    branches: [...new Set(products.map((product) => product.empresa))].sort(),
  }), [products]);
  const visibleOptions = precomputed?.options ?? options;
  const filtered = useMemo(() => products.filter((product) => (!brand || product.marca === brand) && (!group || product.grupo === group) && (!branch || product.empresa === branch)), [brand, branch, group, products]);
  const localSummary = useMemo(() => buildStockOverviewSummary(filtered, movementData, months), [filtered, months, movementData]);
  const summary = precomputed?.summary ?? localSummary;
  const topValue = useMemo(() => precomputed?.topValue ?? [...filtered].sort((a, b) => b.valor_estoque - a.valor_estoque).slice(0, 10), [filtered, precomputed]);
  const topRisk = useMemo(() => precomputed?.topRisk ?? [...filtered].filter((product) => product.status === 'faltando' || product.status === 'alerta').sort((a, b) => (a.cobertura_meses ?? -1) - (b.cobertura_meses ?? -1)).slice(0, 10), [filtered, precomputed]);
  const topExcess = useMemo(() => precomputed?.topExcess ?? [...filtered].filter((product) => product.status === 'excesso').sort((a, b) => b.valor_estoque - a.valor_estoque).slice(0, 10), [filtered, precomputed]);
  const distribution = summary.brands;
  const chartData = summary.months.map((item) => ({ ...item, principal: chartMetric === 'value' ? item.valor : item.vendas, comprasIndicador: chartMetric === 'value' ? item.valor_compras : item.compras }));
  const metricValue = (item: { value: number; quantity: number; percent: number }) => distributionMetric === 'value' ? currency.format(item.value) : distributionMetric === 'quantity' ? number.format(item.quantity) : `${item.percent.toFixed(1)}%`;

  if (!precomputed && !stockData.length && !movementData.length) return <div className="flex flex-1 items-center justify-center p-4"><EmptyState message="Nenhum dado de estoque disponível para montar a visão geral." /></div>;

  const filterTrigger = (
    <DialogTrigger asChild>
      <WorkspaceIconButton active={Boolean(brand || group || branch || months !== 3)} label="Abrir filtros da visão geral" title="Filtros">
        <Filter aria-hidden="true" className="h-4 w-4" />
      </WorkspaceIconButton>
    </DialogTrigger>
  );

  return <div aria-label="Visão geral do estoque" className="operational-dashboard flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" role="region">
    <Dialog open={filtersOpen} onOpenChange={setFiltersOpen}>
      <div aria-label="Controles da visão geral" className="operational-filter-control flex min-h-10 shrink-0 items-center gap-2 border-b border-border/60 bg-background/95 px-2.5 py-1.5" role="toolbar">
        <span className="text-[11px] text-muted-foreground">{number.format(precomputed?.filteredCount ?? filtered.length)} produtos analisados · saldo atual ao custo médio</span>
        <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{months ? `${months} meses` : 'Todo o histórico'}</span>
        {onRefresh && (
          <WorkspaceIconButton label="Atualizar visão geral" aria-busy={isFetching || undefined} disabled={isFetching} onClick={onRefresh}>
            {isFetching ? <LoadingIndicator size="sm" /> : <RefreshCw aria-hidden="true" className="h-4 w-4" />}
          </WorkspaceIconButton>
        )}
        {actionsContainer ? createPortal(filterTrigger, actionsContainer) : filterTrigger}
      </div>
      <DialogContent className="operational-overlay max-w-md border-border/80 bg-card p-4">
        <DialogHeader><DialogTitle className="flex items-center gap-2 text-sm"><Filter className="h-4 w-4 text-primary" />Filtros da visão geral</DialogTitle></DialogHeader>
        <div className="grid gap-3 pt-2">
          <label className="grid gap-1 text-xs text-muted-foreground">Período<select aria-label="Período da visão geral" className="h-9 border border-border bg-background px-2 text-sm text-foreground" value={months} onChange={(event) => setMonths(Number(event.target.value))}>{filiais && <option value={0}>Todo o histórico</option>}<option value={3}>Últimos 3 meses</option><option value={6}>Últimos 6 meses</option><option value={12}>Últimos 12 meses</option></select></label>
          <label className="grid gap-1 text-xs text-muted-foreground">Marca<select aria-label="Filtrar por marca" className="h-9 border border-border bg-background px-2 text-sm text-foreground" value={brand} onChange={(event) => changeFilters({brand: event.target.value, group, branch})}><option value="">Todas as marcas</option>{visibleOptions.brands.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label className="grid gap-1 text-xs text-muted-foreground">Grupo<select aria-label="Filtrar por grupo" className="h-9 border border-border bg-background px-2 text-sm text-foreground" value={group} onChange={(event) => changeFilters({brand, group: event.target.value, branch})}><option value="">Todos os grupos</option>{visibleOptions.groups.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label className="grid gap-1 text-xs text-muted-foreground">Filial<select aria-label="Filtrar por filial" className="h-9 border border-border bg-background px-2 text-sm text-foreground" value={branch} onChange={(event) => changeFilters({brand, group, branch: event.target.value})}>{filiais ? filiais.map(f => <option key={f.codigo} value={f.codigo}>{f.nome} · Filial {f.codigo}</option>) : <><option value="">Todas as filiais</option>{visibleOptions.branches.map((item) => <option key={item}>{item}</option>)}</>}</select></label>
          <Button className="mt-1 w-full" onClick={() => setFiltersOpen(false)} type="button">Aplicar filtros</Button>
        </div>
      </DialogContent>
    </Dialog>
    <div className="operational-kpi-grid grid shrink-0 grid-cols-2 gap-px border-b border-border/60 bg-border/60 sm:grid-cols-4 lg:grid-cols-8">
      <Metric label="Produtos" value={number.format(summary.totalProducts)} icon={Package} onClick={() => onOpenCentral('all')} />
      <Metric label="Com estoque" value={number.format(summary.withStock)} icon={PackageCheck} tone="positive" onClick={() => onOpenCentral('with-stock')} />
      <Metric label="Estoque (custo médio)" value={currency.format(summary.totalValue)} icon={CircleDollarSign} />
      <Metric label="Sem estoque" value={number.format(summary.out)} icon={ArrowDownRight} tone="danger" onClick={() => onOpenCentral('out')} />
      <Metric label="Críticos" value={number.format(summary.critical)} icon={AlertTriangle} tone="danger" onClick={() => onOpenCentral('critical')} />
      <Metric label="Excesso" value={number.format(summary.excess)} icon={TrendingUp} tone="attention" onClick={() => onOpenCentral('excess')} />
      <Metric label="Capital parado" value={currency.format(summary.idleCapital)} icon={CircleDollarSign} tone="attention" />
      <Metric label="Vendas líquidas (qtd.)" value={number.format(summary.sales)} icon={ShoppingCart} />
    </div>
    <div className="grid min-h-0 flex-1 auto-rows-min items-start gap-2 overflow-y-auto overscroll-contain p-2 lg:grid-cols-12">
      <Panel className="lg:col-span-7" title="Vendas e compras líquidas por mês" action={<div className="flex gap-1">{(['value', 'quantity'] as OverviewMetric[]).map((item) => <Button key={item} aria-pressed={chartMetric === item} className="h-6 px-1.5 text-[10px]" onClick={() => setChartMetric(item)} size="sm" type="button" variant={chartMetric === item ? 'secondary' : 'ghost'}>{item === 'value' ? 'Valor' : item === 'quantity' ? 'Quantidade' : '%'}</Button>)}</div>}>
        {chartData.length ? <div className="h-48 min-h-0 sm:h-56"><ResponsiveContainer height="100%" width="100%"><AreaChart data={chartData} margin={{ left: 0, right: 8, top: 6 }}><defs><linearGradient id="estoque-evolution-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="var(--pelegrini-accent)" stopOpacity={0.42} /><stop offset="58%" stopColor="var(--pelegrini-primary)" stopOpacity={0.18} /><stop offset="100%" stopColor="var(--pelegrini-primary)" stopOpacity={0.02} /></linearGradient></defs><CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" vertical={false} /><XAxis dataKey="mes" tick={{ fontSize: 10 }} tickLine={false} /><YAxis tick={{ fontSize: 10 }} tickLine={false} width={48} /><Tooltip content={<OverviewTooltip metric={chartMetric} />} /><Area activeDot={{ fill: 'var(--pelegrini-accent)', r: 5, stroke: 'hsl(var(--card))', strokeWidth: 2 }} dataKey="principal" fill="url(#estoque-evolution-fill)" name="Vendas líquidas" stroke="var(--pelegrini-accent)" strokeWidth={2.5} type="monotone" isAnimationActive={!reduceMotion} animationDuration={220} /><Area dataKey="comprasIndicador" name="Compras líquidas" stroke="hsl(var(--chart-3))" fill="transparent" type="monotone" isAnimationActive={!reduceMotion} animationDuration={220} /></AreaChart></ResponsiveContainer></div> : <EmptyState message="Sem movimentações no período selecionado." />}
      </Panel>
      <Panel className="lg:col-span-5" title="Distribuição por marca" action={<div className="flex gap-1">{(['value', 'quantity', 'percent'] as OverviewMetric[]).map((item) => <Button key={item} aria-pressed={distributionMetric === item} className="h-6 px-1.5 text-[10px]" onClick={() => setDistributionMetric(item)} size="sm" type="button" variant={distributionMetric === item ? 'secondary' : 'ghost'}>{item === 'value' ? 'Valor' : item === 'quantity' ? 'Qtd.' : '%'}</Button>)}</div>}>
        {distribution.length ? <div className="grid grid-cols-1 items-center gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(10rem,12rem)]"><div className="h-48 min-h-0 sm:h-56"><ResponsiveContainer height="100%" width="100%"><PieChart onMouseLeave={() => { setBrandChartActive(false); setHoveredBrand(''); }}><Pie data={distribution} dataKey={distributionMetric === 'value' ? 'value' : distributionMetric === 'quantity' ? 'quantity' : 'percent'} innerRadius="54%" outerRadius="80%" isAnimationActive={!reduceMotion} animationDuration={220} paddingAngle={2} onClick={(item) => changeFilters({brand: String(item.name), group, branch})} onMouseEnter={(_, index) => { setBrandChartActive(true); setHoveredBrand(distribution[index]?.name ?? ''); }}>{distribution.map((item, index) => <Cell fill={colors[index % colors.length]} fillOpacity={hoveredBrand && hoveredBrand !== item.name ? 0.34 : 1} key={item.name} />)}</Pie><Tooltip active={brandChartActive} content={<OverviewTooltip metric={distributionMetric} />} /></PieChart></ResponsiveContainer></div><div className="grid content-center gap-1.5">{distribution.slice(0, 6).map((item, index) => <button className={cn('flex min-w-0 flex-1 items-center gap-2 rounded-sm px-1.5 py-1 text-left text-[11px] transition-colors hover:bg-muted/40', hoveredBrand === item.name && 'bg-muted/50 text-foreground')} key={item.name} onClick={() => changeFilters({brand: item.name, group, branch})} onMouseEnter={() => setHoveredBrand(item.name)} onMouseLeave={() => setHoveredBrand('')} type="button"><i className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: colors[index % colors.length] }} /><span className="min-w-0 flex-1 truncate">{item.name}</span><span className="shrink-0 tabular-nums text-muted-foreground">{metricValue(item)}</span></button>)}</div></div> : <EmptyState message="Sem dados por marca." />}
      </Panel>
      <Panel className="lg:col-span-4" title="Maior valor em estoque"><Ranking items={topValue} value={(item) => currency.format(item.valor_estoque)} onSelect={() => onOpenCentral('all')} /></Panel>
      <Panel className="lg:col-span-4" title="Maior risco de ruptura"><Ranking items={topRisk} value={(item) => item.cobertura_meses === null ? 'Sem vendas' : `${item.cobertura_meses.toFixed(1)} meses`} danger onSelect={() => onOpenCentral('critical')} /></Panel>
      <Panel className="lg:col-span-4" title="Maior excesso"><Ranking items={topExcess} value={(item) => currency.format(item.valor_estoque)} attention onSelect={() => onOpenCentral('excess')} /></Panel>
    </div>
  </div>;
}

function Ranking({ items, value, onSelect, danger, attention }: { items: OverviewRankItem[]; value: (item: OverviewRankItem) => string; onSelect: () => void; danger?: boolean; attention?: boolean }) {
  return items.length ? <div aria-label="Ranking de produtos" className="space-y-1">{items.map((item, index) => <button className="flex w-full items-center gap-2 border-b border-border/40 px-1 py-1 text-left last:border-0 hover:bg-muted/30" key={`${item.cod_produto}-${index}`} onClick={onSelect} type="button"><span className="w-4 shrink-0 text-[10px] text-muted-foreground">{index + 1}</span><span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium">{item.produto}</span><span className="block truncate text-[10px] text-muted-foreground">{item.marca}</span></span><span className={cn('shrink-0 text-xs tabular-nums', danger && 'text-destructive', attention && 'text-warning')}>{value(item)}</span></button>)}</div> : <div className="flex min-h-20 items-center justify-center text-xs text-muted-foreground">Sem dados no filtro.</div>;
}

function OverviewTooltip({ active, payload, label, metric }: { active?: boolean; payload?: Array<{ name?: string; value?: number }>; label?: string; metric: OverviewMetric }) {
  if (!active || !payload?.length) return null;
  const format = (value: number) => metric === 'value' ? currency.format(value) : metric === 'quantity' ? number.format(value) : `${value.toFixed(1)}%`;
  return <div className="operational-overlay rounded border border-border/80 bg-card/95 px-3 py-2 text-xs shadow-lg"><div className="mb-1 text-muted-foreground">{label ?? payload[0].name}</div>{payload.map((item,index) => <div key={`${item.name}-${index}`} className="flex gap-3"><span>{item.name}</span><strong className="font-semibold text-foreground">{format(item.value ?? 0)}</strong></div>)}</div>;
}
