export const REVENUE_SCENARIO_PATH = '/financeiro/simulador-receita';

export function canOpenRevenueScenario(isMaster: boolean, email?: string | null) {
  return isMaster && email?.trim().toLowerCase() === 'ctrova@cyft.com.br';
}

export const MIN_SCENARIO_CHANGE = -10_000;
export const MAX_SCENARIO_CHANGE = 10_000;

export function clampScenarioChange(value: number) {
  return Number.isFinite(value) ? Math.min(MAX_SCENARIO_CHANGE, Math.max(MIN_SCENARIO_CHANGE, value)) : 0;
}

const preciseSliderSpan = 60;
const preciseSliderChange = 100;
const sliderGrowth = MAX_SCENARIO_CHANGE / preciseSliderChange;

export function scenarioSliderPosition(change: number) {
  const rate = clampScenarioChange(change);
  const size = Math.abs(rate);
  const position = size <= preciseSliderChange
    ? size / preciseSliderChange * preciseSliderSpan
    : preciseSliderSpan + Math.log(size / preciseSliderChange) / Math.log(sliderGrowth) * (100 - preciseSliderSpan);
  return Math.sign(rate) * position;
}

export function scenarioChangeFromSlider(position: number) {
  const distance = Math.min(100, Math.abs(position));
  const size = distance <= preciseSliderSpan
    ? distance / preciseSliderSpan * preciseSliderChange
    : preciseSliderChange * sliderGrowth ** ((distance - preciseSliderSpan) / (100 - preciseSliderSpan));
  return Math.round(Math.sign(position) * size);
}

export const scenarioDimensions = { customer: 'Cliente', brand: 'Marca', uf: 'UF do cliente' } as const;
export type ScenarioDimension = keyof typeof scenarioDimensions;
export type ScenarioFilters = Record<ScenarioDimension, string>;

export function matchesScenario(row: ScenarioRow, filters: ScenarioFilters) {
  return (!filters.customer || row.customer === filters.customer)
    && (!filters.brand || row.brand === filters.brand)
    && (!filters.uf || row.uf === filters.uf);
}

export type ScenarioRow = {
  branch: string;
  customer: string;
  customerName: string;
  brand: string;
  uf: string;
  revenue: number;
  margin: number;
  covered: number;
  merchandise: number;
  eligible: number;
};

export type ScenarioGoal = {
  branch: string;
  start: string;
  end: string;
  cutoff: string;
  target: number;
  realized: number;
};

export type ScenarioReport = {
  month: string;
  start: string;
  end: string;
  capturedAt: number;
  goalCapturedAt: number | null;
  goalsAvailable: boolean;
  unresolvedBranches: string[];
  rows: ScenarioRow[];
  goals: ScenarioGoal[];
};

export function scenarioOptions(rows: ScenarioRow[], dimension: ScenarioDimension) {
  const options = new Map<string, { value: string; label: string; revenue: number }>();
  for (const row of rows) {
    const value = row[dimension];
    if (!value) continue;
    const option = options.get(value) ?? {
      value,
      label: dimension === 'customer' ? row.customerName || value : value,
      revenue: 0,
    };
    option.revenue += row.revenue;
    options.set(value, option);
  }
  return [...options.values()].sort((a, b) => b.revenue - a.revenue || a.label.localeCompare(b.label, 'pt-BR'));
}

export function prepareRevenueScenario(report: ScenarioReport, filters: ScenarioFilters) {
  const totals = { revenue: 0, margin: 0, covered: 0, merchandise: 0, exposure: 0, marginExposure: 0, eligibleExposure: 0 };
  let matchedRows = 0;
  for (const row of report.rows) {
    totals.revenue += row.revenue;
    totals.margin += row.margin;
    totals.covered += row.covered;
    totals.merchandise += row.merchandise;
    if (matchesScenario(row, filters)) {
      matchedRows++;
      totals.exposure += row.revenue;
      totals.marginExposure += row.margin;
      totals.eligibleExposure += row.eligible;
    }
  }
  const target = report.goals.reduce((sum, goal) => sum + goal.target, 0);
  const realized = report.goals.reduce((sum, goal) => sum + goal.realized, 0);
  return { totals, target, realized, matchedRows };
}

export function projectRevenueScenario(base: ReturnType<typeof prepareRevenueScenario>, change: number) {
  const rate = clampScenarioChange(change) / 100;
  const delta = (amount: number) => amount === 0 || rate === 0 ? 0 : amount * rate;
  const { marginExposure, ...totals } = base.totals;
  return {
    ...base,
    totals: {
      ...totals,
      revenueDelta: delta(totals.exposure),
      marginDelta: delta(marginExposure),
      goalDelta: delta(totals.eligibleExposure),
    },
  };
}

export function simulateRevenue(report: ScenarioReport, filters: ScenarioFilters, change: number) {
  return projectRevenueScenario(prepareRevenueScenario(report, filters), change);
}
