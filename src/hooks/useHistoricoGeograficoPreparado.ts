import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import type { HistoricoGeografico } from '@/components/comercial/geografia/geoCommercialInsights';
import { origemVigente, useOrigemVigente } from './useOrigemVigente';
import type { FilialDashboardPedidos } from './useDashboardPedidosPreparados';

const texto = z.string().nullable();
const centavos = z.number().int().safe();
const resposta = z.object({
  empresa: z.enum(['1004', '10041']),
  filial: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  primeiroDia: z.string().date().nullable(),
  meses: z.array(z.tuple([z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), texto, texto, centavos, centavos])),
  clientes: z.array(z.tuple([
    z.union([z.string(), z.number()]), texto, texto, texto, texto, z.string().date().nullable(), centavos,
    z.string().date().nullable(), z.string().date().nullable(), z.number().int().nonnegative(), centavos,
  ])),
  vendedoresDisponiveis: z.array(z.object({ codigo: z.string(), nome: z.string() })),
});

export function useHistoricoGeograficoPreparado(escopo: FilialDashboardPedidos | undefined, usuario: string | undefined,
  periodo: { inicio: string; fim: string } | undefined, vendedores: string[]) {
  const consulta = useQuery({
    queryKey: ['geografia-comercial-preparada', usuario, escopo, periodo, vendedores],
    enabled: !!escopo && !!usuario && !!periodo,
    staleTime: 20_000,
    refetchInterval: 32_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!escopo || !usuario || !periodo || session?.user.id !== usuario) throw new Error('Sessão indisponível para consultar a Geografia.');
      const params = new URLSearchParams({
        cod_empresa_bi: escopo.empresa, cod_empresa: String(escopo.filial), visao: 'geografia',
        ...periodo, vendedores: JSON.stringify(vendedores),
      });
      const http = await fetch(`/api/comercial/preparado/pedidos-faturados?${params}`, {
        cache: 'no-store', signal, headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!http.ok) throw new Error(`Geografia comercial: HTTP ${http.status}`);
      const origem = http.headers.get('X-Data-As-Of');
      const dados = resposta.parse(await http.json());
      if (!origem || !origemVigente(origem) || dados.empresa !== escopo.empresa || dados.filial !== escopo.filial) {
        throw new Error('O histórico geográfico está desatualizado ou veio de outra filial.');
      }
      return { dados: dados as HistoricoGeografico, origem };
    },
  });
  const vigente = useOrigemVigente(consulta.data?.origem);
  return {
    ...consulta,
    data: vigente ? consulta.data?.dados : undefined,
    error: consulta.error ?? (vigente ? null : new Error('O histórico geográfico aguarda atualização.')),
  };
}
