import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import { origemVigente, useOrigemVigente } from './useOrigemVigente';
import type { FilialDashboardPedidos } from './useDashboardPedidosPreparados';

const vendedor = z.object({ codigo: z.string(), nome: z.string() });
const moeda = z.string().regex(/^-?\d+(\.\d+)?$/).transform(Number).pipe(z.number().finite());
const resposta = z.object({
  empresa: z.enum(['1004', '10041']),
  filial: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  periodoDisponivel: z.object({
    inicio: z.string().date(), fim: z.string().date(),
    ultimoAno: z.string().regex(/^\d{4}$/), ultimoMes: z.string().regex(/^(0[1-9]|1[0-2])$/),
  }).nullable(),
  vendedores: z.array(vendedor.extend({ meta: moeda, faturado: moeda })),
  vendedoresDisponiveis: z.array(vendedor),
});

type VendedorMeta = { codigo: string; nome: string };
type MetasDiarias = FilialDashboardPedidos & {
  periodoDisponivel: { inicio: string; fim: string; ultimoAno: string; ultimoMes: string } | null;
  vendedores: Array<VendedorMeta & { meta: number; faturado: number }>;
  vendedoresDisponiveis: VendedorMeta[];
};

export function useMetasDiariasPreparadas(escopo: FilialDashboardPedidos | undefined, usuario: string | undefined,
  periodo: { inicio: string; fim: string } | undefined, vendedores: string[],
  preparedPath = '/api/comercial/preparado/pedidos-faturados') {
  const monthSnapshot = preparedPath.startsWith('/api/simulador-mes-atual/');
  const consulta = useQuery({
    queryKey: ['metas-diarias-preparadas', usuario, escopo, periodo, vendedores, preparedPath],
    enabled: !!escopo && !!usuario && !!periodo,
    staleTime: 20_000,
    refetchInterval: monthSnapshot ? false : 32_000,
    refetchOnWindowFocus: monthSnapshot ? false : undefined,
    retry: monthSnapshot ? 1 : false,
    queryFn: async ({ signal }) => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!escopo || !periodo || !usuario || session?.user.id !== usuario) {
        throw new Error('Sessão indisponível para consultar metas.');
      }
      const params = new URLSearchParams({
        cod_empresa_bi: escopo.empresa, cod_empresa: String(escopo.filial), visao: 'metas',
        inicio: periodo.inicio, fim: periodo.fim, vendedores: JSON.stringify(vendedores),
      });
      const http = await fetch(`${preparedPath}?${params}`, {
        cache: 'no-store', signal, headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!http.ok) throw new Error(`Metas diárias: HTTP ${http.status}`);
      const origem = http.headers.get('X-Data-As-Of');
      const dados = resposta.parse(await http.json()) as MetasDiarias;
      if (!origem || !origemVigente(origem) || dados.empresa !== escopo.empresa || dados.filial !== escopo.filial ||
        (vendedores.length > 0 && dados.vendedores.some((item) => !vendedores.includes(item.codigo)))) {
        throw new Error('As metas diárias estão desatualizadas ou vieram de outra filial.');
      }
      return { dados, origem };
    },
  });
  const vigente = useOrigemVigente(monthSnapshot ? undefined : consulta.data?.origem);
  return {
    ...consulta,
    data: vigente ? consulta.data?.dados : undefined,
    error: consulta.error ?? (vigente ? null : new Error('As metas diárias aguardam atualização.')),
  };
}
