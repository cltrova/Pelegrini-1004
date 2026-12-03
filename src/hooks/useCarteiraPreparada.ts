import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import { origemVigente, useOrigemVigente } from '@/hooks/useOrigemVigente';
import type { ClientePerformance } from '@/types/comercial';
import type { FilialDashboardPedidos } from './useDashboardPedidosPreparados';

const numero = z.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/)])
  .transform(Number)
  .pipe(z.number().finite());
const textoOpcional = z.string().nullish().transform((valor) => valor ?? undefined);
const carteiraApi = z.object({
  empresa: z.enum(['1004', '10041']),
  filial: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  clientes: z.array(z.object({
    codigo: z.union([z.number(), z.string()]),
    razao: z.string(),
    fantasia: textoOpcional,
    cidade: textoOpcional,
    uf: textoOpcional,
    primeiraCompra: textoOpcional,
    ultimaCompra: textoOpcional,
    faturamentoLiquido: numero,
    totalPedidos: z.number().int().nonnegative(),
    totalDevolucoes: numero,
    ticketMedio: numero,
    participacao: numero,
  })),
  ufsUnicas: z.array(z.string()),
  vendedoresDisponiveis: z.array(z.object({ codigo: z.string(), nome: z.string() })),
  evolucaoTop5: z.array(z.object({ mes: z.string(), total: numero }).catchall(numero)),
});

type Carteira = FilialDashboardPedidos & {
  clientes: ClientePerformance[];
  ufsUnicas: string[];
  vendedoresDisponiveis: Array<{ codigo: string; nome: string }>;
  evolucaoTop5: Array<{ mes: string; total: number } & Record<string, string | number>>;
};

export function useCarteiraPreparada(escopo: FilialDashboardPedidos | undefined, usuario: string | undefined,
  periodo: { inicio: string; fim: string } | undefined, vendedores: string[]) {
  const consulta = useQuery({
    queryKey: ['carteira-preparada', usuario, escopo, periodo, vendedores],
    enabled: !!escopo && !!usuario && !!periodo,
    staleTime: 20_000,
    refetchInterval: 32_000,
    retry: false,
    queryFn: async ({ signal }): Promise<{ dados: Carteira; origem: string }> => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!escopo || !periodo || !session || session.user.id !== usuario) throw new Error('Sessão indisponível para consultar clientes.');
      const params = new URLSearchParams({
        cod_empresa_bi: escopo.empresa, cod_empresa: String(escopo.filial), visao: 'clientes',
        inicio: periodo.inicio, fim: periodo.fim, vendedores: JSON.stringify(vendedores),
      });
      const resposta = await fetch(`/api/comercial/preparado/pedidos-faturados?${params}`, {
        cache: 'no-store', signal, headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!resposta.ok) throw new Error('A carteira de clientes está indisponível para este período.');
      const origem = resposta.headers.get('X-Data-As-Of');
      const dados = carteiraApi.parse(await resposta.json()) as Carteira;
      if (!origem || !origemVigente(origem) || dados.empresa !== escopo.empresa || dados.filial !== escopo.filial) {
        throw new Error('A carteira de clientes está desatualizada ou veio de outra filial.');
      }
      return { dados, origem };
    },
  });
  const vigente = useOrigemVigente(consulta.data?.origem);
  return {
    ...consulta,
    data: vigente ? consulta.data?.dados : undefined,
    error: consulta.error ?? (vigente ? null : new Error('A carteira de clientes aguarda atualização.')),
  };
}
