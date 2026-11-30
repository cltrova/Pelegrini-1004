import { useEffect, useState } from 'react';

export type Point = readonly [x: number, y: number];
export type Bounds = readonly [west: number, top: number, east: number, bottom: number];
export type Geometry = {
  key: string | null;
  label: string;
  path: string;
  bounds: Bounds;
  anchor: Point;
  operational?: boolean;
};

type StateGeometry = Geometry & { key: string; code: string; region: string };
export type BrazilMesh = { bounds: Bounds; regions: Geometry[]; states: StateGeometry[] };
export type WorldMesh = { bounds: Bounds; features: Geometry[] };
type MunicipalityMesh = { state: string; features: (Geometry & { key: string })[] };
export type MunicipalityCatalogEntry = Readonly<{ key: string; label: string }>;

const states = new Set([
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
  'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
]);
const assets = new Map<string, Promise<unknown>>();

export function normalizeState(state?: string) {
  const code = state?.trim().toUpperCase();
  return code && states.has(code) ? code : undefined;
}

export function geoAssetUrl(path: string) {
  return `${import.meta.env.BASE_URL}geografia/${path}`;
}

function localAsset<T>(path: string): Promise<T> {
  const cached = assets.get(path);
  if (cached) return cached as Promise<T>;

  const load: Promise<unknown> = fetch(geoAssetUrl(path))
    .then((response) => {
      if (!response.ok) throw new Error(`Malha indisponível (${response.status})`);
      return response.json();
    })
    .catch((error: unknown) => {
      assets.delete(path);
      throw error;
    });
  assets.set(path, load);
  return load as Promise<T>;
}

function municipalMesh(uf: string) {
  return localAsset<MunicipalityMesh>(`municipios/${uf}.json`);
}

export async function fetchMunicipalityCatalog(state: string): Promise<readonly MunicipalityCatalogEntry[]> {
  const code = normalizeState(state);
  if (!code) return [];

  const { features } = await municipalMesh(code);
  return features.filter((feature) => !feature.operational).map(({ key, label }) => ({ key, label }));
}

type AssetResult<T> = { value?: T; failed?: boolean };

export function useMapAsset<T>(path: string, retry: number) {
  const [result, setResult] = useState<{ path: string; retry: number; data: AssetResult<T> }>();
  useEffect(() => {
    let current = true;
    localAsset<T>(path).then(
      (value) => { if (current) setResult({ path, retry, data: { value } }); },
      () => { if (current) setResult({ path, retry, data: { failed: true } }); },
    );
    return () => { current = false; };
  }, [path, retry]);
  return result?.path === path && result.retry === retry ? result.data : undefined;
}

export function useMunicipalityMeshes(stateKeys: string, retry: number) {
  const [entries, setEntries] = useState<Record<string, AssetResult<MunicipalityMesh> & { retry: number }>>({});
  useEffect(() => {
    if (!stateKeys) return;
    let current = true;
    for (const uf of stateKeys.split(',')) {
      municipalMesh(uf).then(
        (value) => {
          if (current) setEntries((previous) => previous[uf]?.value === value
            ? previous
            : { ...previous, [uf]: { value, retry } });
        },
        () => { if (current) setEntries((previous) => ({ ...previous, [uf]: { failed: true, retry } })); },
      );
    }
    return () => { current = false; };
  }, [stateKeys, retry]);

  return entries;
}
