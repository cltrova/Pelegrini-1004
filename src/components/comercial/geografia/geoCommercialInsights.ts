import type { Pedido } from '@/types/comercial';
import { calcularReceitaLinha1004 } from '@/utils/vendedores1004';
import { localizarClientes, recortarClientes, type ClienteGeoComercial, type ClienteLocalizado, type MunicipioGeo, type SelecaoGeoComercial } from './geoComercialData';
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

type Periodo = { inicio: string; fim: string };
type LocalComReceita = { row: ClienteLocalizado; current: number; previous: number };
type ClienteComHistorico = { row: ClienteLocalizado; last: string; current: number };

export type HistoricoGeografico = {
  primeiroDia: string | null;
  meses: [string, string | null, string | null, number, number][];
  clientes: [
    codigo: string | number, cidade: string | null, uf: string | null, razao: string | null,
    fantasia: string | null, ultimaCompraHistorica: string | null, receitaCentavos: number,
    ultimoMovimento: string | null, ultimaCompra: string | null, pedidos: number, receitaEmMilionesimos: number,
  ][];
  vendedoresDisponiveis: { codigo: string; nome: string }[];
};

export function carteiraGeografica(historico: HistoricoGeografico | undefined): ClienteGeoComercial[] {
  const agrupados = new Map<string | number, { cliente: ClienteGeoComercial; data: string; receita: number }>();
  for (const [codigo, cidade, uf, razao, fantasia, , , movimento, ultimaCompra, pedidos, receita] of historico?.clientes ?? []) {
    if (movimento === null) continue;
    const anterior = agrupados.get(codigo);
    const maisRecente = !anterior || movimento > anterior.data;
    const cliente = maisRecente
      ? { codigo, razao: razao || String(codigo), fantasia: fantasia ?? undefined,
          cidade: cidade ?? undefined, uf: uf ?? undefined }
      : anterior.cliente;
    const acumulado = (anterior?.receita ?? 0) + receita;
    const compraAnterior = anterior?.cliente.ultimaCompra ?? '';
    agrupados.set(codigo, {
      data: maisRecente ? movimento : anterior.data,
      receita: acumulado,
      cliente: { ...cliente, faturamentoLiquido: acumulado / 1_000_000,
        totalPedidos: (anterior?.cliente.totalPedidos ?? 0) + pedidos,
        ultimaCompra: ultimaCompra && ultimaCompra > compraAnterior ? ultimaCompra : compraAnterior || undefined },
    });
  }
  return [...agrupados.values()].map(({ cliente }) => cliente);
}

const rotuloMes = new Intl.DateTimeFormat('pt-BR', { month: 'short', year: '2-digit', timeZone: 'UTC' });

function mesesDoPeriodo(period: Periodo) {
  const monthly = new Map<string, { current: number; previous: number }>();
  for (let month = period.inicio.slice(0, 7); month <= period.fim.slice(0, 7);) {
    monthly.set(month, { current: 0, previous: 0 });
    const [y, m] = month.split('-').map(Number);
    month = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
  }
  return monthly;
}

function mesComparativo(mes: string) {
  return `${Number(mes.slice(0, 4)) + 1}${mes.slice(4, 7)}`;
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

  const monthly = mesesDoPeriodo(period);
  const locations = new Map<string, LocalComReceita>();
  const clients = new Map<string, ClienteComHistorico>();
  for (const r of records) {
    const current = r.date >= period.inicio;
    const previous = r.date >= previousStart && r.date <= previousEnd;
    const currentPoint = monthly.get(r.date.slice(0, 7));
    const previousPoint = monthly.get(mesComparativo(r.date));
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
  return montarInsights(monthly, locations, clients, period, level);
}

export function preparedCommercialInsights(historico: HistoricoGeografico | undefined, period: Periodo,
  selection: SelecaoGeoComercial, level: GeoLevel, municipios?: readonly MunicipioGeo[]) {
  const primeiroDia = historico?.primeiroDia ?? period.fim;
  const inicio = period.inicio < '1900-01-01' && primeiroDia > period.inicio ? primeiroDia : period.inicio;
  const monthly = mesesDoPeriodo({ ...period, inicio: historico ? inicio : period.fim });
  const locations = new Map<string, LocalComReceita>();
  const clients = new Map<string, ClienteComHistorico>();
  if (historico) {
    const meses = localizarClientes(historico.meses.map(([mes, cidade, uf], codigo) => ({
      codigo, razao: mes, cidade: cidade ?? undefined, uf: uf ?? undefined, faturamentoLiquido: 0, totalPedidos: 0,
    })), municipios);
    for (const row of recortarClientes(meses, selection)) {
      const [mes, , , current, previous] = historico.meses[Number(row.cliente.codigo)];
      const atual = monthly.get(mes);
      const anterior = monthly.get(mesComparativo(mes));
      if (atual) atual.current += current;
      if (anterior) anterior.previous += previous;
      const key = row.locais[level].key;
      const location = locations.get(key) ?? { row, current: 0, previous: 0 };
      location.current += current;
      location.previous += previous;
      locations.set(key, location);
    }
    const registros = localizarClientes(historico.clientes.map(([codigo, cidade, uf, razao, fantasia, last, current]) => ({
      codigo, razao: razao || String(codigo), fantasia: fantasia ?? undefined,
      cidade: cidade ?? undefined, uf: uf ?? undefined, ultimaCompra: last ?? undefined,
      faturamentoLiquido: current / 100, totalPedidos: 0,
    })), municipios);
    for (const row of recortarClientes(registros, selection)) {
      const id = String(row.cliente.codigo);
      const client = clients.get(id) ?? { row, last: '', current: 0 };
      const last = row.cliente.ultimaCompra ?? '';
      if (last > client.last) { client.last = last; client.row = row; }
      client.current += Math.round(row.cliente.faturamentoLiquido * 100);
      clients.set(id, client);
    }
  }
  return montarInsights(monthly, locations, clients, period, level);
}

function montarInsights(monthly: ReturnType<typeof mesesDoPeriodo>, locations: Map<string, LocalComReceita>,
  clients: Map<string, ClienteComHistorico>, period: Periodo, level: GeoLevel) {
  const opportunities: Record<Opportunity, ClienteLocalizado[]> = { semCompra: [], inativos90: [], inativos180: [] };
  for (const c of clients.values()) {
    if (!c.last) continue;
    const row = { ...c.row, cliente: { ...c.row.cliente, faturamentoLiquido: c.current / 100, ultimaCompra: c.last } };
    if (c.last < period.inicio) opportunities.semCompra.push(row);
    const age = (day(period.fim) - day(c.last)) / dayMs;
    if (age > 90) opportunities.inativos90.push(row);
    if (age > 180) opportunities.inativos180.push(row);
  }
  const points = [...monthly].map(([key, values]) => ({ key, label: rotuloMes.format(new Date(`${key}-01T00:00:00Z`)), current: values.current / 100, previous: values.previous / 100, partial: false }));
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
