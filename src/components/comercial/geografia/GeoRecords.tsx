import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowDownUp, ArrowUp, ChevronDown, Download, Search } from 'lucide-react';
import { saveAs } from 'file-saver';
import { LoadingIndicator } from '@/components/common/LoadingState';
import { PelegriniDataPanel } from '@/components/pelegrini/PelegriniDataPanel';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  formatGeoDay, geoCountryLabel, geoDimensions, geoLevelLabels, geoManagerApi, geoMetricLabels, geoPeriod, geoValue,
  type GeoCompany, type GeoDimension, type GeoFilters, type GeoKind, type GeoRecord, type GeoRecordQuery, type Opportunity,
} from './geografiaApi';

interface GeoRecordsProps {
  empresa: GeoCompany;
  userId?: string;
  filters: GeoFilters;
  kind: GeoKind;
  onKindChange: (kind: GeoKind) => void;
  locality?: string;
  opportunity?: Opportunity;
  onOpenClient?: (row: GeoRecord) => void;
}

type RecordColumn = Exclude<keyof GeoRecord, 'id' | 'clienteRef'>;
type RecordSort = { column: RecordColumn; descending: boolean };
type ExportFormat = 'csv' | 'xlsx';
type ExportCell = string | number | null;

const kinds: GeoKind[] = ['clientes', 'vendas', 'oportunidades'];
const kindLabels: Record<GeoKind, string> = { clientes: 'Clientes', vendas: 'Vendas', oportunidades: 'Oportunidades' };
const columnLabels: Record<RecordColumn, string> = {
  nome: 'Cliente', pais: 'País', uf: 'UF', cidade: 'Cidade', venda: 'Venda líquida', data: 'Data',
  documento: 'Documento', tipo: 'Tipo', ultimaCompra: 'Última compra', diasSemCompra: 'Dias sem compra', situacao: 'Situação',
};
const columnsByKind: Record<GeoKind, RecordColumn[]> = {
  clientes: ['nome', 'cidade', 'uf', 'venda', 'ultimaCompra', 'situacao'],
  vendas: ['nome', 'data', 'documento', 'tipo', 'cidade', 'uf', 'venda'],
  oportunidades: ['nome', 'cidade', 'uf', 'ultimaCompra', 'diasSemCompra', 'situacao'],
};
const dimensionLabels: Record<GeoDimension, string> = {
  countries: 'Países', regions: 'Regiões', states: 'UFs', cities: 'Cidades',
  clients: 'Clientes', salespeople: 'Vendedores', owners: 'Responsáveis',
};
const opportunityLabels: Record<Opportunity, string> = {
  semCompra: 'Sem compra', inativos90: 'Inativos há mais de 90 dias', inativos180: 'Inativos há mais de 180 dias',
};
const typeLabels = { all: 'Todos', internal: 'Interno', external: 'Externo' };
const statusLabels = { all: 'Todas', active: 'Ativo', inactive: 'Inativo' };
const csvNumber = new Intl.NumberFormat('pt-BR', { useGrouping: false, maximumFractionDigits: 20 });
function numericColumn(column: RecordColumn) {
  return column === 'venda' || column === 'diasSemCompra';
}

function recordValue(row: GeoRecord, column: RecordColumn): ExportCell {
  const value = row[column];
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  if (column === 'pais' && typeof value === 'string') return geoCountryLabel(value.trim()) || null;
  return value ?? null;
}

function displayValue(row: GeoRecord, column: RecordColumn) {
  const value = recordValue(row, column);
  if (typeof value === 'number') return geoValue(value, column === 'venda');
  if (!value) return '—';
  if ((column === 'data' || column === 'ultimaCompra') && /^\d{4}-\d{2}-\d{2}(?:$|T| )/.test(value)) {
    return formatGeoDay(value.slice(0, 10));
  }
  return value;
}

function exportCriteria(empresa: GeoCompany, filters: GeoFilters, query: GeoRecordQuery, sort?: RecordSort): ExportCell[][] {
  const criteria: ExportCell[][] = [
    ['Critério', 'Valor'],
    ['Empresa', empresa],
    ['Registros', kindLabels[query.kind]],
    ['Período', geoPeriod(filters)],
    ['De', filters.start],
    ['Até', filters.end],
    ['Nível', geoLevelLabels[filters.level]],
    ['Métrica', geoMetricLabels[filters.metric]],
    ['Localidade', query.locality ?? ''],
    ['Oportunidade', query.opportunity ? opportunityLabels[query.opportunity] : ''],
    ['Busca', query.search ?? ''],
    ['Ordenação', sort ? `${columnLabels[sort.column]} (${sort.descending ? 'decrescente' : 'crescente'})` : 'Padrão'],
    ['Tipo de vendedor', typeLabels[filters.sellerType]],
    ['Situação de vendedor', statusLabels[filters.sellerStatus]],
    ['Tipo de responsável', typeLabels[filters.ownerType]],
    ['Situação de responsável', statusLabels[filters.ownerStatus]],
  ];
  for (const dimension of geoDimensions) {
    const selections = filters[dimension].length ? filters[dimension] : ['Todas as opções'];
    for (const selection of selections) criteria.push([dimensionLabels[dimension], selection]);
  }
  return criteria;
}

function safeCell(value: ExportCell): ExportCell {
  if (typeof value !== 'string') return value;
  // Excel pode ignorar espaços ou controles antes de um operador de fórmula.
  const formula = /^[\s\p{Cf}\p{Cc}]*[=+@＝＋－＠-]|^\s*[\p{Cf}\p{Cc}]/u;
  return formula.test(value) ? `'${value}` : value;
}

function csvLine(row: ExportCell[]) {
  return row.map((value) => {
    const text = typeof value === 'number' ? csvNumber.format(value) : value ?? '';
    return `"${text.replace(/"/g, '""')}"`;
  }).join(';');
}

async function exportFile(format: ExportFormat, criteria: ExportCell[][], rows: ExportCell[][], moneyColumn: number) {
  const safeCriteria = criteria.map((row) => row.map(safeCell));
  const safeRows = rows.map((row) => row.map(safeCell));
  if (format === 'csv') {
    const csv = [...safeCriteria.map(csvLine), '', ...safeRows.map(csvLine)].join('\r\n');
    return new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' });
  }

  const { utils, write } = await import('xlsx');
  const workbook = utils.book_new();
  const sheet = utils.aoa_to_sheet(safeRows);
  if (moneyColumn >= 0) {
    for (let row = 1; row < rows.length; row++) {
      const cell = sheet[utils.encode_cell({ r: row, c: moneyColumn })];
      if (cell?.t === 'n') cell.z = '"R$" #,##0.00';
    }
  }
  utils.book_append_sheet(workbook, sheet, 'Registros');
  utils.book_append_sheet(workbook, utils.aoa_to_sheet(safeCriteria), 'Critérios');
  const content: ArrayBuffer = write(workbook, { bookType: 'xlsx', type: 'array' });
  return new Blob([content], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

function RecordsTable({ rows, columns, kind, sort, onSort, onOpenClient, emptyContent }: {
  rows: GeoRecord[];
  columns: RecordColumn[];
  kind: GeoKind;
  sort?: RecordSort;
  onSort: (column: RecordColumn) => void;
  onOpenClient?: (row: GeoRecord) => void;
  emptyContent: ReactNode;
}) {
  return (
    <div tabIndex={0} role="region" aria-label={`Tabela de ${kindLabels[kind].toLocaleLowerCase('pt-BR')}`}
      className="geo-records-table max-h-[min(26rem,60dvh)] overflow-auto overscroll-contain rounded-md border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <table className="pelegrini-table w-full border-separate border-spacing-0 text-xs">
        <caption className="sr-only">{kindLabels[kind]} do recorte geográfico</caption>
        <thead>
          <tr>
            {columns.map((column) => {
              const direction = sort?.column === column ? (sort.descending ? 'descending' : 'ascending') : undefined;
              const Icon = direction === 'ascending' ? ArrowUp : direction === 'descending' ? ArrowDown : ArrowDownUp;
              return (
                <th key={column} scope="col" aria-sort={direction}
                  className={cn('sticky top-0 z-10 border-b border-border bg-card px-2 py-1', numericColumn(column) ? 'text-right' : 'text-left')}>
                  <button type="button" className="inline-flex min-h-7 items-center gap-1 whitespace-nowrap rounded-sm font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onSort(column)}>
                    {columnLabels[column]} <Icon aria-hidden="true" className="h-3 w-3" />
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={columns.length}>{emptyContent}</td></tr>}
          {rows.map((row) => (
            <tr key={row.id} className="hover:bg-muted/40">
              {columns.map((column) => {
                const label = displayValue(row, column);
                return (
                  <td key={column} className={cn('border-b border-border/60 px-2 py-1.5', numericColumn(column) && 'whitespace-nowrap text-right tabular-nums')}>
                    {column === 'nome' && row.clienteRef && onOpenClient ? (
                      <button type="button" aria-label={`Abrir cliente ${label}`} onClick={() => onOpenClient(row)}
                        className="rounded-sm text-left font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        {label}
                      </button>
                    ) : label}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GeoRecordsList({ empresa, userId, filters, kind, onKindChange, locality, opportunity, onOpenClient }: GeoRecordsProps) {
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [sortByKind, setSortByKind] = useState<Partial<Record<GeoKind, RecordSort>>>({});
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportRequest = useRef<AbortController | null>(null);
  const searchId = useId();
  const pendingSearch = search.trim();
  const waitingForSearch = pendingSearch !== appliedSearch;

  useEffect(() => {
    if (pendingSearch === appliedSearch) return;
    const timeout = window.setTimeout(() => setAppliedSearch(pendingSearch), 250);
    return () => window.clearTimeout(timeout);
  }, [pendingSearch, appliedSearch]);
  useEffect(() => () => exportRequest.current?.abort(), []);

  const listedColumns = columnsByKind[kind];
  const columns = filters.level === 'pais' ? [listedColumns[0], 'pais' as const, ...listedColumns.slice(1)] : listedColumns;
  const chosenSort = sortByKind[kind];
  const sort = chosenSort && columns.includes(chosenSort.column) ? chosenSort : undefined;
  const query: GeoRecordQuery = { kind, locality, opportunity, search: appliedSearch || undefined, sort: sort?.column, descending: sort?.descending };
  const records = useInfiniteQuery({
    queryKey: ['geografia', 'records', userId ?? null, empresa, filters, query],
    queryFn: ({ pageParam, signal }) => geoManagerApi.records(empresa, filters, { ...query, page: pageParam }, userId, signal),
    enabled: !waitingForSearch,
    initialPageParam: 1,
    getNextPageParam: (lastPage, pages, pageNumber) => {
      const loaded = pages.reduce((count, page) => count + page.items.length, 0);
      return lastPage.items.length > 0 && loaded < lastPage.total ? pageNumber + 1 : undefined;
    },
    staleTime: 30_000,
    retry: false,
  });
  const pages = records.data?.pages ?? [];
  const rows = pages.flatMap((page) => page.items);
  const total = pages[pages.length - 1]?.total ?? 0;
  const loading = waitingForSearch || records.isPending;
  const loaded = !loading && !!records.data;
  const emptyContent = loading ? (
    <p role="status" className="flex min-h-20 items-center justify-center gap-2 text-sm text-muted-foreground">
      <LoadingIndicator size="sm" /> {waitingForSearch ? 'Buscando registros…' : 'Carregando registros…'}
    </p>
  ) : (
    <p className="grid min-h-20 place-items-center text-center text-sm text-muted-foreground">
      {total > 0 ? 'Nenhum registro disponível neste recorte.' : 'Nenhum registro neste recorte.'}
    </p>
  );

  function sortBy(column: RecordColumn) {
    setSortByKind((current) => ({
      ...current,
      [kind]: {
        column,
        descending: current[kind]?.column === column
          ? !current[kind].descending
          : numericColumn(column) || column === 'data' || column === 'ultimaCompra',
      },
    }));
  }

  async function download(format: ExportFormat) {
    if (exportRequest.current || waitingForSearch) return;
    const controller = new AbortController();
    exportRequest.current = controller;
    setExporting(true);
    setExportError(null);
    try {
      const result = await geoManagerApi.export(empresa, filters, query, userId, controller.signal);
      if (controller.signal.aborted) return;
      if (result.items.length < result.total) throw new Error('A fonte retornou apenas parte do recorte. Reduza o recorte para exportar todos os registros.');
      const rows = [columns.map((column) => columnLabels[column]), ...result.items.map((row) => columns.map((column) => recordValue(row, column)))];
      const blob = await exportFile(format, exportCriteria(empresa, filters, query, sort), rows, columns.indexOf('venda'));
      if (!controller.signal.aborted) saveAs(blob, `geografia-${empresa}-${kind}.${format}`);
    } catch (error) {
      if (!controller.signal.aborted) setExportError(error instanceof Error && error.message ? error.message : 'Não foi possível exportar os registros.');
    } finally {
      exportRequest.current = null;
      if (!controller.signal.aborted) setExporting(false);
    }
  }

  return (
    <PelegriniDataPanel className="geo-records-panel">
      <div className="geo-records-content space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Tipo de registro" className="inline-flex max-w-full flex-wrap gap-0.5 rounded-md border border-border p-0.5">
            {kinds.map((option) => (
              <Button key={option} type="button" size="sm" variant={kind === option ? 'secondary' : 'ghost'}
                className="h-8 px-2 text-xs" aria-pressed={kind === option} onClick={() => onKindChange(option)}>
                {kindLabels[option]}
              </Button>
            ))}
          </div>
          <div className="relative min-w-36 flex-1">
            <label htmlFor={searchId} className="sr-only">Buscar registros</label>
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input id={searchId} type="search" placeholder="Buscar registros" value={search} onChange={(event) => setSearch(event.target.value)} className="h-9 pl-8" />
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="outline" className="commercial-filter-control" disabled={exporting || waitingForSearch}>
                <Download aria-hidden="true" /> Exportar <ChevronDown aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="commercial-overlay">
              <DropdownMenuItem onSelect={() => void download('csv')}>CSV</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void download('xlsx')}>XLSX</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {exporting && <p role="status" className="text-xs text-muted-foreground">Preparando exportação…</p>}
        {exportError && <p role="alert" className="text-sm text-destructive">{exportError}</p>}
        {!loading && records.isError && !records.isFetchNextPageError && (
          <div className="flex flex-wrap items-center gap-x-2 text-sm">
            <p role="alert">{records.error?.message || 'Não foi possível carregar os registros.'}</p>
            <Button type="button" size="sm" variant="link" className="px-0" onClick={() => void records.refetch()}>Tentar novamente</Button>
          </div>
        )}
        {loaded && (
          <p role="status" className="text-xs tabular-nums text-muted-foreground">
            {total > 0 ? `${geoValue(rows.length)} de ${geoValue(total)} registros` : '0 registros'}
          </p>
        )}
        {(loading || loaded) && (
          <RecordsTable rows={loading ? [] : rows} columns={columns} kind={kind} sort={sort}
            onSort={sortBy} onOpenClient={onOpenClient} emptyContent={emptyContent} />
        )}
        {loaded && rows.length > 0 && rows.length < total && !records.hasNextPage && (
          <p role="status" className="text-xs text-muted-foreground">A fonte retornou somente os registros exibidos.</p>
        )}
        {loaded && records.isFetchNextPageError && (
          <p role="alert" className="text-sm text-destructive">{records.error?.message || 'Não foi possível carregar mais registros.'}</p>
        )}
        {loaded && records.hasNextPage && (
          <div className="flex justify-center">
            <Button type="button" variant="outline" size="sm" disabled={records.isFetching}
              onClick={() => void records.fetchNextPage({ cancelRefetch: false })}>
              {records.isFetchingNextPage ? 'Carregando…' : records.isFetchNextPageError ? 'Tentar carregar mais' : 'Carregar mais'}
            </Button>
          </div>
        )}
      </div>
    </PelegriniDataPanel>
  );
}

export function GeoRecords(props: GeoRecordsProps) {
  return <GeoRecordsList {...props} key={JSON.stringify([props.userId, props.empresa, props.locality])} />;
}
