import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';

type Usage = {
  status: 'awaiting-data' | 'ready';
  inputTokens?: number;
  outputTokens?: number;
  estimatedBrl?: number | null;
  partial?: boolean;
  participationPct?: number | null;
};

const numbers = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 4 });

export function AiUsageCard() {
  const { user, isMaster } = useAuth();
  const allowed = isMaster && user?.email?.toLowerCase() === 'ctrova@cyft.com.br';
  const usage = useQuery({
    queryKey: ['admin-ai-usage', user?.id],
    enabled: allowed,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }): Promise<Usage> => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session || session.user.id !== user?.id) throw new Error('Sessão indisponível');
      const response = await fetch('/api/ia/admin-ai-usage', {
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
  return (
    <section aria-label="Consumo de IA" className="pelegrini-data-panel border border-border/60 bg-card p-6">
      <h3 className="text-base font-semibold text-foreground">Consumo de IA</h3>
      <div role="status" className="mt-3 space-y-1">
        {data?.status === 'ready' ? (
          <div className="space-y-1">
            <p className="text-xl font-semibold text-foreground">{numbers.format((data.inputTokens ?? 0) + (data.outputTokens ?? 0))} tokens</p>
            <p className="text-sm text-foreground">Custo estimado{data.partial ? ' (parcial)' : ''} · {data.estimatedBrl == null ? 'Indisponível' : brl.format(data.estimatedBrl)}</p>
            <p className="text-sm text-muted-foreground">{data.participationPct == null
              ? 'Participação no mês aguardando dados das cinco empresas.'
              : numbers.format(data.participationPct) + '% dos tokens medidos nas cinco empresas no mês.'}</p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{usage.isPending ? 'Carregando consumo…' :
            usage.isError ? 'Consumo indisponível.' : 'Aguardando os primeiros registros de consumo.'}</p>
        )}
      </div>
    </section>
  );
}
