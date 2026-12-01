import { Content as SheetSurface } from '@radix-ui/react-dialog';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Filter, Search, UsersRound, X } from 'lucide-react';
import { Component, lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { fetchSellerGeo, normalizedGeoText } from '@/components/comercial/geografia/geografiaApi';
import { LoadingIndicator } from '@/components/common/LoadingState';
import { WorkspaceIconButton, WorkspaceToolbar } from '@/components/enterprise/WorkspaceToolbar';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Sheet, SheetClose, SheetDescription, SheetOverlay, SheetPortal, SheetTitle } from '@/components/ui/sheet';
import { useAuth } from '@/contexts/AuthContext';
import { formatInteger } from '@/utils/formatters';
import '@/components/comercial/geografia/geoTypography.css';
import './GeografiaVendedorPage.css';

const GeoMap = lazy(() => import('@/components/comercial/geografia/GeoMap').then(({ GeoMap }) => ({ default: GeoMap })));
const PAGE_SIZE = 20;
const byClientName = new Intl.Collator('pt-BR', { sensitivity: 'base' });

const ufsByIbgePrefix: Readonly<Record<string, string>> = {
  11: 'RO', 12: 'AC', 13: 'AM', 14: 'RR', 15: 'PA', 16: 'AP', 17: 'TO',
  21: 'MA', 22: 'PI', 23: 'CE', 24: 'RN', 25: 'PB', 26: 'PE', 27: 'AL', 28: 'SE', 29: 'BA',
  31: 'MG', 32: 'ES', 33: 'RJ', 35: 'SP', 41: 'PR', 42: 'SC', 43: 'RS',
  50: 'MS', 51: 'MT', 52: 'GO', 53: 'DF',
};
const ufs = Object.values(ufsByIbgePrefix).sort();

type SellerGeoInput = Parameters<typeof fetchSellerGeo>[0];
type SellerGeoResponse = Awaited<ReturnType<typeof fetchSellerGeo>>;
type City = Pick<SellerGeoResponse['cities'][number], 'key' | 'label'>;
type SellerGeoData = Omit<SellerGeoResponse, 'cityMap'> & { cityMap?: SellerGeoResponse['cities'] };
type Highlight = { source: 'map' | 'list'; key: string };

function sellerGeoQuery(userId: string, input: SellerGeoInput) {
  return queryOptions({
    queryKey: ['geografia-vendedor', userId, input] as const,
    queryFn: ({ signal }): Promise<SellerGeoData> => fetchSellerGeo(input, userId, signal),
    staleTime: 60_000,
    placeholderData: (previous, previousQuery) => {
      if (previousQuery?.queryKey[1] !== userId) return undefined;
      const previousInput = previousQuery.queryKey[2];
      return previousInput.uf === input.uf && previousInput.cidade === input.cidade && previousInput.search === input.search
        ? previous
        : undefined;
    },
  });
}

function getCityUf(key: string) {
  return ufsByIbgePrefix[key.slice(0, 2)];
}

function formatClientCount(value: number) {
  return `${formatInteger(value)} ${value === 1 ? 'cliente' : 'clientes'}`;
}

function Feedback({ message, loading, onRetry }: { message: string; loading?: boolean; onRetry?: () => void }) {
  return (
    <div className="seller-geo-feedback">
      <p role={onRetry ? 'alert' : 'status'}>
        {loading && <LoadingIndicator size="sm" className="seller-geo-spinner" />}
        {message}
      </p>
      {onRetry && <Button type="button" variant="outline" size="sm" onClick={onRetry}>Tentar novamente</Button>}
    </div>
  );
}

function UnavailableMap() {
  return <Feedback message="Mapa indisponível. Use o filtro UF e a lista de cidades para consultar sua carteira." />;
}

class MapBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <UnavailableMap /> : this.props.children;
  }
}

function Pagination({ label, page, total, pending, onChange }: {
  label: string;
  page: number;
  total: number;
  pending: boolean;
  onChange: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (pages === 1 && page === 1) return null;
  const canGoBack = !pending && page > 1;
  const canGoForward = !pending && page < pages;

  return (
    <nav className="seller-geo-pagination" aria-label={label}>
      <Button
        type="button" variant="outline" size="sm" aria-disabled={!canGoBack}
        onClick={() => { if (canGoBack) onChange(Math.min(page - 1, pages)); }}
      >
        <ChevronLeft aria-hidden="true" /> Anterior
      </Button>
      <span aria-live="polite">Página {page} de {pages}</span>
      <Button
        type="button" variant="outline" size="sm" aria-disabled={!canGoForward}
        onClick={() => { if (canGoForward) onChange(page + 1); }}
      >
        Próxima <ChevronRight aria-hidden="true" />
      </Button>
    </nav>
  );
}

function CitySheet({ city, userId, uf, onClose, restoreFocus }: {
  city: City;
  userId: string;
  uf?: string;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const [page, setPage] = useState(1);
  const title = useRef<HTMLHeadingElement>(null);
  const clients = useQuery(sellerGeoQuery(userId, { uf, cidade: city.key, page }));
  const pending = clients.isPending || clients.isPlaceholderData;
  const items = [...(clients.data?.items ?? [])].sort((a, b) => byClientName.compare(a.nome, b.nome));
  const total = clients.data?.cityTotal;

  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetPortal>
        <SheetOverlay className="seller-geo-sheet-overlay" />
        <SheetSurface
          className="seller-geo-sheet"
          onOpenAutoFocus={(event) => { event.preventDefault(); title.current?.focus(); }}
          onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}
        >
          <header className="seller-geo-sheet-header">
            <div>
              <SheetTitle ref={title} tabIndex={-1}>{city.label}</SheetTitle>
              <SheetDescription className={total === undefined ? 'sr-only' : 'seller-geo-sheet-count'}>
                {total === undefined ? 'Clientes da sua carteira nesta cidade' : formatClientCount(total)}
              </SheetDescription>
            </div>
            <SheetClose asChild>
              <Button type="button" variant="ghost" size="icon" aria-label="Fechar detalhes da cidade">
                <X aria-hidden="true" />
              </Button>
            </SheetClose>
          </header>

          {pending ? (
            <Feedback message="Carregando clientes…" loading />
          ) : clients.isError && !clients.data ? (
            <Feedback message="Não foi possível carregar os clientes." onRetry={() => clients.refetch()} />
          ) : items.length ? (
            <div key={page} className="seller-geo-client-list" role="region" aria-label="Lista de clientes" tabIndex={0}>
              <table>
                <thead><tr><th scope="col">Cliente</th></tr></thead>
                <tbody>{items.map((item) => <tr key={item.id}><td>{item.nome}</td></tr>)}</tbody>
              </table>
            </div>
          ) : (
            <Feedback message="Nenhum cliente encontrado nesta cidade." />
          )}

          {total !== undefined && (
            <Pagination label="Paginação de clientes" page={page} total={total} pending={pending} onChange={setPage} />
          )}
        </SheetSurface>
      </SheetPortal>
    </Sheet>
  );
}

function SellerGeography({ userId }: { userId: string }) {
  const id = useId();
  const [uf, setUf] = useState('');
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  const [city, setCity] = useState<City | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const cityTrigger = useRef<HTMLElement | SVGElement | null>(null);
  const searchTerm = normalizedGeoText(search);
  const searchPending = searchTerm !== appliedSearch;
  const ufParam = uf || undefined;
  const level = uf ? 'cidade' : 'uf';

  useEffect(() => {
    if (searchTerm === appliedSearch) return;
    const timer = window.setTimeout(() => setAppliedSearch(searchTerm), 250);
    return () => window.clearTimeout(timer);
  }, [searchTerm, appliedSearch]);

  const portfolio = useQuery(sellerGeoQuery(userId, { page: 1 }));
  const area = useQuery(sellerGeoQuery(userId, { uf: ufParam, page: 1 }));
  const cities = useQuery({
    ...sellerGeoQuery(userId, { uf: ufParam, page, search: appliedSearch || undefined }),
    enabled: !searchPending,
  });
  const citiesPending = searchPending || cities.isPending || cities.isPlaceholderData;
  const mapItems = uf ? area.data?.cityMap ?? area.data?.cities : portfolio.data?.states;
  const mapPending = uf ? area.isPending : portfolio.isPending;
  const cityUf = city ? ufParam ?? getCityUf(city.key) : undefined;
  const selectedMapKey = uf ? city?.key : cityUf;
  const highlightedMapKey = highlight?.source === 'list' && !uf ? getCityUf(highlight.key) : highlight?.key;

  function filterByUf(nextUf: string) {
    if (nextUf === uf) return;
    setUf(nextUf);
    setPage(1);
    setHighlight(null);
    setCity(null);
  }

  function openCity(item: City, trigger: Element | null = document.activeElement) {
    cityTrigger.current = trigger instanceof HTMLElement || trigger instanceof SVGElement ? trigger : null;
    setCity(item);
  }

  function selectMapItem(item: City) {
    if (uf) openCity(item);
    else filterByUf(item.key);
  }

  function clearCityHighlight(key: string) {
    setHighlight((current) => current?.source === 'list' && current.key === key ? null : current);
  }

  function highlightMapItem(key: string | null) {
    if (key) setHighlight({ source: 'map', key });
    else setHighlight((current) => current?.source === 'map' ? null : current);
  }

  return (
    <div className="seller-geo-workspace">
      <header>
        <WorkspaceToolbar className="seller-geo-header" actions={
          <Popover>
            <PopoverTrigger asChild>
              <WorkspaceIconButton label="Filtros" active={!!uf} title={uf ? `Filtros · UF ${uf}` : 'Filtros'}>
                <Filter aria-hidden="true" />
              </WorkspaceIconButton>
            </PopoverTrigger>
            <PopoverContent align="end" aria-label="Filtros de geografia" className="w-48 p-3">
              <label className="grid gap-1.5 text-sm font-medium">
                <span>UF</span>
                <select className="h-9 rounded-sm border border-input bg-background px-2 text-base sm:text-sm" value={uf}
                  onChange={(event) => filterByUf(event.target.value)}>
                  <option value="">Todas</option>
                  {ufs.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
              </label>
            </PopoverContent>
          </Popover>
        }>
          <div className="flex min-w-0 flex-wrap items-center gap-2 sm:justify-between">
            <h1>Inteligência geográfica</h1>
            <div className="seller-geo-total">
              <UsersRound aria-hidden="true" />
              <div>
                <p>Total da carteira</p>
                {portfolio.data ? (
                  <strong aria-live="polite">
                    <span>{formatInteger(portfolio.data.total)}</span>{' '}
                    <small>{portfolio.data.total === 1 ? 'cliente' : 'clientes'}</small>
                  </strong>
                ) : portfolio.isPending ? (
                  <Feedback message="Carregando total…" loading />
                ) : (
                  <Feedback message="Total indisponível." onRetry={() => portfolio.refetch()} />
                )}
              </div>
            </div>
          </div>
        </WorkspaceToolbar>
      </header>

      <div className="seller-geo-board">
        <div className="seller-geo-panel seller-geo-map-panel">
          {mapPending ? (
            <Feedback message="Carregando mapa…" loading />
          ) : mapItems ? (
            <MapBoundary key={uf}>
              <Suspense fallback={<Feedback message="Carregando mapa…" loading />}>
                <GeoMap
                  level={level}
                  state={ufParam}
                  items={mapItems}
                  selected={selectedMapKey ? [selectedMapKey] : undefined}
                  highlighted={highlightedMapKey}
                  onHighlight={highlightMapItem}
                  onSelect={selectMapItem}
                  onDetails={selectMapItem}
                  metricLabel="Clientes"
                  formatValue={formatInteger}
                  seller
                  coverageComplete={!uf || area.data?.cityMap != null}
                />
              </Suspense>
            </MapBoundary>
          ) : <UnavailableMap />}
        </div>

        <section className="seller-geo-panel seller-geo-cities-panel" aria-labelledby={`${id}-cities`}>
          <header className="seller-geo-cities-header">
            <h2 id={`${id}-cities`}>Cidades</h2>
            <label className="seller-geo-search">
              <Search aria-hidden="true" />
              <span className="sr-only">Buscar cidade</span>
              <input
                ref={searchInput}
                type="search"
                placeholder="Buscar cidade"
                maxLength={160}
                value={search}
                onChange={(event) => {
                  const value = event.target.value;
                  setSearch(value);
                  if (normalizedGeoText(value) !== searchTerm) {
                    setPage(1);
                    setHighlight(null);
                  }
                }}
              />
            </label>
          </header>

          {citiesPending ? (
            <Feedback message="Carregando cidades…" loading />
          ) : cities.isError && !cities.data ? (
            <Feedback message="Não foi possível carregar as cidades." onRetry={() => cities.refetch()} />
          ) : cities.data?.cities.length ? (
            <>
              <div className="seller-geo-city-columns" aria-hidden="true"><span>Cidade</span><span>Clientes</span></div>
              <ul className="seller-geo-city-list" role="list" key={`${uf}:${page}:${appliedSearch}`}>
                {cities.data.cities.map((item) => {
                  const highlighted = highlight?.source === 'map' && !uf
                    ? highlight.key === getCityUf(item.key)
                    : highlight?.key === item.key;
                  return (
                    <li key={item.key}>
                      <button
                        className="seller-geo-city"
                        type="button"
                        data-active={highlighted || city?.key === item.key}
                        aria-haspopup="dialog"
                        onPointerEnter={() => setHighlight({ source: 'list', key: item.key })}
                        onPointerLeave={() => clearCityHighlight(item.key)}
                        onFocus={() => setHighlight({ source: 'list', key: item.key })}
                        onBlur={() => clearCityHighlight(item.key)}
                        onClick={(event) => openCity(item, event.currentTarget)}
                      >
                        <span>{item.label}</span>
                        <span className="seller-geo-city-count">{formatInteger(item.value)}<span className="sr-only"> {item.value === 1 ? 'cliente' : 'clientes'}</span></span>
                        <ChevronRight aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <Feedback message="Nenhuma cidade encontrada." />
          )}

          {!searchPending && cities.data && (
            <Pagination
              label="Paginação de cidades"
              page={page}
              total={cities.data.cityTotal}
              pending={citiesPending}
              onChange={(nextPage) => { setPage(nextPage); setHighlight(null); }}
            />
          )}
        </section>
      </div>

      {city && (
        <CitySheet
          key={city.key}
          city={city}
          userId={userId}
          uf={cityUf}
          onClose={() => setCity(null)}
          restoreFocus={() => {
            const trigger = cityTrigger.current;
            if (trigger?.isConnected && trigger !== document.body) trigger.focus({ preventScroll: true });
            else searchInput.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}

export default function GeografiaVendedorPage() {
  const { user, isLoading } = useAuth();

  return (
    <div className="seller-geo-page">
      {isLoading ? (
        <Feedback message="Carregando carteira…" loading />
      ) : user?.id ? (
        <SellerGeography key={user.id} userId={user.id} />
      ) : (
        <Feedback message="Entre na sua conta para consultar a carteira." />
      )}
    </div>
  );
}
