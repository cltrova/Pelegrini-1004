import { supabase } from '@/integrations/supabase/client';

export type Periodo = { inicio: string; fim: string };
export type Metricas = { pedidos: number; sku: number; unidades: number };
export type Painel = {
  origem: string; desatualizado: boolean; metricas: Record<string, Metricas>;
  movimentos: Record<string, number>; granularidade: 'dia' | 'mes' | 'ano'; serieInicio: string;
  tv?: { fila: Record<string, number>; urgentes: number; vencidos: number; faturadosMes: number };
};
export const zero = { pedidos: 0, sku: 0, unidades: 0 };
export const dataLocal = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' });
export const numero = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 });

export async function consultar<T>(empresa: '1004' | '10041', usuario: string, signal: AbortSignal, filtros: Periodo, detalhe?: string, busca = '', pagina = 1): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  if (session?.user.id !== usuario) throw new Error('Sessão indisponível');
  const params = new URLSearchParams({ cod_empresa_bi: empresa, ...filtros });
  if (detalhe) {
    params.set('detalhe', detalhe);
    params.set('busca', busca.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase());
    params.set('pagina', String(pagina));
  }
  const resposta = await fetch(`/api/operacional/preparado/expedicao?${params}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  if (!resposta.ok) throw new Error('Expedição indisponível para o período');
  return resposta.json();
}
