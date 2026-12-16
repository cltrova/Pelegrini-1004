import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowUpRight, ChartNoAxesCombined, CircleDollarSign, SlidersHorizontal, Target, TrendingDown, TrendingUp } from 'lucide-react';
import { FittedMetricValue } from '@/components/common/FittedMetricValue';
import { SearchableFilterSelect } from '@/components/common/SearchableFilterSelect';
import { Button } from '@/components/ui/button';
import { Navigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { usePelegriniRevenueScenario } from '@/hooks/usePelegriniRevenueScenario';
import { canOpenRevenueScenario, clampScenarioChange, MAX_SCENARIO_CHANGE, MIN_SCENARIO_CHANGE, matchesScenario, scenarioDimensions, scenarioOptions, scenarioChangeFromSlider, scenarioSliderPosition, prepareRevenueScenario, projectRevenueScenario,
  type ScenarioFilters } from '@/lib/commercial-revenue-scenario';
import './revenue-scenario.css';

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const percentage = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 });
const monthFormat = new Intl.DateTimeFormat('pt-BR', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const money = (value: number) => currency.format(value);
const percent = (value: number) => percentage.format(value);
const delta = (value: number) => Math.abs(value) < 0.005 ? money(0) : value > 0 ? '+' + money(value) : money(value);
const monthLabel = (month: string) => monthFormat.format(new Date(month + '-01T00:00:00Z'));
const dimensions = ['customer', 'brand', 'uf'] as const;
const anyPurchase: ScenarioFilters = { customer: '', brand: '', uf: '' };
const allLabels = { customer: 'Todos os clientes', brand: 'Todas as marcas', uf: 'Todas as UFs' };
const signedPercent = (value: number) => (value > 0 ? '+' : '') + percent(value / 100);

const commercialToday = () => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit',
}).format(new Date());

export default function RevenueScenarioPage() {
  const { filialAtiva } = useFilialSelecionada();
  const { isMaster, user } = useAuth();
  const { codEmpresaAtiva, usuarioId } = useEmpresaAtiva();
  if (!canOpenRevenueScenario(isMaster, user?.email)) return <Navigate to="/financeiro" replace />;
  if (filialAtiva !== 'transmissao' && filialAtiva !== 'chevrolet') {
    return <p className="p-4">Selecione uma filial para simular a receita.</p>;
  }
  return <div className="min-h-0 flex-1 overflow-y-auto">
    <Scenario key={`${usuarioId}:${codEmpresaAtiva}:${filialAtiva}`} />
  </div>;
}

function Scenario() {
  const [month, setMonth] = useState(() => commercialToday().slice(0, 7));
  const [selection, setSelection] = useState<ScenarioFilters | null>(null);
  const [change, setChange] = useState('-20');
  const [dragging, setDragging] = useState(false);
  const [sliderValue, setSliderValue] = useState<number | null>(null);
  useEffect(() => {
    if (!dragging) return;
    const finish = () => setDragging(false);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', finish);
    return () => {
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
    };
  }, [dragging]);
  const months = useMemo(() => {
    const [year, currentMonth] = commercialToday().split('-').map(Number);
    return Array.from({ length: 12 }, (_, offset) => {
      const value = new Date(Date.UTC(year, currentMonth - 1 - offset, 1)).toISOString().slice(0, 7);
      return { value, label: monthLabel(value) };
    });
  }, []);
  const query = usePelegriniRevenueScenario(month);
  const report = query.data;
  const options = useMemo(() => ({
    customer: scenarioOptions(report?.rows ?? [], 'customer'),
    brand: scenarioOptions(report?.rows ?? [], 'brand'),
    uf: scenarioOptions(report?.rows ?? [], 'uf'),
  }), [report]);
  const customerLeader = options.customer.find(option => option.revenue > 0);
  const brandLeader = options.brand.find(option => option.revenue > 0);
  const regionLeader = options.uf.find(option => option.revenue > 0)?.value ?? '';
  const presets = [
    { label: 'Cliente líder reduz compras', rate: -20, filters: { ...anyPurchase, customer: customerLeader?.value ?? '' }, available: !!customerLeader, detail: customerLeader?.label },
    { label: 'Marca líder perde vendas', rate: -15, filters: { ...anyPurchase, brand: brandLeader?.value ?? '' }, available: !!brandLeader, detail: brandLeader?.label },
    { label: 'UF líder perde vendas', rate: -30,
      filters: { ...anyPurchase, uf: regionLeader }, available: !!regionLeader, detail: regionLeader },
    { label: 'Cliente líder amplia compras', rate: 20, filters: { ...anyPurchase, customer: customerLeader?.value ?? '' }, available: !!customerLeader, detail: customerLeader?.label },
    { label: 'Marca líder ganha vendas', rate: 15, filters: { ...anyPurchase, brand: brandLeader?.value ?? '' }, available: !!brandLeader, detail: brandLeader?.label },
    { label: 'UF líder cresce', rate: 10,
      filters: { ...anyPurchase, uf: regionLeader }, available: !!regionLeader, detail: regionLeader },
  ];
  const filters = useMemo(() => selection ?? { ...anyPurchase, customer: customerLeader?.value ?? '' }, [selection, customerLeader]);
  const brandOptions = useMemo(() => {
    if (!filters.customer && !filters.uf) return options.brand;
    const customerAndRegion = { ...filters, brand: '' };
    const available = scenarioOptions(report?.rows.filter(row => matchesScenario(row, customerAndRegion)) ?? [], 'brand');
    const selectedBrand = options.brand.find(option => option.value === filters.brand);
    return selectedBrand && !available.some(option => option.value === selectedBrand.value)
      ? [...available, selectedBrand] : available;
  }, [filters, options.brand, report]);
  const filterOptions = { ...options, brand: brandOptions };
  const rate = clampScenarioChange(Number(change.replace(',', '.')));
  const sliderPosition = sliderValue ?? scenarioSliderPosition(rate);
  const fillEnd = (sliderPosition + 100) / 2;
  const variationTone = rate > 0 ? 'gain' : rate < 0 ? 'loss' : 'neutral';
  const trackStyle = {
    '--scenario-range-start': Math.min(50, fillEnd) + '%',
    '--scenario-range-end': Math.max(50, fillEnd) + '%',
  } as CSSProperties;
  const base = useMemo(() => report ? prepareRevenueScenario(report, filters) : null, [report, filters]);
  const simulation = base ? projectRevenueScenario(base, rate) : null;

  return <section className="scenario-workspace" aria-label="Simulador de receita" data-dragging={dragging}>
    <div className="scenario-filters"
      role="group" aria-label="Filtros da simulação">
      <div className="flex min-w-0 items-center gap-2">
        <SearchableFilterSelect className="scenario-filter-trigger flex-1 min-w-0" showLabel label="Mês" options={months} value={month} onValueChange={setMonth} />
      </div>
      {dimensions.map(dimension =>
        <SearchableFilterSelect key={dimension} className="scenario-filter-trigger" showLabel label={scenarioDimensions[dimension]} options={filterOptions[dimension]} value={filters[dimension]}
          allLabel={allLabels[dimension]} onValueChange={value => setSelection({ ...filters, [dimension]: value })}
          loading={query.isPending} disabled={!filterOptions[dimension].length && !filters[dimension]} />)}
    </div>
    {query.isPending ? <p className="scenario-card p-4" role="status">Carregando dados do período…</p>
      : query.isError ? <div className="scenario-card flex flex-wrap items-center justify-between gap-2 p-4" role="alert">
        {query.error.message}<Button variant="outline" size="sm" onClick={() => void query.refetch()}>Tentar novamente</Button>
      </div> : report && simulation && <>
        <section className="scenario-quick" aria-label="Cenários rápidos">
          <h2>Cenários rápidos</h2>
          <div className="scenario-presets">
            {presets.map(preset => {
              const active = preset.available && rate === preset.rate && dimensions.every(dimension => filters[dimension] === preset.filters[dimension]);
              const Icon = preset.rate < 0 ? TrendingDown : TrendingUp;
              return <button key={preset.label} type="button" className={'scenario-preset ' + (preset.rate < 0 ? 'negative' : 'positive')}
                disabled={!preset.available} aria-pressed={active}
                onClick={() => { setSelection(preset.filters); setSliderValue(null); setChange(String(preset.rate)); }}>
                <span className="scenario-preset-icon" aria-hidden="true"><Icon /></span>
                <span className="scenario-preset-copy">
                  <span>{preset.label}</span>
                  {preset.detail && <small><b>{preset.detail}</b></small>}
                </span>
                <span className="scenario-preset-end">
                  <ArrowUpRight aria-hidden="true" />
                  <strong>{signedPercent(preset.rate)}</strong>
                </span>
              </button>;
            })}
          </div>
          <div className="scenario-card scenario-adjustment" data-variation-tone={variationTone}>
            <div className="scenario-adjustment-label flex items-center gap-2 text-sm font-semibold">
              <SlidersHorizontal className="size-4" aria-hidden="true" />Variação nas compras
            </div>
            <input className="scenario-range" type="range" min="-100" max="100" step="any" style={trackStyle}
              aria-label="Ajustar variação nas compras" aria-valuemin={MIN_SCENARIO_CHANGE} aria-valuemax={MAX_SCENARIO_CHANGE}
              aria-valuenow={rate} aria-valuetext={signedPercent(rate)} value={sliderPosition}
              disabled={!simulation.matchedRows} onPointerDown={() => setDragging(true)}
              onChange={event => {
                const position = event.currentTarget.valueAsNumber;
                setSliderValue(position);
                setChange(String(scenarioChangeFromSlider(position)));
              }} />
            <div className="scenario-variation-field">
              {rate > 0 && !change.startsWith('+') && <span aria-hidden="true">+</span>}
              <input type="text" autoComplete="off" spellCheck={false} aria-label="Variação nas compras em porcentagem"
                disabled={!simulation.matchedRows} value={change}
                onChange={event => {
                  const value = event.currentTarget.value;
                  if (/^[+-]?\d*(?:[.,]\d*)?$/.test(value)) {
                    setSliderValue(null);
                    setChange(value);
                  }
                }}
                onBlur={() => setChange(String(rate).replace('.', ','))} />
              <span className="scenario-percent" aria-hidden="true">%</span>
            </div>
            {!simulation.matchedRows && <small className="scenario-no-matches" role="status">Sem compras para esses filtros.</small>}
          </div>
        </section>
        <ScenarioResults goal={query.goalTotals} simulation={simulation} />
      </>}
  </section>;
}

function ScenarioResults({ goal, simulation }: {
  goal?: { target: number; realized: number };
  simulation: ReturnType<typeof projectRevenueScenario>;
}) {
  const { totals } = simulation;
  const projected = totals.revenue + totals.revenueDelta;
  const marginProjected = totals.margin + totals.marginDelta;
  const activeGoal = goal && goal.target > 0 ? goal : undefined;

  return <>
    <RevenueWaterfall actual={totals.revenue} projected={projected} change={totals.revenueDelta} />
    <div className="scenario-summaries">
      <Comparison title="Receita do mês" icon={<CircleDollarSign />} amount={projected} change={totals.revenueDelta}
        rows={[{ label: 'Faturado', value: totals.revenue }, { label: 'Simulado', value: projected }]} />
      <Comparison title="Margem bruta" icon={<ChartNoAxesCombined />}
        amount={totals.covered > 0 ? marginProjected : undefined}
        change={totals.covered > 0 ? totals.marginDelta : undefined}
        rows={totals.covered > 0 ? [{ label: 'Base', value: totals.margin }, { label: 'Simulada', value: marginProjected }] : []}
        status="Margem indisponível no período" />
      <Comparison title="Meta RSYS" icon={<Target />} amount={activeGoal?.realized}
        rows={activeGoal ? [{ label: 'Realizado', value: activeGoal.realized }, { label: 'Meta', value: activeGoal.target }] : []}
        status={goal ? 'Sem meta no período' : 'Metas indisponíveis'}
        context={activeGoal && <span className="scenario-goal-context">
          <strong>{percent(activeGoal.realized / activeGoal.target)}</strong> da meta · Realizado
        </span>} />
    </div>
  </>;
}

function Comparison({ title, icon, amount, change, rows, status, context }: {
  title: string; icon: ReactNode; amount?: number; change?: number; rows: { label: string; value: number }[];
  status?: string; context?: ReactNode;
}) {
  const low = Math.min(0, ...rows.map(row => row.value));
  const high = Math.max(0, ...rows.map(row => row.value));
  const scale = Math.max(1, high - low);
  const zero = -low / scale * 100;
  return <section className="scenario-card scenario-summary">
    <div className="scenario-summary-heading">
      <h2>{icon}{title}</h2>{context}
    </div>
    {amount !== undefined ? <>
      <div className="scenario-summary-result">
        <strong>{money(amount)}</strong>{change !== undefined && <span className={impactColor(change)}>{delta(change)}</span>}
      </div>
      <dl className="scenario-summary-rows" style={{ '--scenario-summary-zero': zero + '%' } as CSSProperties}>
        {rows.map((row, index) => <div className="scenario-summary-row" key={row.label}>
          <div><dt>{row.label}</dt><dd>{money(row.value)}</dd></div>
          <div className="scenario-summary-track" aria-hidden="true">
            <i className={row.value < 0 ? 'negative' : row.label === 'Meta' ? 'target' : index === 1 ? 'simulated' : 'actual'}
              style={{ left: (Math.min(0, row.value) - low) / scale * 100 + '%', width: Math.abs(row.value) / scale * 100 + '%' }} />
            {low < 0 && high > 0 && <span className="scenario-summary-zero" />}
          </div>
        </div>)}
      </dl>
    </> : <p className="text-sm text-muted-foreground">{status}</p>}
  </section>;
}

function RevenueWaterfall({ actual, projected, change }: { actual: number; projected: number; change: number }) {
  const low = Math.min(0, actual, projected);
  const high = Math.max(0, actual, projected);
  const y = (value: number) => high === low ? 94 : 6 + (high - value) / (high - low) * 88;
  const columns = [
    { label: 'Faturado', value: money(actual), start: 0, end: actual, tone: actual < 0 ? 'loss' : 'actual' },
    { label: 'Diferença', value: delta(change), start: actual, end: projected, tone: change < -0.005 ? 'loss' : change >= 0.005 ? 'gain' : 'flat' },
    { label: 'Simulado', value: money(projected), start: 0, end: projected, tone: projected < 0 ? 'loss' : 'projected' },
  ];

  return <figure className="scenario-card scenario-waterfall" aria-label="Do faturado ao cenário">
    <figcaption className="scenario-waterfall-caption">
      <h2>Do faturado ao cenário</h2>
    </figcaption>
    <div className="scenario-waterfall-values">
      {columns.map((column, index) => <div key={column.label}>
        <span>{column.label}</span>
        <strong className={index === 1 ? impactColor(change) : undefined}>
          <FittedMetricValue>{column.value}</FittedMetricValue>
        </strong>
      </div>)}
    </div>
    <div className="scenario-waterfall-plot" aria-hidden="true">
      <div className="scenario-waterfall-zero" style={{ top: y(0) + '%' }}>
        {low < 0 && <span>0</span>}
      </div>
      <div className="scenario-waterfall-link first" style={{ top: y(actual) + '%' }} />
      <div className="scenario-waterfall-link last" style={{ top: y(projected) + '%' }} />
      {columns.map(column => <div key={column.label} className="scenario-waterfall-column">
        <div className={'scenario-waterfall-bar ' + column.tone}
          style={{ top: y(Math.max(column.start, column.end)) + '%', height: Math.abs(y(column.start) - y(column.end)) + '%' }} />
      </div>)}
    </div>
  </figure>;
}

function impactColor(amount: number) {
  if (amount >= 0.005) return 'text-emerald-700 dark:text-emerald-300';
  if (amount <= -0.005) return 'text-red-700 dark:text-red-300';
  return 'text-muted-foreground';
}
