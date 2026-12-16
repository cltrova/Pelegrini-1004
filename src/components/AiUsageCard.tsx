import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';

type Usage = {
  status: 'awaiting-data' | 'ready';
  firstParticipationPeriod?: string;
  inputTokens?: number;
  outputTokens?: number;
  estimatedBrl?: number | null;
  billedBrl?: number | null;
  billedThrough?: string | null;
  partial?: boolean;
  participationPct?: number | null;
};

const numbers = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 4 });

export function AiUsageCard() {
  const currentMonth = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(new Date());
  const [period, setPeriod] = useState(currentMonth);
  const { user, isMaster } = useAuth();
  const allowed = isMaster && user?.email?.toLowerCase() === 'ctrova@cyft.com.br';
  const usage = useQuery({
    queryKey: ['admin-ai-usage', user?.id, period],
    enabled: allowed,
    retry: false,
    gcTime: 0,
    refetchInterval: 60_000,
    queryFn: async ({ signal }): Promise<Usage> => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session || session.user.id !== user?.id) throw new Error('Sessão indisponível');
      const response = await fetch('/api/ia/admin-ai-usage?period=' + encodeURIComponent(period), {
        headers: { Authorization: 'Bearer ' + session.access_token },
        cache: 'no-store',
        signal,
      });
      if (!response.ok) throw new Error('Consumo indisponível');
      return response.json();
    },
  });
  if (!allowed) return null;
  const data = usage.data;
  const participation = period < (data?.firstParticipationPeriod ?? '2027-01')
    ? 'Participação calculada a partir de janeiro de 2027.'
    : data?.participationPct == null
      ? 'Participação no mês aguardando dados das cinco empresas.'
      : numbers.format(data.participationPct) + '% dos tokens medidos nas cinco empresas no mês.';
  return (
    <section aria-label="Consumo de IA" className="pelegrini-data-panel border border-border/60 bg-card p-6">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-base font-semibold text-foreground">Consumo de IA</h3><input type="month" aria-label="Mês do consumo de IA" value={period} max={currentMonth}
          onChange={event => { if (event.target.validity.valid && event.target.value) setPeriod(event.target.value); }}
          className="min-w-0 rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground" /></div>
      <div role="status" className="mt-3 space-y-1">
        {data?.status === 'ready' ? (
          <div className="space-y-1">
            <p className="text-xl font-semibold text-foreground">{numbers.format((data.inputTokens ?? 0) + (data.outputTokens ?? 0))} tokens</p>
            {data.billedBrl == null && <p className="text-sm text-foreground">Custo estimado{data.partial ? " (parcial)" : ""} · {data.estimatedBrl == null ? "Indisponível" : brl.format(data.estimatedBrl)}</p>}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{usage.isPending ? 'Carregando consumo…' :
            usage.isError ? 'Consumo indisponível.' : 'Sem registros de tokens neste mês.'}</p>
        )}
      {data?.billedBrl != null && <p>
          {data.billedThrough ? `Cobrança OpenAI até ${data.billedThrough.split("-").reverse().join("/")}` : "Cobrança OpenAI"} · {brl.format(data.billedBrl)}
        </p>}
        <p className="text-sm text-muted-foreground">{participation}</p>
      </div>
    </section>
  );
}
