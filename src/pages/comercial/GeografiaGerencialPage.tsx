import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownRight, ArrowUpRight, ChartNoAxesCombined, Download, ExternalLink, Info, List, MapPinned, Search, X,
} from 'lucide-react';
import {
  Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis,
} from 'recharts';
import { toast } from 'sonner';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { ClienteDetalheDrilldown } from '@/components/comercial/ClienteDetalheDrilldown';
import { GeoFiltersPopover } from '@/components/comercial/geografia/GeoFilters';
import { GeoMap } from '@/components/comercial/geografia/GeoMap';
import { GeoRecords } from '@/components/comercial/geografia/GeoRecords';
import {
  defaultGeoFilters, geoCountryLabel, geoDimensions, geoLevelDimension, geoLevelLabels, geoManagerApi, geoMetricLabels,
  geoPeriod, geoValue, normalizedGeoText, GeoSourceUnavailableError, type GeoCompany, type GeoDimension, type GeoFilters,
  type GeoItem, type GeoKind, type GeoLevel, type GeoRecord, type GeoSeries, type GeoSummary, type Opportunity,
} from '@/components/comercial/geografia/geografiaApi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAuth } from '@/contexts/AuthContext';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { cn } from '@/lib/utils';
import { isCliente1004 } from '@/config/cliente1004';
import { resolveCodEmpresaBiParam } from '@/utils/filialEndpoint';
import '@/components/comercial/geografia/geoTypography.css';
import './GeografiaGerencialPage.css';

const dimensionLabels: Record<GeoDimension, string> = {
  countries: 'País', regions: 'Região', states: 'UF', cities: 'Cidade',
  clients: 'Cliente', salespeople: 'Vendedor da venda', owners: 'Responsável pela carteira',
};
const opportunityLabels: Record<Opportunity, string> = {
  semCompra: 'Não comprou no período', inativos90: 'Inativos · >90 dias', inativos180: 'Inativos · >180 dias',
};
const pct = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const axis = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });

function Panel({ title, actions, children, name }: {
  title: string; actions?: ReactNode; children: ReactNode; name: string;
}) {
  return (
    <section className={cn('geo-panel', `geo-panel--${name}`)} aria-labelledby={`geo-${name}-title`}>
      <header className="geo-panel-heading">
        <h2 id={`geo-${name}-title`}>{title}</h2>
        {actions && <div className="geo-panel-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

function Metric({ title, value, money = false, description }: {
  title: string; value?: number | null; money?: boolean; description: string;
}) {
  return (
    <div className="geo-kpi">
      <div className="geo-kpi-label">
        <span>{title}</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" className="geo-info" aria-label={`Como calcular ${title}`}><Info size={13} aria-hidden="true" /></button>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">{description}</TooltipContent>
        </Tooltip>
      </div>
      <strong>{geoValue(value, money)}</strong>
    </div>
  );
}

function MetricStrip({ summary, level }: { summary: GeoSummary; level: GeoLevel }) {
  const kpi = summary.kpis;
  return (
    <section className="geo-kpis" aria-label="Indicadores do recorte">
      <Metric title="Venda líquida" money value={kpi.venda} description="Soma dos movimentos fiscais líquidos elegíveis, incluindo as devoluções aplicáveis." />
      <Metric title="Compradores" value={kpi.compradores} description="Clientes distintos com movimento fiscal positivo no período." />
      <Metric title="Ticket médio" money value={kpi.ticket} description="Venda líquida dividida pelos documentos com movimento positivo. Cada documento é identificado por empresa, tipo e número." />
      <Metric title="Cidades com compra" value={kpi.cidades} description="Localidades distintas com movimento positivo identificadas como cidade." />
      <Metric
        title={level === 'pais' ? 'Países com cadastro' : 'UFs com compra'} value={kpi.localidades}
        description={level === 'pais' ? 'Países identificados no cadastro atual da carteira.' : 'Unidades da Federação distintas com movimento positivo no período.'}
      />
    </section>
  );
}

function Ranking({ summary, filters, active, onActive, onSelect, onDetails }: {
  summary: GeoSummary; filters: GeoFilters; active: string | null; onActive: (key: string | null) => void;
  onSelect: (item: GeoItem, merge: boolean) => void; onDetails: (item: GeoItem) => void;
}) {
  const [sort, setSort] = useState<'maiores' | 'nunca'>('maiores');
  const [search, setSearch] = useState('');
  const pendingClick = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(pendingClick.current), []);
  const never = filters.level === 'cidade' && sort === 'nunca';
  const source = never ? summary.neverBilled : summary.locations;
  const term = normalizedGeoText(search);
  const rows = source.map((item, index) => ({
    item: filters.level === 'pais' ? { ...item, label: geoCountryLabel(item.label) } : item, index,
  })).filter(({ item }) =>
    !term || normalizedGeoText(`${item.label} ${item.uf ?? ''} ${item.ibge ?? ''}`).includes(term));
  const max = source.reduce((value, item) => Math.max(value, Math.abs(item.value ?? 0)), 0);
  const selected = filters[geoLevelDimension[filters.level]];

  const select = (event: MouseEvent<HTMLButtonElement>, item: GeoItem) => {
    clearTimeout(pendingClick.current);
    const merge = event.ctrlKey || event.metaKey;
    if (event.detail === 0) onSelect(item, merge);
    else if (event.detail === 1) pendingClick.current = setTimeout(() => onSelect(item, merge), 400);
  };

  async function exportCities() {
    try {
      const XLSX = await import('xlsx');
      const sheet = XLSX.utils.json_to_sheet(rows.map(({ item }) => ({
        Cidade: item.label.replace(/\s*[·–—-]\s*[A-Z]{2}$/, ''), UF: item.uf, 'Código IBGE': item.ibge,
      })));
      const file = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(file, sheet, 'Municípios');
      XLSX.writeFile(file, 'municipios-sem-compradores.xlsx');
    } catch {
      toast.error('Não foi possível baixar a lista de municípios.');
    }
  }

  return (
    <Panel title="Ranking" name="ranking" actions={filters.level === 'cidade' && (
      <div className="geo-segment" role="group" aria-label="Tipo de ranking municipal">
        <button type="button" onClick={() => setSort('maiores')} aria-pressed={!never}>Maiores</button>
        <button type="button" onClick={() => setSort('nunca')} aria-pressed={never}>Nunca faturaram</button>
      </div>
    )}>
      {filters.level === 'cidade' && (
        <div className="geo-ranking-tools">
          <label className="geo-search">
            <Search size={15} aria-hidden="true" />
            <Input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar cidade ou UF" aria-label="Buscar cidade no ranking" />
          </label>
          {never && (
            <Button type="button" variant="outline" size="icon" className="h-9 w-9 shrink-0"
              aria-label="Baixar municípios em XLSX" title="Baixar municípios em XLSX"
              disabled={!rows.length} onClick={() => void exportCities()}>
              <Download aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
      {never && <p className="geo-panel-note">Municípios com zero compradores e cobertura fiscal no recorte.</p>}
      <div className="geo-ranking-list" role="region" tabIndex={0} aria-label="Localidades do ranking">
        {rows.length === 0 && (
          <p className="geo-inline-empty">
            {never && summary.coverage !== 'complete' ? 'A cobertura fiscal deste recorte ainda não permite confirmar municípios sem compradores.' : 'Nenhuma localidade neste recorte.'}
          </p>
        )}
        {rows.map(({ item, index }) => (
          <div
            key={item.key}
            className={cn('geo-ranked-row', (item.key === active || selected.includes(item.key)) && 'geo-ranked-row--active')}
            onMouseEnter={() => onActive(item.key)} onMouseLeave={() => onActive(null)}
            onFocus={() => onActive(item.key)} onBlur={() => onActive(null)}
          >
            <button
              type="button" className="geo-rank-select" aria-pressed={selected.includes(item.key)}
              onClick={event => select(event, item)}
              onDoubleClick={() => { clearTimeout(pendingClick.current); onDetails(item); }}
            >
              <span className="geo-rank-position">{index + 1}</span>
              <span className="geo-rank-name" title={item.label}>{item.label}</span>
              <span className={cn('geo-rank-value', (item.value ?? 0) < 0 && 'geo-negative')}>
                {geoValue(item.value, !never && filters.metric === 'venda')}
              </span>
              <span className="geo-rank-track" aria-hidden="true">
                <span className={cn('geo-rank-fill', (item.value ?? 0) < 0 && 'geo-rank-fill--negative')}
                  style={{ width: `${max ? Math.abs(item.value ?? 0) * 100 / max : 0}%` }} />
              </span>
            </button>
            <button type="button" className="geo-row-detail" aria-label={`Abrir detalhes de ${item.label}`} onClick={() => onDetails(item)}>
              <ExternalLink size={14} aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    </Panel>
  );
}

function Evolution({ data, loading, failed }: { data?: GeoSeries; loading: boolean; failed: boolean }) {
  return (
    <Panel title="Evolução" name="evolucao" actions={data?.change != null && (
      <span className={cn('geo-delta', data.change >= 0 ? 'geo-positive' : 'geo-negative')}>
        {data.change >= 0 ? <ArrowUpRight size={14} aria-hidden="true" /> : <ArrowDownRight size={14} aria-hidden="true" />}
        {pct.format(data.change / 100)}
      </span>
    )}>
      {loading ? <LoadingState variant="content" message="Carregando evolução geográfica" className="geo-chart-state" /> : failed ? (
        <p role="alert" className="geo-inline-empty">A evolução do período está indisponível.</p>
      ) : !data?.points.some(point => point.current != null || point.previous != null) ? (
        <p className="geo-inline-empty">Sem movimentos com cobertura neste período.</p>
      ) : (
        <>
          <div className="geo-series-legend">
            <span><i />Período atual</span>
            <span><i />Ano anterior</span>
            {data.points.some(point => point.partial) && <span>* Período parcial</span>}
          </div>
          <div className="geo-chart-frame" aria-label="Comparação da venda líquida com o ano anterior">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={data.points.map(point => ({ ...point, tick: `${point.label}${point.partial ? '*' : ''}` }))}
                margin={{ top: 5, right: 14, bottom: 2, left: 2 }}>
                <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeDasharray="2 5" />
                <XAxis dataKey="tick" tick={{ fontSize: 10 }} minTickGap={14} tickLine={false} axisLine={false} />
                <YAxis tickFormatter={axis.format} tick={{ fontSize: 10 }} width={50} tickLine={false} axisLine={false} />
                <ChartTooltip
                  cursor={{ fill: 'hsl(var(--muted) / 0.45)', stroke: 'hsl(var(--border))' }}
                  contentStyle={{ background: 'hsl(var(--popover))', borderColor: 'hsl(var(--border))', borderRadius: 7 }}
                  itemStyle={{ color: 'hsl(var(--foreground))' }} labelStyle={{ color: 'hsl(var(--foreground))' }}
                  formatter={(value) => typeof value === 'number' ? geoValue(value, true) : 'Sem cobertura'}
                  filterNull={false}
                />
                {data.kind === 'bar' ? (
                  <Bar dataKey="previous" name="Ano anterior" fill="hsl(var(--chart-2) / 0.17)" stroke="var(--geo-previous)" strokeDasharray="3 2" radius={[2, 2, 0, 0]} isAnimationActive={false} />
                ) : (
                  <Line dataKey="previous" name="Ano anterior" stroke="var(--geo-previous)" strokeDasharray="4 3" strokeWidth={2} dot={false} isAnimationActive={false} />
                )}
                {data.kind === 'bar' ? (
                  <Bar dataKey="current" name="Período atual" fill="var(--geo-current)" radius={[2, 2, 0, 0]} isAnimationActive={false} />
                ) : (
                  <Line dataKey="current" name="Período atual" stroke="var(--geo-current)" strokeWidth={2.4} dot={false} isAnimationActive={false} />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </Panel>
  );
}

function Opportunities({ summary, onOpen, onDetails }: {
  summary: GeoSummary; onOpen: (category?: Opportunity) => void; onDetails: (item: GeoItem) => void;
}) {
  const counts = summary.opportunities;
  return (
    <Panel title="Oportunidades" name="oportunidades"
      actions={<Button onClick={() => onOpen()} variant="ghost" size="sm" className="h-7">Ver clientes <ArrowUpRight aria-hidden="true" /></Button>}>
      <div className="geo-opportunity-metrics">
        {(Object.keys(opportunityLabels) as Opportunity[]).map(key => (
          <button type="button" onClick={() => onOpen(key)} key={key}>
            <span>{opportunityLabels[key]}</span>
            <strong>{geoValue(counts[key])}</strong>
          </button>
        ))}
      </div>
      <div className="geo-declines">
        <h3>Localidades em queda</h3>
        {counts.declines.length === 0 && <p className="text-muted-foreground">Nenhuma queda com base comparável.</p>}
        {counts.declines.map(item => (
          <button type="button" key={item.key} onClick={() => onDetails(item)}>
            <span className="truncate">{item.label}</span>
            <span className="geo-negative">{geoValue(item.delta ?? item.value, true)}{item.percent == null ? '' : ` · ${pct.format(item.percent / 100)}`}</span>
          </button>
        ))}
      </div>
    </Panel>
  );
}

function AppliedFilters({ filters, labels, onChange }: {
  filters: GeoFilters; labels: ReadonlyMap<string, string>; onChange: (next: GeoFilters) => void;
}) {
  const makeChip = (key: string, label: string, next: GeoFilters) => (
    <button key={key} type="button" title={label} aria-label={`Remover ${label}`} onClick={() => onChange(next)}>
      <span>{label}</span><X aria-hidden="true" size={13} />
    </button>
  );
  const selection = geoDimensions.flatMap(dimension => filters[dimension].map(value => {
    const name = labels.get(`${dimension}:${value}`) ?? value;
    const label = `${dimensionLabels[dimension]} · ${dimension === 'countries' ? geoCountryLabel(name) : name}`;
    return makeChip(`${dimension}:${value}`, label, { ...filters, [dimension]: filters[dimension].filter(item => item !== value) });
  }));
  const facets = [
    ['sellerType', 'Tipo do vendedor'], ['sellerStatus', 'Situação do vendedor'],
    ['ownerType', 'Tipo do responsável'], ['ownerStatus', 'Situação do responsável'],
  ] as const;
  const descriptions = { internal: 'Internos', external: 'Externos', active: 'Ativos', inactive: 'Inativos' };
  facets.forEach(([facet, title]) => {
    const value = filters[facet];
    if (value !== 'all') selection.push(makeChip(facet, `${title} · ${descriptions[value]}`, { ...filters, [facet]: 'all' }));
  });
  return selection.length > 0 ? <div className="geo-applied" aria-label="Filtros aplicados">{selection}</div> : null;
}

interface GeografiaGerencialProps {
  unavailable?: (retry: () => void) => ReactNode;
}

function GeoManager({ empresa, userId, unavailable }: GeografiaGerencialProps & { empresa: GeoCompany; userId?: string }) {
  const [filters, setFilters] = useState(defaultGeoFilters);
  const [mode, setMode] = useState<'painel' | 'registros'>('painel');
  const [kind, setKind] = useState<GeoKind>('clientes');
  const [detailsKind, setDetailsKind] = useState<GeoKind>('clientes');
  const [opportunity, setOpportunity] = useState<Opportunity>();
  const [active, setActive] = useState<string | null>(null);
  const [details, setDetails] = useState<GeoItem | null>(null);
  const [profile, setProfile] = useState<GeoRecord | null>(null);
  const returnedFocus = useRef<HTMLElement | SVGElement | null>(null);
  const tabButton = useRef<HTMLButtonElement>(null);
  const labels = useRef(new Map<string, string>());
  const { canAccessRoute } = useAuth();
  const canOpenClient = canAccessRoute('/comercial/clientes');
  const base = ['geo-gerencial', userId, empresa] as const;
  const summary = useQuery({
    queryKey: [...base, 'resumo', filters], queryFn: ({ signal }) => geoManagerApi.summary(empresa, filters, userId, signal),
    enabled: !!userId, retry: false,
  });
  const series = useQuery({
    queryKey: [...base, 'serie', filters], queryFn: ({ signal }) => geoManagerApi.series(empresa, filters, userId, signal),
    enabled: !!userId && mode === 'painel' && !!summary.data, retry: false,
  });
  const appliedOptions = useQuery({
    queryKey: [...base, 'opcoes', filters], queryFn: ({ signal }) => geoManagerApi.options(empresa, filters, userId, signal),
    enabled: !!userId && geoDimensions.some(key => filters[key].some(id => !labels.current.has(`${key}:${id}`))),
    retry: false,
  });
  const appliedLabels = new Map(labels.current);
  geoDimensions.forEach(key => {
    appliedOptions.data?.[key]?.forEach(item => appliedLabels.set(`${key}:${item.key}`, item.label));
  });
  const dimension = geoLevelDimension[filters.level];
  const detailSummary = useQuery({
    queryKey: [...base, 'resumo-localidade', filters, details?.key],
    queryFn: ({ signal }) => geoManagerApi.summary(empresa, filters, userId, signal, details?.key),
    enabled: !!userId && !!details, retry: false,
  });
  const kpis = detailSummary.data?.kpis;

  useEffect(() => {
    summary.data?.locations.forEach(item => labels.current.set(`${dimension}:${item.key}`, item.label));
  }, [dimension, summary.data]);

  function openDetails(item: GeoItem) {
    returnedFocus.current = document.activeElement as HTMLElement | SVGElement | null;
    setDetailsKind('clientes');
    setDetails(item);
  }

  function pick(item: GeoItem, multi: boolean) {
    labels.current.set(`${dimension}:${item.key}`, item.label);
    setFilters(current => {
      const items = current[dimension];
      if (items.includes(item.key)) return { ...current, [dimension]: items.filter(key => key !== item.key) };
      return { ...current, [dimension]: multi ? [...items, item.key] : [item.key] };
    });
  }

  function changeLevel(level: GeoLevel) {
    setActive(null);
    setDetails(null);
    setFilters(current => ({ ...current, level, metric: level === 'pais' ? 'carteira' : current.metric }));
  }

  function openOpportunities(category?: Opportunity) {
    setKind('oportunidades');
    setOpportunity(category);
    setMode('registros');
  }

  if (unavailable && !summary.data && summary.error instanceof GeoSourceUnavailableError) {
    return unavailable(() => { void summary.refetch(); });
  }

  const openClient = canOpenClient ? setProfile : undefined;
  return (
    <section className="geo-page" aria-label="Inteligência geográfica">
      <header className="geo-header">
        <h1><MapPinned size={19} aria-hidden="true" />Inteligência geográfica</h1>
        <div className="geo-header-actions">
          <span className="geo-period">{geoPeriod(filters)}</span>
          <GeoFiltersPopover empresa={empresa} userId={userId} value={filters} onApply={setFilters} />
        </div>
      </header>
      <div className="geo-controls">
        <div className="geo-mode" role="group" aria-label="Visualização">
          <Button ref={tabButton} type="button" variant="outline" size="icon" aria-label="Painel" title="Painel"
            aria-pressed={mode === 'painel'} onClick={() => setMode('painel')}>
            <ChartNoAxesCombined aria-hidden="true" />
          </Button>
          <Button type="button" variant="outline" size="icon" aria-label="Registros" title="Registros"
            aria-pressed={mode === 'registros'} onClick={() => { setMode('registros'); setOpportunity(undefined); }}>
            <List aria-hidden="true" />
          </Button>
        </div>
        <label className="geo-select">
          <span>Nível</span>
          <select aria-label="Nível geográfico" value={filters.level} onChange={event => changeLevel(event.target.value as GeoLevel)}>
            {Object.entries(geoLevelLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
          </select>
        </label>
        <label className="geo-select">
          <span>Métrica</span>
          <select aria-label="Métrica" value={filters.metric} onChange={event => setFilters(current => ({ ...current, metric: event.target.value as GeoFilters['metric'] }))}>
            {Object.entries(geoMetricLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
          </select>
        </label>
      </div>
      <AppliedFilters filters={filters} labels={appliedLabels} onChange={setFilters} />
      {mode === 'registros' ? (
        <div className="geo-records-root">
          <GeoRecords empresa={empresa} userId={userId} filters={filters} kind={kind} opportunity={opportunity}
            onKindChange={value => { setKind(value); setOpportunity(undefined); }} onOpenClient={openClient} />
        </div>
      ) : summary.isError ? (
        <ErrorState className="geo-page-state" title="Não foi possível consultar a Inteligência geográfica"
          message={summary.error.message} onRetry={() => void summary.refetch()} />
      ) : !summary.data ? (
        <LoadingState message="Carregando a Inteligência geográfica" variant="content" className="geo-page-state" />
      ) : (
        <div className="geo-workspace">
          <MetricStrip summary={summary.data} level={filters.level} />
          {summary.data.coverage !== 'complete' && (
            <p className="geo-coverage" role="status">
              {summary.data.coverage === 'partial' ? 'Cobertura parcial do RSYS neste recorte.' : 'A cobertura fiscal deste recorte está indisponível.'}
            </p>
          )}
          {summary.data.unknownReturns > 0 && (
            <p className="geo-panel-note">Devoluções incluídas com origem não classificada: {geoValue(summary.data.unknownReturns)}.</p>
          )}
          <div className="geo-panels">
            <section className="geo-panel geo-panel--mapa" aria-label="Mapa">
              <GeoMap level={filters.level} items={summary.data.locations} selected={filters[dimension]}
                state={filters.states.length === 1 ? filters.states[0] : undefined} highlighted={active} onHighlight={setActive}
                onSelect={pick} onDetails={openDetails} coverageComplete={summary.data.mapCoverage.all}
                coveredKeys={summary.data.mapCoverage.keys}
                metricLabel={geoMetricLabels[filters.metric]} formatValue={value => geoValue(value, filters.metric === 'venda')} />
            </section>
            <Ranking key={filters.level} summary={summary.data} filters={filters} active={active} onActive={setActive} onSelect={pick} onDetails={openDetails} />
            <Evolution data={series.data} loading={series.isLoading} failed={series.isError} />
            <Opportunities summary={summary.data} onOpen={openOpportunities} onDetails={openDetails} />
          </div>
        </div>
      )}
      <Sheet open={!!details} onOpenChange={open => { if (!open) setDetails(null); }}>
        <SheetContent
          className="geo-detail-sheet"
          onCloseAutoFocus={event => {
            event.preventDefault();
            const trigger = returnedFocus.current;
            (trigger?.isConnected ? trigger : tabButton.current)?.focus();
          }}
        >
          {details && (
            <>
              <SheetHeader className="geo-detail-heading">
                <SheetTitle>{details.label}</SheetTitle>
                <SheetDescription>{geoPeriod(filters)}</SheetDescription>
              </SheetHeader>
              <div className="geo-detail-metrics" aria-busy={detailSummary.isFetching || undefined}>
                <Metric title="Venda líquida" money value={kpis?.venda} description="Movimentos fiscais líquidos elegíveis da localidade." />
                <Metric title="Compradores" value={kpis?.compradores} description="Clientes distintos com movimento positivo." />
                <Metric title="Carteira" value={kpis?.carteira} description="Clientes atendidos até a data final com localização no cadastro atual." />
              </div>
              {detailSummary.isError && <p className="geo-panel-note" role="alert">{detailSummary.error.message}</p>}
              <GeoRecords key={details.key} empresa={empresa} userId={userId} filters={filters} kind={detailsKind}
                locality={details.key} onKindChange={setDetailsKind} onOpenClient={openClient} />
            </>
          )}
        </SheetContent>
      </Sheet>
      {profile?.clienteRef && canOpenClient && (
        <ClienteDetalheDrilldown cliente={{ codigo: profile.clienteRef, nome: profile.nome }}
          open onOpenChange={open => { if (!open) setProfile(null); }}
          periodo={{ inicio: filters.start ?? `${filters.end.slice(0, 7)}-01`, fim: filters.end }} />
      )}
    </section>
  );
}

export default function GeografiaGerencialPage({ unavailable }: GeografiaGerencialProps) {
  const { empresa, codEmpresaAtiva, isLoading } = useEmpresaAtiva();
  const { filialAtiva } = useFilialSelecionada();
  const { user } = useAuth();
  const codigo = String(resolveCodEmpresaBiParam(empresa, filialAtiva) || codEmpresaAtiva || '');
  if (isLoading) return <LoadingState message="Carregando a filial" variant="content" />;
  if (!isCliente1004(codigo)) return <ErrorState title="Filial indisponível para Geografia" message="Selecione uma filial do Pelegrini no Comercial." />;
  return <GeoManager key={`${codigo}:${user?.id}`} empresa={codigo as GeoCompany} userId={user?.id} unavailable={unavailable} />;
}
