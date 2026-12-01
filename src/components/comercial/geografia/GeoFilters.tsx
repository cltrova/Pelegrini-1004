import { useId, useState, type FormEvent } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronDown, Filter } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { WorkspaceIconButton } from '@/components/enterprise/WorkspaceToolbar';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  defaultGeoFilters, geoCountryLabel, geoDimensions, geoManagerApi, normalizedGeoText,
  type GeoCompany, type GeoDimension, type GeoFilters, type GeoOption,
} from './geografiaApi';

interface GeoFiltersProps {
  empresa: GeoCompany;
  userId?: string;
  value: GeoFilters;
  onApply: (value: GeoFilters) => void;
}

type PeriodMode = 'year' | 'month' | 'manual' | 'history';
type GeoRange = Pick<GeoFilters, 'start' | 'end'>;
interface PeriodChoice {
  mode: PeriodMode;
  year: string;
  month: number;
}

const months = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];
const dimensionLabels: Record<GeoDimension, string> = {
  countries: 'País', regions: 'Região', states: 'UF', cities: 'Cidade',
  clients: 'Cliente', salespeople: 'Vendedor da venda', owners: 'Responsável pela carteira',
};
const selectClass = 'h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const fieldClass = 'block min-w-0 space-y-1 text-xs font-medium text-muted-foreground';

function calendarRange(mode: 'year' | 'month', year: string, month: number, today: string): GeoRange | null {
  if (!/^\d{4}$/.test(year) || year === '0000' || year > today.slice(0, 4)) return null;
  if (mode === 'year') return { start: `${year}-01-01`, end: year === today.slice(0, 4) ? today : `${year}-12-31` };

  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  if (start > today) return null;
  const lastDay = new Date(0);
  lastDay.setUTCFullYear(Number(year), month, 0);
  const end = lastDay.toISOString().slice(0, 10);
  return { start, end: end > today ? today : end };
}

function initialPeriod(range: GeoRange, today: string): PeriodChoice {
  const day = range.start || range.end || today;
  const year = day.slice(0, 4);
  const month = Number(day.slice(5, 7)) || 1;
  if (range.start === null) return { mode: 'history', year, month };

  for (const mode of ['month', 'year'] as const) {
    const preset = calendarRange(mode, year, month, today);
    if (preset?.start === range.start && preset.end === range.end) return { mode, year, month };
  }
  return { mode: 'manual', year, month };
}

function isCivilDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < '0001-01-01') return false;
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

function DimensionOptions({ id, label, options, selected, loading, onChange }: {
  id: string;
  label: string;
  options: GeoOption[];
  selected: string[];
  loading: boolean;
  onChange: (selection: string[]) => void;
}) {
  const [search, setSearch] = useState('');
  const term = normalizedGeoText(search);
  const visibleName = (name: string) => label === 'País' ? geoCountryLabel(name) : name;
  const available = new Map(options.map(({ key, label }) => [key, visibleName(label)]));
  const selection = new Set(selected);
  for (const key of selected) {
    if (!available.has(key)) available.set(key, visibleName(key));
  }
  const matches = [...available].filter(([key, name]) => (
    !term || normalizedGeoText(name).includes(term) || normalizedGeoText(key).includes(term)
  ));

  return (
    <div id={id} role="group" aria-label={label} className="space-y-2 rounded-md border border-border p-2">
      <Input
        type="search"
        aria-label={`Buscar ${label}`}
        placeholder="Buscar ou digitar código"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }}
        className="h-8"
      />
      {matches.length > 0 ? (
        <div className="max-h-36 overflow-auto overscroll-contain">
          {matches.map(([key, name]) => (
            <label key={key} className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-muted focus-within:bg-muted">
              <input
                type="checkbox"
                checked={selection.has(key)}
                className="h-4 w-4 shrink-0 accent-primary"
                onChange={() => onChange(selection.has(key) ? selected.filter((value) => value !== key) : [...selected, key].sort())}
              />
              <span className="min-w-0 break-words">{name}</span>
            </label>
          ))}
        </div>
      ) : !loading && (
        <p className="px-2 py-1 text-xs text-muted-foreground">{term ? 'Nenhuma opção encontrada.' : 'Sem opções neste recorte.'}</p>
      )}
    </div>
  );
}

function GeoFiltersForm({ empresa, userId, value, onApply }: GeoFiltersProps) {
  const [defaults] = useState(() => defaultGeoFilters());
  const today = defaults.end;
  const [draft, setDraft] = useState(value);
  const [period, setPeriod] = useState(() => initialPeriod(value, today));
  const [expanded, setExpanded] = useState<GeoDimension | null>(null);
  const id = useId();
  const { mode } = period;
  const calendar = mode === 'year' || mode === 'month';
  const thisYear = today.slice(0, 4);
  const thisMonth = Number(today.slice(5, 7));
  const range: GeoRange | null = calendar
    ? calendarRange(mode, period.year, period.month, today)
    : { start: mode === 'history' ? null : draft.start, end: draft.end };
  const valid = !!range && isCivilDay(range.end) && range.end <= today && (
    mode === 'history' || (!!range.start && isCivilDay(range.start) && range.start <= range.end)
  );
  const filters = { ...draft, ...range, level: value.level, metric: value.metric };
  const options = useQuery({
    queryKey: ['geografia', 'options', userId ?? null, empresa, filters],
    queryFn: ({ signal }) => geoManagerApi.options(empresa, filters, userId, signal),
    enabled: valid,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: false,
  });

  const update = (changes: Partial<GeoFilters>) => setDraft((current) => ({ ...current, ...changes }));

  function changeMode(mode: PeriodMode) {
    const end = range?.end || today;
    const day = range?.start || end;
    if (calendar) {
      setPeriod({ ...period, mode });
    } else {
      setPeriod({ mode, year: day.slice(0, 4), month: Number(day.slice(5, 7)) });
    }
    if (mode === 'manual') update({ start: range?.start || `${end.slice(0, 7)}-01`, end });
    if (mode === 'history') update({ start: null, end: today });
  }

  function clear() {
    setDraft(defaults);
    setPeriod(initialPeriod(defaults, today));
    setExpanded(null);
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (valid) onApply(filters);
  }

  return (
    <form onSubmit={apply} className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <label className={fieldClass}>
          <span>Período</span>
          <select className={selectClass} value={mode} onChange={(event) => changeMode(event.target.value as PeriodMode)}>
            <option value="year">Ano</option>
            <option value="month">Mês</option>
            <option value="manual">Manual</option>
            <option value="history">Todo o histórico</option>
          </select>
        </label>
        {calendar && (
          <label className={fieldClass}>
            <span>Ano</span>
            <Input
              type="number" inputMode="numeric" min={1} max={thisYear} value={period.year}
              onChange={(event) => {
                const year = event.target.value;
                setPeriod({ ...period, year, month: year === thisYear ? Math.min(period.month, thisMonth) : period.month });
              }}
              className="h-9"
            />
          </label>
        )}
        {mode === 'month' && (
          <label className={fieldClass}>
            <span>Mês</span>
            <select className={selectClass} value={period.month} onChange={(event) => setPeriod({ ...period, month: Number(event.target.value) })}>
              {months.map((name, index) => (
                <option key={name} value={index + 1} disabled={period.year === thisYear && index + 1 > thisMonth}>{name}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <label className={fieldClass}>
          <span>De</span>
          <Input type="date" className="h-9 min-w-0 px-2" value={range?.start ?? ''} max={today} readOnly={mode !== 'manual'}
            onChange={(event) => update({ start: event.target.value || null })} />
        </label>
        <label className={fieldClass}>
          <span>Até</span>
          <Input type="date" className="h-9 min-w-0 px-2" value={range?.end ?? ''} max={today} readOnly={calendar}
            onChange={(event) => update({ end: event.target.value })} />
        </label>
      </div>
      {!valid && <p role="status" className="text-xs text-destructive">Informe um período válido até a data de hoje.</p>}

      <fieldset className="space-y-2 border-t border-border pt-2">
        <legend className="pr-2 text-xs font-medium text-muted-foreground">Dimensões</legend>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          {geoDimensions.map((dimension) => (
            <Button
              key={dimension} type="button" variant={expanded === dimension ? 'secondary' : 'outline'} size="sm"
              aria-expanded={expanded === dimension} aria-controls={expanded === dimension ? `${id}-options` : undefined}
              className="h-8 min-w-0 justify-between gap-1 px-2 text-xs"
              onClick={() => setExpanded(expanded === dimension ? null : dimension)}
            >
              <span className="truncate">{dimensionLabels[dimension]}{draft[dimension].length > 0 && ` (${draft[dimension].length})`}</span>
              <ChevronDown aria-hidden="true" className={`h-3 w-3 ${expanded === dimension ? 'rotate-180' : ''}`} />
            </Button>
          ))}
        </div>
        {valid && options.isFetching && <p role="status" className="text-xs text-muted-foreground">{options.isPlaceholderData ? 'Atualizando opções…' : 'Carregando opções…'}</p>}
        {valid && options.isError && (
          <div className="flex flex-wrap items-center gap-x-2 text-xs">
            <p role="alert">{options.error?.message || 'Não foi possível carregar as opções.'}</p>
            <Button type="button" variant="link" size="sm" className="h-7 px-0 text-xs" onClick={() => void options.refetch()}>Tentar novamente</Button>
          </div>
        )}
        {expanded && (
          <DimensionOptions
            key={expanded} id={`${id}-options`} label={dimensionLabels[expanded]} options={valid ? options.data?.[expanded] ?? [] : []}
            selected={draft[expanded]} loading={valid && options.isFetching}
            onChange={(selection) => update({ [expanded]: selection })}
          />
        )}
      </fieldset>

      <div className="grid gap-2 sm:grid-cols-2">
        {(['seller', 'owner'] as const).map((group) => {
          const person = group === 'seller' ? 'vendedor' : 'responsável';
          const type = `${group}Type` as const;
          const status = `${group}Status` as const;
          return (
            <fieldset key={group} className="grid grid-cols-2 gap-2 border-t border-border pt-2">
              <legend className="pr-2 text-xs font-medium text-muted-foreground">{group === 'seller' ? 'Vendedores' : 'Responsáveis'}</legend>
              <label className={fieldClass}>
                <span>Tipo<span className="sr-only"> de {person}</span></span>
                <select className={selectClass} value={draft[type]} onChange={(event) => update({ [type]: event.target.value })}>
                  <option value="all">Todos</option>
                  <option value="internal">Internos</option>
                  <option value="external">Externos</option>
                </select>
              </label>
              <label className={fieldClass}>
                <span>Situação<span className="sr-only"> de {person}</span></span>
                <select className={selectClass} value={draft[status]} onChange={(event) => update({ [status]: event.target.value })}>
                  <option value="all">Todos</option>
                  <option value="active">Ativos</option>
                  <option value="inactive">Inativos</option>
                </select>
              </label>
            </fieldset>
          );
        })}
      </div>

      <div className="flex justify-end gap-2 border-t border-border pt-3">
        <Button type="button" variant="outline" size="sm" onClick={clear}>Limpar</Button>
        <Button type="submit" size="sm" disabled={!valid}>Aplicar filtros</Button>
      </div>
    </form>
  );
}

export function GeoFiltersPopover(props: GeoFiltersProps) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <WorkspaceIconButton label="Filtros de geografia" title="Filtros">
          <Filter aria-hidden="true" />
        </WorkspaceIconButton>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Filtros de geografia" className="commercial-overlay max-h-[min(var(--radix-popover-content-available-height),80dvh)] w-[min(34rem,calc(100vw_-_1rem))] overflow-auto overscroll-contain p-3">
        {open && <GeoFiltersForm {...props} key={JSON.stringify([props.userId, props.empresa])} onApply={(filters) => {
          props.onApply(filters);
          setOpen(false);
        }} />}
      </PopoverContent>
    </Popover>
  );
}
