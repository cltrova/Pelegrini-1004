import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { origemVigente, useOrigemVigente } from '@/hooks/useOrigemVigente';

type VendedorPreparado = {
  codigo: string;
  nome: string | null;
  meta: string;
  movimentos: number;
  faturado: string;
  devolucoes: string;
};

export type FilialDashboardPedidos = { empresa: '1004'; filial: 1 } | { empresa: '10041'; filial: 2 | 3 };

type DashboardPedidos = FilialDashboardPedidos & {
  registros: number;
  clientes: number;
  movimentos_venda: number;
  pedidos_distintos: number;
  vendedores: VendedorPreparado[];
};

const valorMonetario = (valor: unknown) => typeof valor === 'string' && /^\d+(\.\d+)?$/.test(valor) &&
  Number.isFinite(Number(valor));

export function useDashboardPedidosPreparados(escopo?: FilialDashboardPedidos, periodo?: { inicio: string; fim: string },
  vendedores: string[] = []) {
  const { user } = useAuth();
  const consulta = useQuery({
    queryKey: ['dashboard-pedidos-preparados', user?.id, escopo?.empresa, escopo?.filial, periodo?.inicio, periodo?.fim, vendedores],
    enabled: !!user && !!escopo && !!periodo,
    staleTime: 20_000,
    refetchInterval: 32_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!escopo || !periodo || !user || session?.user.id !== user.id) {
        throw new Error('Sessão indisponível para consultar pedidos.');
      }
      const params = new URLSearchParams({
        cod_empresa_bi: escopo.empresa, cod_empresa: String(escopo.filial), visao: 'dashboard',
        inicio: periodo.inicio, fim: periodo.fim, vendedores: JSON.stringify(vendedores),
      });
      const response = await fetch(`/api/comercial/preparado/pedidos-faturados?${params}`, {
        cache: 'no-store', signal, headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!response.ok) throw new Error(`Pedidos faturados: HTTP ${response.status}`);
      const origem = response.headers.get('X-Data-As-Of');
      const dados = await response.json() as DashboardPedidos;
      if (!origem || !origemVigente(origem) || dados?.empresa !== escopo.empresa || dados.filial !== escopo.filial ||
        ![dados.registros, dados.clientes, dados.movimentos_venda, dados.pedidos_distintos].every(
          n => Number.isSafeInteger(n) && n >= 0,
        ) || !Array.isArray(dados.vendedores) || !dados.vendedores.every(v => v &&
          typeof v.codigo === 'string' && !!v.codigo && (!vendedores.length || vendedores.includes(v.codigo)) &&
          (v.nome === null || typeof v.nome === 'string') && Number.isSafeInteger(v.movimentos) && v.movimentos >= 0 &&
          valorMonetario(v.meta) && valorMonetario(v.faturado) && valorMonetario(v.devolucoes))) {
        throw new Error('A resposta de pedidos não está atualizada ou veio de outra filial.');
      }
      return { dados, origem };
    },
  });
  const vigente = useOrigemVigente(consulta.data?.origem);
  return {
    dados: vigente ? consulta.data?.dados : undefined,
    isPending: !!escopo && consulta.isPending,
    isFetching: !!escopo && consulta.isFetching,
    error: consulta.error ?? (vigente ? null : new Error('Os pedidos aguardam atualização.')),
  };
}
