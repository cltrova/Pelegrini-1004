import { tokenPortal } from '@/pages/visitas/portalSession';

export type GeoLevel = 'regiao' | 'uf' | 'cidade' | 'pais';
export type GeoMetric = 'venda' | 'compradores' | 'carteira' | 'inativos';
export type GeoKind = 'clientes' | 'vendas' | 'oportunidades';
export type Opportunity = 'semCompra' | 'inativos90' | 'inativos180';
export type GeoCoverage = 'complete' | 'partial' | 'unavailable';
export type GeoSellerType = 'all' | 'internal' | 'external';
export type GeoSellerStatus = 'all' | 'active' | 'inactive';
export type GeoCompany = '1004' | '10041';
export type GeoDimension = 'countries' | 'regions' | 'states' | 'cities' | 'clients' | 'salespeople' | 'owners';

export interface GeoFilters extends Record<GeoDimension, string[]> {
  start: string | null;
  end: string;
  level: GeoLevel;
  metric: GeoMetric;
  sellerType: GeoSellerType;
  ownerType: GeoSellerType;
  sellerStatus: GeoSellerStatus;
  ownerStatus: GeoSellerStatus;
}

export interface GeoOption {
  key: string;
  label: string;
}

export interface GeoItem extends GeoOption {
  value: number | null;
  uf?: string;
  ibge?: string;
  complete?: boolean;
}

export type GeoOptions = Record<GeoDimension, GeoOption[]>;

export interface GeoKpis {
  venda: number | null;
  compradores: number | null;
  ticket: number | null;
  cidades: number | null;
  localidades: number | null;
  carteira?: number | null;
}

export interface GeoSummary {
  kpis: GeoKpis;
  coverage: GeoCoverage;
  locations: GeoItem[];
  mapCoverage: { all: boolean; keys: string[] };
  neverBilled: Array<GeoItem & { uf: string; ibge: string }>;
  neverBilledVerified?: boolean;
  opportunities: {
    semCompra: number | null;
    inativos90: number | null;
    inativos180: number | null;
    declines: Array<GeoItem & { delta: number; percent: number | null }>;
  };
  unknownReturns: number;
}

export interface GeoSeries {
  kind: 'bar' | 'line';
  points: Array<{ key: string; label: string; current: number | null; previous: number | null; partial: boolean }>;
  change: number | null;
}

export interface GeoRecord {
  id: string;
  nome: string;
  pais?: string | null;
  uf?: string | null;
  cidade?: string | null;
  venda?: number | null;
  data?: string | null;
  documento?: string | null;
  tipo?: string | null;
  ultimaCompra?: string | null;
  diasSemCompra?: number | null;
  situacao?: string | null;
  clienteRef?: string | null;
}

export interface GeoPage {
  items: GeoRecord[];
  total: number;
}

export interface GeoRecordQuery {
  kind: GeoKind;
  page?: number;
  search?: string;
  sort?: string;
  descending?: boolean;
  locality?: string;
  opportunity?: Opportunity;
}

export interface SellerGeoPage {
  total: number;
  states: Array<GeoOption & { value: number }>;
  cities: Array<GeoOption & { value: number }>;
  cityMap: Array<GeoOption & { value: number }>;
  cityTotal: number;
  items: Array<{ id: string; nome: string }>;
}

const BRASILIA = 'America/Sao_Paulo';
const civilDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: BRASILIA,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function todayGeo(now = new Date()) {
  const parts = Object.fromEntries(civilDate.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export const geoDimensions = ['countries', 'regions', 'states', 'cities', 'clients', 'salespeople', 'owners'] as const;
export const geoLevelDimension: Record<GeoLevel, GeoDimension> = {
  regiao: 'regions', uf: 'states', cidade: 'cities', pais: 'countries',
};
export const geoLevelLabels: Record<GeoLevel, string> = {
  regiao: 'Região', uf: 'UF', cidade: 'Cidades', pais: 'Países',
};
export const geoMetricLabels: Record<GeoMetric, string> = {
  venda: 'Venda líquida', compradores: 'Compradores', carteira: 'Carteira atual', inativos: 'Inativos · >90 dias',
};

export function defaultGeoFilters(now = new Date()): GeoFilters {
  const end = todayGeo(now);
  return {
    start: `${end.slice(0, 7)}-01`, end, level: 'regiao', metric: 'venda',
    countries: [], regions: [], states: [], cities: [], clients: [], salespeople: [], owners: [],
    sellerType: 'all', sellerStatus: 'all', ownerType: 'all', ownerStatus: 'all',
  };
}

export function formatGeoDay(day: string) {
  return day.split('-').reverse().join('/');
}

export function geoPeriod(filters: Pick<GeoFilters, 'start' | 'end'>) {
  if (!filters.start) return `Todo o histórico até ${formatGeoDay(filters.end)}`;
  if (filters.start === filters.end) return formatGeoDay(filters.end);
  return `${formatGeoDay(filters.start)} a ${formatGeoDay(filters.end)}`;
}

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const count = new Intl.NumberFormat('pt-BR');
const countryNames = typeof Intl.DisplayNames === 'function' && Intl.DisplayNames.supportedLocalesOf('pt-BR').length > 0
  ? new Intl.DisplayNames('pt-BR', { type: 'region', fallback: 'none' })
  : undefined;

export function geoCountryLabel(value: string) {
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) && code !== 'ZZ' ? countryNames?.of(code) ?? value : value;
}

export function geoValue(value: number | null | undefined, monetary = false) {
  if (value == null) return '—';
  return (monetary ? money : count).format(value);
}

export function normalizedGeoText(value: string) {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR').trim();
}

const route = '/api/geografia';
const unavailableMessage = 'A consulta fiscal detalhada da Geografia está indisponível.';

export class GeoSourceUnavailableError extends Error {}

async function requestGeo<Result>(path: string, userId: string | undefined, signal?: AbortSignal, body?: unknown) {
  const token = await tokenPortal(userId);
  const response = await fetch(`${route}/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    cache: 'no-store',
    signal,
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const contentType = response.headers.get('content-type');
  if (!response.ok || !contentType?.includes('application/json')) {
    const error = contentType?.includes('application/json') ? await response.json().catch(() => null) : null;
    const detail = typeof error?.detail === 'string' ? error.detail : undefined;
    if (response.status === 403) throw new Error(detail ?? 'Seu perfil não tem acesso a esta consulta de Geografia.');
    if (response.status === 401) throw new Error(detail ?? 'Sua sessão expirou. Entre novamente pelo portal.');
    if (response.ok || [404, 405, 500, 502, 503, 504, 530].includes(response.status)) {
      throw new GeoSourceUnavailableError(detail ?? unavailableMessage);
    }
    throw new Error(detail ?? 'Não foi possível consultar a Geografia.');
  }
  return response.json() as Promise<Result>;
}

export const geoManagerApi = {
  summary: (empresa: GeoCompany, filters: GeoFilters, userId?: string, signal?: AbortSignal, locality?: string) =>
    requestGeo<GeoSummary>('gerencial/resumo', userId, signal, { empresa, filters, locality }),
  series: (empresa: GeoCompany, filters: GeoFilters, userId?: string, signal?: AbortSignal) =>
    requestGeo<GeoSeries>('gerencial/serie', userId, signal, { empresa, filters }),
  options: (empresa: GeoCompany, filters: GeoFilters, userId?: string, signal?: AbortSignal) =>
    requestGeo<GeoOptions>('gerencial/opcoes', userId, signal, { empresa, filters }),
  records: (empresa: GeoCompany, filters: GeoFilters, query: GeoRecordQuery, userId?: string, signal?: AbortSignal) =>
    requestGeo<GeoPage>('gerencial/registros', userId, signal, { empresa, filters, ...query }),
  export: (empresa: GeoCompany, filters: GeoFilters, query: GeoRecordQuery, userId?: string, signal?: AbortSignal) =>
    requestGeo<GeoPage>('gerencial/exportacao', userId, signal, { empresa, filters, ...query }),
};

export function fetchSellerGeo(input: { uf?: string; cidade?: string; page?: number; search?: string }, userId?: string, signal?: AbortSignal) {
  const params = new URLSearchParams();
  if (input.uf) params.set('uf', input.uf);
  if (input.cidade) params.set('cidade', input.cidade);
  if (input.page) params.set('page', String(input.page));
  if (input.search) params.set('search', input.search);
  return requestGeo<SellerGeoPage>(`vendedor?${params}`, userId, signal);
}
