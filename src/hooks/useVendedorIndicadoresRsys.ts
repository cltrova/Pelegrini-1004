import { useQuery } from '@tanstack/react-query';
import type { FilialDashboardPedidos } from '@/hooks/useDashboardPedidosPreparados';
import type { ComercialFilters } from '@/types/comercial';
import { buildApiProxyUrl } from '@/utils/apiEndpointResolver';
import {
  consultarPedidos, metaVendedorNoPeriodo, periodoDaMeta, valorEmAbertoVendedorNoPeriodo, type Periodo,
} from '@/lib/vendedorIndicadoresRsys';

export { metaVendedorNoPeriodo, valorEmAbertoVendedorNoPeriodo } from '@/lib/vendedorIndicadoresRsys';

export function useVendedorIndicadoresRsys({
  empresa, usuario, escopo, periodo, vendedor, cliente, uf,
}: {
  empresa: Parameters<typeof buildApiProxyUrl>[0];
  usuario?: string;
  escopo?: FilialDashboardPedidos;
  periodo?: Periodo;
  vendedor?: string;
  cliente?: ComercialFilters['cliente'];
  uf?: string;
}) {
  const habilitado = Boolean(empresa && usuario && escopo && periodo && /^\d+$/.test(vendedor ?? ''));
  const periodoMeta = periodo && periodoDaMeta(periodo);
  const buscar = (path: string, signal: AbortSignal) => fetch(buildApiProxyUrl(empresa, path), {
    cache: 'no-store',
    headers: { Authorization: 'Bearer ' + import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY },
    signal,
  });
  const meta = useQuery({
    queryKey: ['dashboard-meta-vendedor-rsys', usuario, escopo, vendedor, periodoMeta],
    enabled: habilitado,
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const linhas = await consultarPedidos(buscar, escopo!, periodoMeta!, vendedor!, 'pedidos', signal);
      return metaVendedorNoPeriodo(linhas, escopo!, periodoMeta!, vendedor!);
    },
  });
  const aberto = useQuery({
    queryKey: ['dashboard-aberto-vendedor-rsys', usuario, escopo, vendedor, periodo, cliente, uf],
    enabled: habilitado,
    staleTime: 20_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const linhas = await consultarPedidos(buscar, escopo!, periodo!, vendedor!, 'pedidos-abertos', signal);
      return valorEmAbertoVendedorNoPeriodo(linhas, escopo!, periodo!, vendedor!, { cliente, uf });
    },
  });
  return { meta, aberto, habilitado };
}
