import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Maximize2, Minus, Plus, RotateCcw, X } from 'lucide-react';
import {
  geoAssetUrl, normalizeState, useMapAsset, useMunicipalityMeshes,
} from './geoMapData';
import type { BrazilMesh, Geometry, Point, WorldMesh } from './geoMapData';
import { intersects, MAX_ZOOM, MUNICIPAL_ZOOM, useGeoMapCamera } from './useGeoMapCamera';
import './GeoMap.css';

// The component is also the public entry point for consumers of the municipal catalog.
// eslint-disable-next-line react-refresh/only-export-components
export { fetchMunicipalityCatalog } from './geoMapData';
export type { MunicipalityCatalogEntry } from './geoMapData';

export type GeoMapItem = { key: string; label: string; value: number | null };
export type GeoMapProps = {
  level: 'regiao' | 'uf' | 'cidade' | 'pais';
  items: readonly GeoMapItem[];
  selected?: readonly string[];
  highlighted?: string | null;
  onHighlight?: (key: string | null) => void;
  onSelect?: (item: GeoMapItem, multi: boolean) => void;
  onDetails?: (item: GeoMapItem) => void;
  state?: string;
  metricLabel: string;
  formatValue?: (value: number) => string;
  seller?: boolean;
  coverageComplete?: boolean;
  coveredKeys?: readonly string[];
};

const TITLES: Record<GeoMapProps['level'], string> = {
  regiao: 'Mapa por região',
  uf: 'Mapa por estado',
  cidade: 'Mapa por município',
  pais: 'Mapa por país',
};
const NUMBER = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const EMPTY_KEYS: readonly string[] = [];
const SINGLE_CLICK_MS = 500;
const LEGEND = [
  ['positive', 'Positivo'],
  ['negative', 'Negativo'],
  ['zero', 'Zero'],
  ['missing', 'Sem cobertura'],
] as const;

type Tone = typeof LEGEND[number][0];
type Area = { geometry: Geometry; item: GeoMapItem | null; tone: Tone; weight: number };

function metricValue(value: number | null | undefined) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function metricTone(value: number | null): Tone {
  if (value === null) return 'missing';
  if (value === 0) return 'zero';
  return value > 0 ? 'positive' : 'negative';
}

export function GeoMap({
  level, items, selected = EMPTY_KEYS, highlighted, onHighlight, onSelect, onDetails, state,
  metricLabel, formatValue = NUMBER.format, seller = false, coverageComplete = false, coveredKeys = EMPTY_KEYS,
}: GeoMapProps) {
  const headingId = useId();
  const helpId = useId();
  const tooltipId = useId();
  const hatchId = useId();
  const [expanded, setExpanded] = useState(false);
  const [retry, setRetry] = useState(0);
  const [focused, setFocused] = useState<string | null>(null);
  const [hovered, setHovered] = useState<{ key: string; point: Point } | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>();
  const pendingClicks = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const focusedKey = useRef<string | null>(null);

  const isCity = level === 'cidade';
  const isWorld = level === 'pais';
  const uf = isCity ? normalizeState(state) : undefined;
  const scope = uf ? `cidade/${uf}` : level;
  const asset = useMapAsset<BrazilMesh | WorldMesh>(isWorld ? 'paises.json' : 'brasil.json', retry);
  const brazil = asset?.value && 'states' in asset.value ? asset.value : undefined;
  const world = asset?.value && 'features' in asset.value ? asset.value : undefined;
  const scopeState = brazil?.states.find(({ key }) => key === uf);
  const camera = useGeoMapCamera(scope, scopeState?.bounds ?? asset?.value?.bounds, expanded);
  const detail = isCity && camera.zoom >= MUNICIPAL_ZOOM;
  const selectedKeys = useMemo(() => new Set(selected), [selected]);
  const coveredAreas = useMemo(() => new Set(coveredKeys), [coveredKeys]);
  const itemsByKey = useMemo(() => new Map(items.map((item) => [item.key, item])), [items]);
  const hotKey = highlighted ?? hovered?.key ?? focused;
  const mapTitle = seller ? (isCity ? 'Clientes por cidade' : 'Clientes por UF') : TITLES[level];
  const title = scopeState ? `${mapTitle} · ${scopeState.key}` : mapTitle;

  const dataKeys = useMemo(() => {
    const keys = new Set(selectedKeys);
    if (!isCity) return keys;
    for (const item of itemsByKey.values()) {
      const value = metricValue(item.value);
      if (value !== null && value !== 0) keys.add(item.key);
    }
    return keys;
  }, [isCity, itemsByKey, selectedKeys]);
  const relevantCities = new Set(dataKeys);
  if (isCity && hotKey) relevantCities.add(hotKey);

  const cityPrefixes = new Set([...relevantCities].filter((key) => /^\d{7}$/.test(key)).map((key) => key.slice(0, 2)));
  const wantedStates = isCity && brazil ? brazil.states.filter((area) => {
    if (uf) return area.key === uf;
    if (!intersects(area.bounds, camera.view)) return false;
    return detail || cityPrefixes.has(area.code);
  }) : [];
  const meshEntries = useMunicipalityMeshes(uf ?? wantedStates.map(({ key }) => key).join(','), retry);
  const meshFailure = wantedStates.some(({ key }) => meshEntries[key]?.failed && meshEntries[key].retry === retry);
  const loading = !asset?.value || wantedStates.some(({ key }) => {
    const entry = meshEntries[key];
    return !entry?.value && (!entry?.failed || entry.retry !== retry);
  });
  const failed = asset?.failed || meshFailure;

  const overview = isWorld ? world?.features : level === 'regiao' ? brazil?.regions : brazil?.states;
  const overviewKeys = useMemo(() => new Set(overview?.map((area) => area.key)), [overview]);
  const [positiveMax, negativeMax] = useMemo(() => {
    let positive = 0;
    let negative = 0;
    for (const item of itemsByKey.values()) {
      if (isCity) {
        if (!/^\d{7}$/.test(item.key) || (scopeState && !item.key.startsWith(scopeState.code))) continue;
      } else if (!overviewKeys.has(item.key)) continue;
      const value = metricValue(item.value);
      if (value === null) continue;
      positive = Math.max(positive, value);
      negative = Math.max(negative, -value);
    }
    return [positive, negative];
  }, [isCity, itemsByKey, overviewKeys, scopeState]);

  const geometries = isCity
    ? wantedStates.flatMap(({ key }) => meshEntries[key]?.value?.features ?? [])
    : overview ?? [];
  const areas: Area[] = [];
  for (const geometry of geometries) {
    if (!intersects(geometry.bounds, camera.view)) continue;
    if (isCity && !detail && !relevantCities.has(geometry.key)) continue;
    const key = geometry.operational ? null : geometry.key;
    const source = key ? itemsByKey.get(key) : undefined;
    const value = source ? metricValue(source.value) : key && (coverageComplete || coveredAreas.has(key)) ? 0 : null;
    const label = level === 'uf' || isWorld ? geometry.label : source?.label || geometry.label;
    const item = key ? { key, label, value } : null;
    const tone = metricTone(value);
    const max = tone === 'negative' ? negativeMax : positiveMax;
    const weight = value && max ? 18 + 82 * Math.sqrt(Math.abs(value) / max) : 0;
    areas.push({ geometry, item, tone, weight });
  }
  const focusable = areas.flatMap(({ item }) => item ? [item] : []);
  const tabKey = focusable.find(({ key }) => key === focused || key === hotKey)?.key
    ?? focusable.find(({ value }) => value !== null && value !== 0)?.key
    ?? focusable[0]?.key;
  const hotArea = areas.find(({ item }) => item?.key === hotKey);
  const tooltip = hotArea?.item && dismissed !== hotArea.item.key && !camera.dragging ? hotArea.item : undefined;

  useEffect(() => {
    const clicks = pendingClicks.current;
    setHovered(null);
    setFocused(null);
    setDismissed(null);
    focusedKey.current = null;
    return () => {
      for (const timeout of clicks.values()) clearTimeout(timeout);
      clicks.clear();
      clearTimeout(leaveTimer.current);
    };
  }, [scope, expanded]);

  function changeExpanded(open: boolean) {
    if (hovered || focused) onHighlight?.(null);
    setExpanded(open);
  }

  function zoomArea(geometry: Geometry) {
    const next = isCity && !detail ? MUNICIPAL_ZOOM : camera.zoom * 2;
    camera.zoomTo(next, geometry.anchor);
  }

  function activate({ geometry, item }: Area, multi: boolean) {
    if (!item) return;
    if (isCity && (detail || seller) && onDetails) {
      onDetails(item);
    } else if (onSelect) {
      onSelect(item, multi);
    } else {
      zoomArea(geometry);
    }
  }

  function clearClick(key: string) {
    const timer = pendingClicks.current.get(key);
    if (timer !== undefined) clearTimeout(timer);
    pendingClicks.current.delete(key);
  }

  function clickArea(event: MouseEvent<SVGPathElement>, area: Area) {
    if (!area.item) return;
    const { key } = area.item;
    const multi = event.ctrlKey || event.metaKey;
    clearClick(key);
    if (isCity && (detail || seller) && onDetails) {
      event.currentTarget.focus({ preventScroll: true });
      onDetails(area.item);
      return;
    }
    if (event.detail === 0) {
      activate(area, multi);
    } else if (event.detail === 1) {
      pendingClicks.current.set(key, setTimeout(() => {
        pendingClicks.current.delete(key);
        activate(area, multi);
      }, SINGLE_CLICK_MS));
    }
  }

  function areaKeys(event: KeyboardEvent<SVGPathElement>, area: Area) {
    if (!area.item) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!event.repeat) activate(area, event.ctrlKey || event.metaKey);
      return;
    }
    const direction = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1
      : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
    if (direction) {
      event.preventDefault();
      const index = focusable.findIndex(({ key }) => key === area.item.key);
      const next = focusable[(index + direction + focusable.length) % focusable.length];
      const paths = camera.viewportElement?.querySelectorAll<SVGPathElement>('[data-geo-key]');
      Array.from(paths ?? []).find((path) => path.dataset.geoKey === next?.key)?.focus({ preventScroll: true });
    }
  }

  function mapKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && tooltip) setDismissed(tooltip.key);
    if (event.defaultPrevented) return;
    const step: Record<string, Point> = {
      ArrowLeft: [-0.17, 0], ArrowRight: [0.17, 0], ArrowUp: [0, -0.17], ArrowDown: [0, 0.17],
    };
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      const anchor = event.target === event.currentTarget ? undefined : hotArea?.geometry.anchor;
      camera.zoomTo(camera.zoom * 2, anchor);
    } else if (event.key === '-') {
      event.preventDefault();
      camera.zoomTo(camera.zoom / 2);
    } else if (step[event.key] && event.target === event.currentTarget) {
      event.preventDefault();
      camera.pan(...step[event.key]);
    }
  }

  function enterArea(event: PointerEvent<SVGPathElement>, key: string) {
    if (event.pointerType === 'touch' || camera.dragging || event.buttons > 0) return;
    clearTimeout(leaveTimer.current);
    setDismissed(null);
    setHovered({ key, point: camera.eventAnchor(event.clientX, event.clientY) });
    onHighlight?.(key);
  }

  function leaveArea() {
    clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(() => {
      setHovered(null);
      onHighlight?.(focusedKey.current);
    }, 140);
  }

  function focusArea(key: string) {
    focusedKey.current = key;
    setDismissed(null);
    setFocused(key);
    setHovered((current) => current?.key === key ? current : null);
    onHighlight?.(key);
  }

  function blurArea() {
    focusedKey.current = null;
    setFocused(null);
    onHighlight?.(hovered?.key ?? null);
  }

  const controls = (
    <>
      <button type="button" className="pgeo-map__control" disabled={!asset?.value || camera.zoom <= 1}
        aria-label="Afastar" title="Afastar" onClick={() => camera.zoomTo(camera.zoom / 2)}>
        <Minus aria-hidden="true" />
      </button>
      <output className="pgeo-map__zoom" aria-label={`Zoom ${camera.zoom}×`}>{camera.zoom}×</output>
      <button type="button" className="pgeo-map__control" disabled={!asset?.value || camera.zoom >= MAX_ZOOM}
        aria-label="Aproximar" title="Aproximar" onClick={() => camera.zoomTo(camera.zoom * 2)}>
        <Plus aria-hidden="true" />
      </button>
      <button type="button" className="pgeo-map__control" aria-label="Restaurar vista" title="Restaurar vista"
        disabled={!asset?.value} onClick={camera.reset}>
        <RotateCcw aria-hidden="true" />
      </button>
    </>
  );

  const sourceLabel = isWorld ? 'Natural Earth · Admin 0' : 'IBGE · Malha Municipal 2025 (simplificada)';
  const footer = (
    <footer className="pgeo-map__footer">
      <ul className="pgeo-map__legend" aria-label="Legenda do mapa">
        {LEGEND.map(([tone, label]) => (
          <li key={tone}><i data-tone={tone} aria-hidden="true" />{label}</li>
        ))}
      </ul>
      <a href={geoAssetUrl('PROVENIENCIA.md')} target="_blank" rel="noreferrer">{sourceLabel}</a>
    </footer>
  );

  const tooltipPoint = hotArea && (hovered?.key === hotArea.item?.key && hovered?.point
    || hotArea.geometry.anchor);
  let tooltipStyle: CSSProperties;
  let tooltipAbove = false;
  if (tooltipPoint) {
    const x = 100 * (tooltipPoint[0] - camera.view[0]) / camera.width;
    const y = 100 * (tooltipPoint[1] - camera.view[1]) / camera.height;
    tooltipStyle = { '--pgeo-tip-x': `${x}%`, '--pgeo-tip-y': `${y}%` } as CSSProperties;
    tooltipAbove = y > 42;
  }
  const help = 'Use + e − para o zoom. No quadro do mapa, as setas deslocam a vista. Nos polígonos, as setas percorrem as áreas e Enter ativa a área em foco.';
  const valueText = (item: GeoMapItem) => item.value === null ? 'Sem cobertura' : formatValue(item.value);
  const viewport = (
    <div className="pgeo-map__canvas">
      <p className="pgeo-map__assistive" id={helpId}>{help}</p>
      <div ref={camera.setViewport} tabIndex={0} role="group" aria-label="Quadro do mapa"
        className="pgeo-map__viewport" aria-describedby={helpId} data-dragging={camera.dragging || undefined}
        onPointerDown={camera.pointerDown} onPointerMove={camera.pointerMove} onPointerUp={camera.pointerEnd}
        onPointerCancel={camera.pointerEnd} onLostPointerCapture={camera.pointerEnd} onPointerLeave={camera.pointerLeave}
        onClickCapture={camera.suppressDragClick} onKeyDown={mapKeys}>
        <svg viewBox={camera.viewBox} preserveAspectRatio="none" aria-label="Áreas geográficas"
          onDoubleClick={(event) => {
            for (const key of pendingClicks.current.keys()) clearClick(key);
            camera.zoomTo(isCity && !detail ? MUNICIPAL_ZOOM : camera.zoom * 2,
              camera.eventAnchor(event.clientX, event.clientY));
          }}>
          <defs>
            <pattern id={hatchId} viewBox="0 0 8 8" width="8" height="8" patternUnits="userSpaceOnUse"
              patternTransform={`scale(${camera.unitsPerPixel})`}>
              <path d="M0 0H8V8H0Z" className="pgeo-map__hatch-base" />
              <path d="M-2 2 2 -2 M0 8 8 0 M6 10 10 6" className="pgeo-map__hatch-stripes" />
            </pattern>
          </defs>
          {isCity && (scopeState ? [scopeState] : brazil?.states ?? []).map((geometry) => (
            <path key={geometry.key} d={geometry.path} className="pgeo-map__base" aria-hidden="true" />
          ))}
          {areas.map((area, index) => {
            const { geometry, item, tone, weight } = area;
            if (!item) return <path key={geometry.key ?? geometry.label + index} d={geometry.path}
              className="pgeo-map__shape" data-tone="missing" fill={`url(#${hatchId})`} aria-hidden="true" />;
            const { key } = item;
            return (
              <path key={key} d={geometry.path} role="button" aria-label={item.label}
                aria-description={`${metricLabel} · ${valueText(item)}`}
                aria-describedby={tooltip?.key === key ? tooltipId : undefined}
                aria-pressed={onSelect || selectedKeys.has(key) ? selectedKeys.has(key) : undefined}
                tabIndex={key === tabKey ? 0 : -1} data-geo-key={key} data-tone={tone}
                data-selected={selectedKeys.has(key) || undefined} className="pgeo-map__shape"
                style={{ '--pgeo-shade': `${weight}%` } as CSSProperties}
                fill={tone === 'missing' ? `url(#${hatchId})` : undefined}
                onPointerEnter={(event) => enterArea(event, key)} onPointerLeave={leaveArea}
                onFocus={() => focusArea(key)} onBlur={blurArea}
                onKeyDown={(event) => areaKeys(event, area)}
                onClick={(event) => clickArea(event, area)}
                onDoubleClick={(event) => {
                  event.stopPropagation();
                  clearClick(key);
                  if (onDetails && (!isCity || detail || seller)) {
                    event.currentTarget.focus({ preventScroll: true });
                    onDetails(item);
                  } else {
                    zoomArea(geometry);
                  }
                }} />
            );
          })}
          {areas.map(({ geometry, item }) => item && (item.key === hotKey || selectedKeys.has(item.key)) && (
            <path key={item.key} className="pgeo-map__outline" data-highlighted={item.key === hotKey || undefined}
              d={geometry.path} aria-hidden="true" />
          ))}
        </svg>
        {tooltip && (
          <div className="pgeo-map__tooltip" id={tooltipId} role="tooltip" style={tooltipStyle}
            data-above={tooltipAbove || undefined}
            onPointerEnter={() => clearTimeout(leaveTimer.current)} onPointerLeave={leaveArea}
            onPointerDown={(event) => event.stopPropagation()}>
            {!seller && <strong>{tooltip.label}</strong>}
            <span>{metricLabel} <b>{valueText(tooltip)}</b></span>
          </div>
        )}
      </div>
      <div className="pgeo-map__status" role="status">
        {failed ? (
          <>Não foi possível carregar a malha. <button type="button" onClick={() => setRetry(retry + 1)}>Tentar novamente</button></>
        ) : loading ? 'Carregando malha geográfica…'
          : isCity && !detail ? 'Aproxime até 8× para ver todos os municípios da área.' : null}
      </div>
    </div>
  );

  return (
    <Dialog.Root open={expanded} onOpenChange={changeExpanded}>
      <section className="pgeo-map" aria-labelledby={headingId}>
        <header className="pgeo-map__header">
          <h2 id={headingId}>{title}</h2>
          <div className="pgeo-map__controls" role="group" aria-label="Controles do mapa">
            {!expanded && controls}
            <Dialog.Trigger asChild>
              <button type="button" className="pgeo-map__control" aria-label="Ampliar mapa" title="Ampliar mapa">
                <Maximize2 aria-hidden="true" />
              </button>
            </Dialog.Trigger>
          </div>
        </header>
        {expanded ? <div className="pgeo-map__canvas" aria-hidden="true" /> : viewport}
        {footer}
      </section>
      <Dialog.Portal>
        <Dialog.Overlay className="pgeo-map__backdrop" />
        <Dialog.Content className="pgeo-map pgeo-map--expanded">
          <header className="pgeo-map__header">
            <Dialog.Title>{title}</Dialog.Title>
            <div className="pgeo-map__controls" role="group" aria-label="Controles do mapa">
              {controls}
              <Dialog.Close asChild>
                <button type="button" className="pgeo-map__control" aria-label="Fechar mapa ampliado" title="Fechar mapa ampliado">
                  <X aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
          </header>
          <Dialog.Description className="pgeo-map__assistive">Vista ampliada. Pressione Escape para fechar.</Dialog.Description>
          {viewport}
          {footer}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default GeoMap;
