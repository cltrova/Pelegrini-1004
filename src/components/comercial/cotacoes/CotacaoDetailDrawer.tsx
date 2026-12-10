import { CircleAlert, Clock3, Gauge, Landmark, UserRound } from 'lucide-react';
import { cn } from '@/lib/utils';
import { EnterpriseBadge } from '@/components/enterprise/EnterpriseBadge';
import { Progress } from '@/components/ui/progress';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import type { MotivoPerdaRegistro } from '@/hooks/useMotivosPerda';
import type { CotacaoComercial, CotacaoOrigem } from '@/types/cotacoesComerciais';
import {
  calcularCotacaoPrioridade,
  consolidarMotivoPerda,
} from '@/utils/cotacoesComerciais';
import { formatCalendarDate, formatCurrency, formatInteger } from '@/utils/formatters';
import { CotacaoItens } from './CotacaoItens';

type MotivosPerdaMap = ReadonlyMap<string, Pick<MotivoPerdaRegistro, 'motivo' | 'observacao'>>;

interface CotacaoDetailDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: CotacaoOrigem;
  cotacao: CotacaoComercial | null;
  motivos: MotivosPerdaMap;
  empresaCotacao?: string | null;
}

export function CotacaoDetailDrawer({ open, onOpenChange, mode, cotacao, motivos, empresaCotacao }: CotacaoDetailDrawerProps) {
  const prioridade = cotacao ? calcularCotacaoPrioridade(cotacao, mode) : null;
  const motivo = cotacao ? consolidarMotivoPerda(cotacao, motivos) : null;
  const exibirItens = mode === 'abertas' && Boolean(empresaCotacao);
  const vendedor = cotacao && (
    <div className={cn('min-w-0 border border-border', exibirItens
      ? 'rounded-md bg-background/50 p-3'
      : 'rounded-lg bg-card p-4')}>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <UserRound aria-hidden="true" className="h-3.5 w-3.5" />
        Vendedor
      </p>
      <p className="mt-1 break-words font-semibold">{cotacao.nomeVendedor || '--'}</p>
    </div>
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className={cn('commercial-overlay w-full overflow-y-auto', exibirItens ? 'sm:max-w-2xl' : 'sm:max-w-md')}>
        {cotacao && prioridade && (
          <>
            <SheetHeader>
              <SheetTitle>Cotação {cotacao.numeroCotacao}</SheetTitle>
              <SheetDescription>{cotacao.nomeCliente || 'Cliente não informado'}</SheetDescription>
            </SheetHeader>

            <div className="mt-5 space-y-4">
              {open && mode === 'abertas' && empresaCotacao && (
                <CotacaoItens empresa={empresaCotacao} numero={cotacao.numeroCotacao} valorLista={cotacao.valor} />
              )}
              <section className="rounded-lg border border-border bg-card p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Gauge aria-hidden="true" className="h-3.5 w-3.5" />
                      Score gestor
                    </p>
                    <p className="mt-1 text-2xl font-semibold tabular-nums">{prioridade.score}/100</p>
                  </div>
                  <EnterpriseBadge tone={prioridade.nivel === 'quente' ? 'negative' : prioridade.nivel === 'atencao' ? 'warning' : 'neutral'}>
                    {prioridade.label}
                  </EnterpriseBadge>
                </div>
                <Progress value={prioridade.score} className="mt-3 h-2" />
                <p className="mt-2 text-xs text-muted-foreground">{prioridade.descricao}</p>
              </section>

              <section className="grid grid-cols-2 gap-2">
                {!exibirItens && <div className="rounded-md border border-border bg-background/50 p-3">
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Landmark aria-hidden="true" className="h-3.5 w-3.5" />
                    Valor
                  </p>
                  <p className="mt-1 font-semibold tabular-nums">{formatCurrency(cotacao.valor)}</p>
                </div>}
                <div className="rounded-md border border-border bg-background/50 p-3">
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Clock3 aria-hidden="true" className="h-3.5 w-3.5" />
                    Dias
                  </p>
                  <p className="mt-1 font-semibold tabular-nums">{formatInteger(cotacao.diasEmAberto)}</p>
                </div>
                <div className="rounded-md border border-border bg-background/50 p-3">
                  <p className="text-xs text-muted-foreground">Emissão</p>
                  <p className="mt-1 font-semibold tabular-nums">{formatCalendarDate(cotacao.dataCotacao)}</p>
                </div>
                <div className="rounded-md border border-border bg-background/50 p-3">
                  <p className="text-xs text-muted-foreground">Validade</p>
                  <p className="mt-1 font-semibold tabular-nums">{formatCalendarDate(cotacao.dataValidade)}</p>
                </div>
                {exibirItens && vendedor}
              </section>

              {!exibirItens && vendedor}

              {mode === 'perdidas' && (
                <section className="rounded-lg border border-border bg-card p-4">
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <CircleAlert aria-hidden="true" className="h-3.5 w-3.5" />
                    Motivo consolidado
                  </p>
                  <p className="mt-1 font-semibold">{motivo?.label || 'Não registrado'}</p>
                  {motivo?.observacao && <p className="mt-2 text-sm text-muted-foreground">{motivo.observacao}</p>}
                </section>
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
