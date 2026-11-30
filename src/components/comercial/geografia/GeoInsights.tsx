import type { ReactNode } from 'react';
import { ArrowUpRight, ArrowDownRight } from 'lucide-react';
import { Bar, CartesianGrid, ComposedChart, LabelList, Line, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts';
import { LoadingState } from '@/components/common/LoadingState';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { geoValue, type GeoItem, type GeoSeries, type GeoSummary, type Opportunity } from './geografiaApi';
const opportunityLabels: Record<Opportunity, string> = {
  semCompra: 'Não comprou no período', inativos90: 'Inativos · >90 dias', inativos180: 'Inativos · >180 dias',
};
const pct = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const axis = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });

function Panel({ title, actions, children, name }: {
  title: string; actions?: ReactNode; children: ReactNode; name: string;
}) {
  return (
    <section className={cn('geo-panel', `geo-panel--${name}`)} aria-labelledby={`geo-${name}-title`}>
      <header className="geo-panel-heading">
        <h2 id={`geo-${name}-title`}>{title}</h2>
        {actions && <div className="geo-panel-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

export function Evolution({ data, loading, failed }: { data?: GeoSeries; loading: boolean; failed: boolean }) {
  return (
    <Panel title="Evolução" name="evolucao" actions={data?.change != null && (
      <span className={cn('geo-delta', data.change >= 0 ? 'geo-positive' : 'geo-negative')}>
        {data.change >= 0 ? <ArrowUpRight size={14} aria-hidden="true" /> : <ArrowDownRight size={14} aria-hidden="true" />}
        {pct.format(data.change / 100)}
      </span>
    )}>
      {loading ? <LoadingState variant="content" message="Carregando evolução geográfica" className="geo-chart-state" /> : failed ? (
        <p role="alert" className="geo-inline-empty">A evolução do período está indisponível.</p>
      ) : !data?.points.some(point => point.current != null || point.previous != null) ? (
        <p className="geo-inline-empty">Sem movimentos com cobertura neste período.</p>
      ) : (
        <>
          <div className="geo-series-legend">
            <span><i />Período atual</span>
            <span><i />Ano anterior</span>
            {data.points.some(point => point.partial) && <span>* Período parcial</span>}
          </div>
          <div className="geo-chart-frame" aria-label="Comparação da venda líquida com o ano anterior">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={data.points.map(point => ({ ...point, tick: `${point.label}${point.partial ? '*' : ''}` }))}
                margin={{ top: 24, right: 14, bottom: 2, left: 2 }}>
                <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeDasharray="2 5" />
                <XAxis dataKey="tick" tick={{ fontSize: 10 }} minTickGap={14} tickLine={false} axisLine={false} />
                <YAxis tickFormatter={axis.format} tick={{ fontSize: 10 }} width={95} tickLine={false} axisLine={false} />
                <ChartTooltip
                  cursor={{ fill: 'hsl(var(--muted) / 0.45)', stroke: 'hsl(var(--border))' }}
                  contentStyle={{ background: 'hsl(var(--popover))', borderColor: 'hsl(var(--border))', borderRadius: 7 }}
                  itemStyle={{ color: 'hsl(var(--foreground))' }} labelStyle={{ color: 'hsl(var(--foreground))' }}
                  formatter={(value) => typeof value === 'number' ? geoValue(value, true) : 'Sem cobertura'}
                  filterNull={false}
                />
                {data.kind === 'bar' ? (
                  <Bar dataKey="previous" name="Ano anterior" fill="hsl(var(--chart-2) / 0.17)" stroke="var(--geo-previous)" strokeDasharray="3 2" radius={[2, 2, 0, 0]} isAnimationActive={false}>
                    {data.points.length === 1 && <LabelList dataKey="previous" position="top" formatter={(value: number) => geoValue(value, true)} fontSize={10} fill="hsl(var(--foreground))" />}
                  </Bar>
                ) : (
                  <Line dataKey="previous" name="Ano anterior" stroke="var(--geo-previous)" strokeDasharray="4 3" strokeWidth={2} dot={false} isAnimationActive={false} />
                )}
                {data.kind === 'bar' ? (
                  <Bar dataKey="current" name="Período atual" fill="var(--geo-current)" radius={[2, 2, 0, 0]} isAnimationActive={false}>
                    {data.points.length === 1 && <LabelList dataKey="current" position="top" formatter={(value: number) => geoValue(value, true)} fontSize={10} fill="hsl(var(--foreground))" />}
                  </Bar>
                ) : (
                  <Line dataKey="current" name="Período atual" stroke="var(--geo-current)" strokeWidth={2.4} dot={false} isAnimationActive={false} />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </Panel>
  );
}

export function Opportunities({ summary, onOpen, onDetails, note }: {
  summary: Pick<GeoSummary, 'opportunities'>; note?: ReactNode; onOpen: (category?: Opportunity) => void; onDetails: (item: GeoItem) => void;
}) {
  const counts = summary.opportunities;
  return (
    <Panel title="Oportunidades" name="oportunidades"
      actions={<Button onClick={() => onOpen()} variant="ghost" size="sm" className="h-7">Ver clientes <ArrowUpRight aria-hidden="true" /></Button>}>
      <div className="geo-opportunity-metrics">
        {(Object.keys(opportunityLabels) as Opportunity[]).map(key => (
          <button type="button" onClick={() => onOpen(key)} disabled={counts[key] == null} key={key}>
            <span>{opportunityLabels[key]}</span>
            <strong>{geoValue(counts[key])}</strong>
          </button>
        ))}
      </div>
      <div className="geo-declines">
        <h3>Localidades em queda</h3>
        {counts.declines.length === 0 && <p className="text-muted-foreground">Nenhuma queda com base comparável.</p>}
        {counts.declines.slice(0, 4).map(item => (
          <button type="button" key={item.key} onClick={() => onDetails(item)}>
            <span className="truncate">{item.label}</span>
            <span className="geo-negative">{geoValue(item.delta ?? item.value, true)}{item.percent == null ? '' : ` · ${pct.format(item.percent / 100)}`}</span>
          </button>
        ))}
      </div>
      {note && <p className="geo-panel-note mt-auto">{note}</p>}
    </Panel>
  );
}

