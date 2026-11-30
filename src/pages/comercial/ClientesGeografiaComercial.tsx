import { useState, type ReactNode } from 'react';
import { MapPin, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { ComercialDataViewport } from '@/components/comercial/compact';
import { EnterpriseDataPanel } from '@/components/enterprise';
import { GeoMap } from '@/components/comercial/geografia/GeoMap';
import { geoPeriod, geoValue } from '@/components/comercial/geografia/geografiaApi';
import { normalizeState } from '@/components/comercial/geografia/geoMapData';
import { cn } from '@/lib/utils';
import '@/components/comercial/geografia/geoTypography.css';
import './GeografiaGerencialPage.css';

export interface DistribuicaoClientesUF {
  uf: string;
  valor: number;
}

interface Props {
  estados: DistribuicaoClientesUF[];
  periodo?: { inicio: string; fim: string };
  filtros: ReactNode;
  carregando: boolean;
  erro: boolean;
  onRetryComercial: () => void;
  onRetryGeografia?: () => void;
}

export default function ClientesGeografiaComercial({
  estados, periodo, filtros, carregando, erro, onRetryComercial, onRetryGeografia,
}: Props) {
  const [destaque, setDestaque] = useState<string | null>(null);
  const [selecionado, setSelecionado] = useState<string | null>(null);
  const maior = estados.reduce((max, item) => Math.max(max, Math.abs(item.valor)), 0);
  const mapItems = estados.map(item => ({ key: item.uf, label: item.uf, value: item.valor }));

  function alternarUF(uf: string) {
    setSelecionado(atual => atual === uf ? null : uf);
  }

  return (
    <section className="geo-page" aria-label="Inteligência geográfica">
      <header className="geo-header">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <MapPin size={18} aria-hidden="true" /> Faturamento líquido por UF
        </h2>
        <div className="geo-header-actions">
          {periodo && <span className="geo-period">{geoPeriod({ start: periodo.inicio, end: periodo.fim })}</span>}
          {filtros}
        </div>
      </header>
      {onRetryGeografia && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-2 py-1">
          <p className="text-xs text-muted-foreground" role="status">
            Exibindo os dados do Comercial. A consulta fiscal detalhada está indisponível.
          </p>
          <Button type="button" variant="ghost" size="sm" className="h-8 gap-1.5" onClick={onRetryGeografia}>
            <RefreshCw size={14} aria-hidden="true" /> Atualizar consulta detalhada
          </Button>
        </div>
      )}
      {carregando ? (
        <LoadingState message="Carregando a distribuição geográfica" variant="content" className="geo-page-state" />
      ) : erro ? (
        <ErrorState title="Não foi possível carregar a distribuição por UF"
          message="A consulta de clientes do Comercial está indisponível." className="geo-page-state"
          onRetry={onRetryComercial} />
      ) : estados.length === 0 ? (
        <p className="grid flex-1 place-items-center text-sm text-muted-foreground">Nenhum cliente encontrado no período.</p>
      ) : (
        <ComercialDataViewport ariaLabel="Distribuição geográfica dos clientes" className="flex-1 p-2">
          <div className="grid min-w-0 items-start gap-2 xl:grid-cols-[minmax(0,6fr)_minmax(0,5fr)] [&_.pgeo-map__canvas]:h-[clamp(14rem,45dvh,27rem)]">
            <GeoMap level="uf" items={mapItems} metricLabel="Faturamento líquido"
              formatValue={value => geoValue(value, true)}
              selected={selecionado ? [selecionado] : []} highlighted={destaque}
              onSelect={item => alternarUF(item.key)} onHighlight={setDestaque} />
            <EnterpriseDataPanel title="Distribuição por UF" density="compact" className="commercial-chart-frame">
              <ul className="space-y-1">
                {estados.map(({ uf, valor }, index) => {
                  const podeSelecionar = !!normalizeState(uf);
                  return (
                    <li key={uf}>
                      <button type="button" disabled={!podeSelecionar} aria-pressed={podeSelecionar ? selecionado === uf : undefined}
                        onClick={() => alternarUF(uf)} onMouseEnter={() => setDestaque(uf)}
                        onMouseLeave={() => setDestaque(null)} onFocus={() => setDestaque(uf)} onBlur={() => setDestaque(null)}
                        className={cn('grid w-full grid-cols-[2ch_minmax(0,1fr)_auto] items-center gap-x-2 rounded-sm px-2 py-2 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          (destaque === uf || selecionado === uf) && 'bg-primary/10')}>
                        <span className="tabular-nums text-muted-foreground">{index + 1}</span>
                        <span className="min-w-0 truncate font-semibold">{podeSelecionar ? uf : 'UF não informada'}</span>
                        <span className={cn('font-semibold tabular-nums', valor < 0 && 'text-destructive')}>{geoValue(valor, true)}</span>
                        <span aria-hidden="true" className="col-span-2 col-start-2 mt-1 h-1 overflow-hidden rounded bg-muted">
                          <span className={cn('block h-full rounded bg-primary', valor < 0 && 'bg-destructive')}
                            style={{ width: `${maior ? Math.abs(valor) / maior * 100 : 0}%` }} />
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </EnterpriseDataPanel>
          </div>
        </ComercialDataViewport>
      )}
    </section>
  );
}
