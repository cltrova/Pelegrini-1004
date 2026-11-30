import type { Pedido } from '@/types/comercial';
import { calcularReceitaLinha1004 } from '@/utils/vendedores1004';
import { localizarClientes, recortarClientes, type ClienteLocalizado, type MunicipioGeo, type SelecaoGeoComercial } from './geoComercialData';
import type { GeoLevel, GeoSeries, GeoSummary, Opportunity } from './geografiaApi';

const dayMs = 86400000;
const day = (value: string) => Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
export function priorYear(value: string) {
  const [year, month, date] = value.split('-').map(Number);
  const last = new Date(Date.UTC(year - 1, month, 0)).getUTCDate();
  return `${year - 1}-${String(month).padStart(2, '0')}-${String(Math.min(date, last)).padStart(2, '0')}`;
}
export function geoHistoryPeriod(period: { inicio: string; fim: string }) {
  const inactivity = new Date(day(period.fim) - 181 * dayMs).toISOString().slice(0, 10);
  return { inicio: [priorYear(period.inicio), inactivity].sort()[0], fim: period.fim };
}

export function commercialInsights(pedidos: readonly Pedido[], period: { inicio: string; fim: string },
  selection: SelecaoGeoComercial, level: GeoLevel, pelegrini: boolean, municipios?: readonly MunicipioGeo[]) {
  const previousStart = priorYear(period.inicio), previousEnd = priorYear(period.fim);
  const raw = pedidos.map(p => {
    const date = ((pelegrini ? p.data_faturamento : p.data_pedido) || p.data_pedido || '').slice(0, 10);
    const amount = pelegrini ? calcularReceitaLinha1004({ tipo: p.tipo, valorVenda: Number(p.valor_bruto || 0),
      valorLiquidoFinal: Number(p.valor_liquido_final || p.valor_liquido || 0), valorDevolucao: Number(p.valor_devolucao_real || 0),
      valorDescontoItem: Number(p.valor_desconto || 0), valorTotalLegado: Number(p.valor_real || p.valor_liquido || 0),
      cfop: p.cfop ?? p.num_cfop }) : Number(p.valor_real ?? p.valor_liquido ?? 0);
    const row = { codigo: p.cliente_codigo, razao: p.cliente_razao || String(p.cliente_codigo),
      fantasia: p.cliente_fantasia, cidade: p.cliente_cidade, uf: p.cliente_uf,
      faturamentoLiquido: amount, totalPedidos: p.tipo === 'DEVOLUCAO' ? 0 : 1 };
    return { row, date, amount: Number.isFinite(amount) ? Math.round(amount * 100) : 0, purchase: p.tipo !== 'DEVOLUCAO' };
  });
  const located = localizarClientes(raw.map(r => r.row), municipios);
  const selected = new Set(recortarClientes(located, selection));
  const records = raw.map((r, i) => ({ ...r, row: located[i] }))
    .filter(({row, date}) => selected.has(row) && date <= period.fim && Number.isFinite(day(date)));

  const monthly = new Map<string, { current: number; previous: number }>();
  for (let month = period.inicio.slice(0, 7); month <= period.fim.slice(0, 7);) {
    monthly.set(month, { current: 0, previous: 0 });
    const [y, m] = month.split('-').map(Number);
    month = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
  }
  const locations = new Map<string, { row: ClienteLocalizado; current: number; previous: number }>();
  const clients = new Map<string, { row: ClienteLocalizado; last: string; current: number }>();
  for (const r of records) {
    const current = r.date >= period.inicio;
    const previous = r.date >= previousStart && r.date <= previousEnd;
    const currentPoint = monthly.get(r.date.slice(0, 7));
    const previousPoint = monthly.get(`${Number(r.date.slice(0, 4)) + 1}${r.date.slice(4, 7)}`);
    if (current && currentPoint) currentPoint.current += r.amount;
    if (previous && previousPoint) previousPoint.previous += r.amount;
    const key = r.row.locais[level].key;
    const location = locations.get(key) ?? { row: r.row, current: 0, previous: 0 };
    if (current) location.current += r.amount;
    if (previous) location.previous += r.amount;
    locations.set(key, location);
    const id = String(r.row.cliente.codigo);
    const client = clients.get(id) ?? { row: r.row, last: '', current: 0 };
    if (r.purchase && r.date > client.last) { client.last = r.date; client.row = r.row; }
    if (current) client.current += r.amount;
    clients.set(id, client);
  }
  const opportunities: Record<Opportunity, ClienteLocalizado[]> = { semCompra: [], inativos90: [], inativos180: [] };
  for (const c of clients.values()) {
    if (!c.last) continue;
    const row = { ...c.row, cliente: { ...c.row.cliente, faturamentoLiquido: c.current / 100, ultimaCompra: c.last } };
    if (c.last < period.inicio) opportunities.semCompra.push(row);
    const age = (day(period.fim) - day(c.last)) / dayMs;
    if (age > 90) opportunities.inativos90.push(row);
    if (age > 180) opportunities.inativos180.push(row);
  }
  const points = [...monthly].map(([key, values]) => ({ key, label: new Intl.DateTimeFormat('pt-BR', {
    month: 'short', year: '2-digit', timeZone: 'UTC',
  }).format(new Date(`${key}-01T00:00:00Z`)), current: values.current / 100, previous: values.previous / 100, partial: false }));
  const total = points.reduce((sum, p) => sum + p.current, 0), prior = points.reduce((sum, p) => sum + p.previous, 0);
  const series: GeoSeries = { kind: points.length <= 6 ? 'bar' : 'line', points, change: prior > 0 ? (total - prior) / prior * 100 : null };
  const counts: GeoSummary['opportunities'] = {
    semCompra: opportunities.semCompra.length, inativos90: opportunities.inativos90.length, inativos180: opportunities.inativos180.length,
    declines: [...locations.values()].filter(l => l.current < l.previous).map(l => ({ ...l.row.locais[level],
      value: l.current / 100, delta: (l.current - l.previous) / 100,
      percent: l.previous > 0 ? (l.current - l.previous) / l.previous * 100 : null,
    })).sort((a, b) => a.delta - b.delta),
  };
  return { series, counts, opportunities };
}
