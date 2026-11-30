import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Download, ExternalLink, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { geoCountryLabel, geoValue, normalizedGeoText, type GeoItem, type GeoLevel, type GeoSummary } from './geografiaApi';

interface GeoRankingProps {
  level: GeoLevel;
  monetary: boolean;
  locations: GeoItem[];
  neverBilled?: GeoSummary['neverBilled'];
  canConfirmZeroBuyers?: boolean;
  selected: readonly string[];
  active: string | null;
  onActive: (key: string | null) => void;
  onSelect: (item: GeoItem, merge: boolean) => void;
  onDetails: (item: GeoItem) => void;
}

export function GeoRanking({
  level, monetary, locations, neverBilled = [], canConfirmZeroBuyers = false, selected,
  active, onActive, onSelect, onDetails,
}: GeoRankingProps) {
  const [sort, setSort] = useState<'maiores' | 'nunca'>('maiores');
  const [search, setSearch] = useState('');
  const pendingClicks = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const clicks = pendingClicks.current;
    return () => { clicks.forEach(clearTimeout); clicks.clear(); };
  }, []);
  const never = level === 'cidade' && sort === 'nunca';
  const source = never ? neverBilled : locations;
  const term = normalizedGeoText(search);
  const rows = source.map((item, index) => ({
    item: level === 'pais' ? { ...item, label: geoCountryLabel(item.label) } : item, index,
  })).filter(({ item }) =>
    !term || normalizedGeoText(`${item.label} ${item.uf ?? ''} ${item.ibge ?? ''}`).includes(term));
  const max = source.reduce((value, item) => Math.max(value, Math.abs(item.value ?? 0)), 0);

  function cancelClick(key: string) {
    clearTimeout(pendingClicks.current.get(key));
    pendingClicks.current.delete(key);
  }

  function select(event: MouseEvent<HTMLButtonElement>, item: GeoItem) {
    cancelClick(item.key);
    const merge = event.ctrlKey || event.metaKey;
    if (event.detail === 0) onSelect(item, merge);
    if (event.detail === 1) {
      pendingClicks.current.set(item.key, setTimeout(() => {
        pendingClicks.current.delete(item.key);
        onSelect(item, merge);
      }, 500));
    }
  }

  async function exportCities() {
    try {
      const XLSX = await import('xlsx');
      const sheet = XLSX.utils.json_to_sheet(rows.map(({ item }) => ({
        Cidade: item.label.replace(/\s*[·–—-]\s*[A-Z]{2}$/, ''), UF: item.uf, 'Código IBGE': item.ibge,
      })));
      const file = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(file, sheet, 'Municípios');
      XLSX.writeFile(file, 'municipios-sem-compradores.xlsx');
    } catch {
      toast.error('Não foi possível baixar a lista de municípios.');
    }
  }

  return (
    <section className="geo-panel geo-panel--ranking" aria-label="Ranking">
      <div className="geo-panel-heading">
        <h2>Ranking</h2>
        {level === 'cidade' && (
          <div className="geo-segment" role="group" aria-label="Tipo de ranking municipal">
            <button type="button" onClick={() => setSort('maiores')} aria-pressed={!never}>Maiores</button>
            <button type="button" onClick={() => setSort('nunca')} aria-pressed={never}>Nunca faturaram</button>
          </div>
        )}
      </div>
      {level === 'cidade' && (
        <div className="geo-ranking-tools">
          <label className="geo-search">
            <Search size={15} aria-hidden="true" />
            <Input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar cidade ou UF" aria-label="Buscar cidade no ranking" />
          </label>
          {never && (
            <Button type="button" variant="outline" size="icon" className="h-9 w-9 shrink-0"
              aria-label="Baixar municípios em XLSX" title="Baixar municípios em XLSX"
              disabled={!rows.length} onClick={() => void exportCities()}>
              <Download aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
      {never && (canConfirmZeroBuyers || neverBilled.length > 0) && (
        <p className="geo-panel-note">Municípios com zero compradores e cobertura fiscal no recorte.</p>
      )}
      <div className="geo-ranking-list" role="region" tabIndex={0} aria-label="Localidades do ranking">
        {rows.length === 0 && (
          <p className="geo-inline-empty">
            {never && !canConfirmZeroBuyers && !neverBilled.length
              ? 'O RSYS ainda não confirmou a cobertura fiscal deste recorte.' : term ? 'Nenhum resultado para esta busca.'
              : 'Nenhuma localidade neste recorte.'}
          </p>
        )}
        {rows.map(({ item, index }) => (
          <div
            key={item.key}
            data-selected={selected.includes(item.key) || undefined}
            className={cn('geo-ranked-row', (item.key === active || selected.includes(item.key)) && 'geo-ranked-row--active')}
            onMouseEnter={() => onActive(item.key)} onMouseLeave={() => onActive(null)}
            onFocus={() => onActive(item.key)} onBlur={() => onActive(null)}
          >
            <button
              type="button" className="geo-rank-select" aria-pressed={selected.includes(item.key)}
              onClick={event => select(event, item)}
              onDoubleClick={() => { cancelClick(item.key); onDetails(item); }}
              onKeyDown={event => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                if (event.repeat) return;
                cancelClick(item.key);
                if (event.shiftKey) onDetails(item);
                else onSelect(item, event.ctrlKey || event.metaKey);
              }}
            >
              <span className="geo-rank-position">{index + 1}</span>
              <span className="geo-rank-name" title={item.label}>{item.label}{level === 'cidade' && item.uf && (
                <span className="geo-rank-uf"> · {item.uf}</span>
              )}</span>
              <span className={cn('geo-rank-value', (item.value ?? 0) < 0 && 'geo-negative')}>
                {geoValue(item.value, !never && monetary)}
              </span>
              <span className="geo-rank-track" aria-hidden="true">
                <span className={cn('geo-rank-fill', (item.value ?? 0) < 0 && 'geo-rank-fill--negative')}
                  style={{ width: `${max ? Math.abs(item.value ?? 0) * 100 / max : 0}%` }} />
              </span>
            </button>
            <button type="button" className="geo-row-detail" aria-label={`Abrir detalhes de ${item.label}`} onClick={() => onDetails(item)}>
              <ExternalLink size={14} aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
