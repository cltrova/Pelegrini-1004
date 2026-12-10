import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { LoadingState } from '@/components/common/LoadingState';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { formatCurrency } from '@/utils/formatters';

const decimal = z.string().regex(/^-?\d+(?:\.\d+)?$/).transform(Number).pipe(z.number().finite()).nullable();
const detalheSchema = z.object({
  cod_empresa_bi: z.string(),
  numero_cotacao: z.string(),
  valor_total: decimal,
  itens: z.array(z.object({
    id: z.number().int(),
    codigo: z.string(),
    descricao: z.string(),
    quantidade: decimal,
    valor_unitario: decimal,
    valor_total: decimal,
  })),
});
const quantidadeBr = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 });
const unitarioBr = new Intl.NumberFormat('pt-BR', {
  style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 4,
});

export function CotacaoItens({ empresa, numero, valorLista }: { empresa: string; numero: string; valorLista: number }) {
  const consulta = useQuery({
    queryKey: ['cotacao-itens', empresa, numero],
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Entre novamente para consultar os itens da cotação.');
      const params = new URLSearchParams({ cod_empresa_bi: empresa, cotacao: numero });
      const resposta = await fetch('/api/comercial/preparado/cotacoes-abertas?' + params, {
        cache: 'no-store', signal, headers: { Authorization: 'Bearer ' + session.access_token },
      });
      if (resposta.status === 404) return null;
      if (!resposta.ok) throw new Error('Não foi possível consultar os itens no RSYS.');
      const resultado = detalheSchema.safeParse(await resposta.json());
      if (!resultado.success || resultado.data.cod_empresa_bi !== empresa || resultado.data.numero_cotacao !== numero) {
        throw new Error('O RSYS retornou dados inesperados para esta cotação.');
      }
      return resultado.data;
    },
  });

  const itens = consulta.data?.itens ?? [];
  return (
    <section aria-label="Itens da cotação" className="rounded-lg border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <h3 className="text-sm font-semibold">Itens da cotação</h3>
        <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
          {consulta.data?.valor_total != null ? 'Total da cotação' : 'Valor na lista'}
          <strong className="text-sm tabular-nums text-foreground">{formatCurrency(consulta.data?.valor_total ?? valorLista)}</strong>
        </p>
      </div>
      {consulta.isPending && <LoadingState className="min-h-24" size="sm" message="Consultando itens no RSYS" />}
      {consulta.isError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
          <p>{consulta.error.message}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void consulta.refetch()}>Tentar novamente</Button>
        </div>
      )}
      {consulta.data === null && <p className="px-4 py-3 text-sm text-muted-foreground">Esta cotação não está mais disponível entre as cotações abertas.</p>}
      {consulta.data && itens.length === 0 && <p className="px-4 py-3 text-sm text-muted-foreground">O RSYS não retornou itens para esta cotação.</p>}
      {itens.length > 0 && (
        <table aria-label="Produtos da cotação" className="w-full text-left text-xs sm:text-sm">
          <thead className="bg-muted/40 text-muted-foreground">
            <tr>
              <th scope="col" className="px-2 py-2 font-medium sm:px-4">Produto</th>
              <th scope="col" className="px-1 py-2 text-right font-medium sm:px-2">Qtd.</th>
              <th scope="col" className="px-1 py-2 text-right font-medium sm:px-2">Unitário</th>
              <th scope="col" className="px-2 py-2 text-right font-medium sm:px-4">Total</th>
            </tr>
          </thead>
          <tbody>
            {itens.map(item => (
              <tr key={item.id} className="border-t border-border/70">
                <th scope="row" className="w-full break-words px-2 py-2 font-medium [overflow-wrap:anywhere] sm:px-4">
                  {item.descricao || 'Descrição indisponível'}
                  {item.codigo && <span className="block text-xs text-muted-foreground">{item.codigo}</span>}
                </th>
                <td className="whitespace-nowrap px-1 py-2 text-right tabular-nums sm:px-2">{item.quantidade === null ? '—' : quantidadeBr.format(item.quantidade)}</td>
                <td className="whitespace-nowrap px-1 py-2 text-right tabular-nums sm:px-2">{item.valor_unitario === null ? '—' : unitarioBr.format(item.valor_unitario)}</td>
                <td className="whitespace-nowrap px-2 py-2 text-right font-medium tabular-nums sm:px-4">{item.valor_total === null ? '—' : formatCurrency(item.valor_total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
