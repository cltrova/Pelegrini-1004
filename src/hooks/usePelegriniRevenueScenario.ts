import { useMemo } from 'react';
import { useMetasDiariasPreparadas } from '@/hooks/useMetasDiariasPreparadas';
import { useComercialProdutos } from '@/hooks/useComercialProdutos';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import type { ScenarioReport, ScenarioRow } from '@/lib/commercial-revenue-scenario';

export function usePelegriniRevenueScenario(month: string) {
  const { isLoading: loadingCompany, usuarioId } = useEmpresaAtiva();
  const { filialAtiva } = useFilialSelecionada();
  const period = useMemo(() => {
    const [year, number] = month.split('-').map(Number);
    return { inicio: `${month}-01`, fim: new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10) };
  }, [month]);
  const filters = useMemo(() => ({ periodo: period, ignorarEquipePadrao: true }), [period]);
  const currentMonth = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date()).slice(0, 7);
  const useVps = month === currentMonth
    && (import.meta.env.PROD || import.meta.env.VITE_SIMULADOR_VPS_LOCAL === 'true');
  const source = useComercialProdutos(filters, {
    produtosPreparados: true, consultarComissao: false, keepPreviousData: false,
    preparedPath: useVps ? '/api/simulador-mes-atual/produtos' : undefined,
  });
  const goalScope = filialAtiva === 'chevrolet'
    ? { empresa: '10041', filial: 2 } as const
    : filialAtiva === 'transmissao' ? { empresa: '1004', filial: 1 } as const : undefined;
  const goals = useMetasDiariasPreparadas(goalScope, usuarioId, period, [],
    useVps ? '/api/simulador-mes-atual/pedidos-faturados' : undefined);
  const goalTotals = goals.data?.vendedores.reduce((total, seller) => seller.meta > 0
    ? { target: total.target + seller.meta, realized: total.realized + seller.faturado }
    : total, { target: 0, realized: 0 });
  const data = useMemo<ScenarioReport>(() => {
    const rows = new Map<string, ScenarioRow>();
    for (const item of source.itensReceita1004) {
      const customer = String(item.cliente_codigo ?? '').trim();
      const customerName = item.cliente_razao?.trim() || customer;
      const productCode = String(item.cod_produto ?? '').trim();
      const merchandise = !!productCode && !/^0+$/.test(productCode);
      const brand = merchandise ? item.marca?.trim().toUpperCase() || '' : 'SERVIÇOS';
      const uf = item.cliente_uf?.trim().toUpperCase() || '';
      const revenue = Number(item.valor_total);
      if (!Number.isFinite(revenue)) continue;
      const cost = Math.abs(Number(item.valor_custo));
      const hasCost = merchandise && Number.isFinite(cost) && cost > 0;
      const branch = filialAtiva ?? '';
      const key = JSON.stringify([customer, brand, uf]);
      const row = rows.get(key) ?? {
        branch, customer, customerName, brand, uf,
        revenue: 0, margin: 0, covered: 0, merchandise: 0, eligible: 0,
      };
      row.revenue += revenue;
      if (merchandise) row.merchandise += Math.abs(revenue);
      if (hasCost) {
        row.covered += Math.abs(revenue);
        row.margin += item.tipo === 'DEVOLUCAO' ? revenue + cost : revenue - cost;
      }
      rows.set(key, row);
    }
    return {
      month, start: period.inicio, end: period.fim, capturedAt: 0,
      goalCapturedAt: null, goalsAvailable: false, unresolvedBranches: [],
      rows: [...rows.values()], goals: [],
    };
  }, [filialAtiva, month, period, source.itensReceita1004]);
  const isPending = loadingCompany || source.isLoading;
  const error = source.error ?? (!source.hasSource && !isPending ? new Error('Base de vendas indisponível para esta filial.') : null);
  return { goalTotals, data: isPending || error ? undefined : data, isPending, isError: !!error, error, refetch: () => {
    void source.refetch();
    void goals.refetch();
  } };
}
