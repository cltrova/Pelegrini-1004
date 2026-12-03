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
  atualizando: z.boolean().optional(),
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
  const historicoChevrolet = escopo?.empresa === '10041' && escopo.filial === 2 &&
    periodo?.inicio === '1753-01-01' && vendedores.length === 0;
  const validade = historicoChevrolet ? 300_000 : 60_000;
  const consulta = useQuery({
    queryKey: ['carteira-preparada', usuario, escopo, periodo, vendedores],
    enabled: !!escopo && !!usuario && !!periodo,
    staleTime: 20_000,
    refetchInterval: query => query.state.data?.atualizando ? 8_000 : 32_000,
    retry: false,
    queryFn: async ({ signal }): Promise<{ dados: Carteira; origem: string; atualizando: boolean }> => {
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
      const { atualizando = false, ...dados } = carteiraApi.parse(await resposta.json());
      if (!origem || !origemVigente(origem, Date.now(), atualizando ? validade : 60_000) ||
          dados.empresa !== escopo.empresa || dados.filial !== escopo.filial || (atualizando && !historicoChevrolet)) {
        throw new Error('A carteira de clientes está desatualizada ou veio de outra filial.');
      }
      return { dados: dados as Carteira, origem, atualizando };
    },
  });
  const origem = consulta.data?.origem;
  const vigente = useOrigemVigente(origem);
  const disponivel = useOrigemVigente(origem, validade);
  return {
    ...consulta,
    data: disponivel ? consulta.data?.dados : undefined,
    atualizando: !!origem && disponivel && (!vigente || consulta.data?.atualizando),
    origem,
    error: consulta.error ?? (disponivel ? null : new Error('A carteira de clientes aguarda atualização.')),
  };
}
