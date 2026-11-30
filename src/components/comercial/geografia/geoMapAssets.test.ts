import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const base = resolve('public/geografia');
const readMesh = async (file: string) => JSON.parse(await readFile(resolve(base, file), 'utf8'));
const stateCodes = {
  AC: '12', AL: '27', AM: '13', AP: '16', BA: '29', CE: '23', DF: '53', ES: '32', GO: '52',
  MA: '21', MG: '31', MS: '50', MT: '51', PA: '15', PB: '25', PE: '26', PI: '22', PR: '41',
  RJ: '33', RN: '24', RO: '11', RR: '14', RS: '43', SC: '42', SE: '28', SP: '35', TO: '17',
};

function verifyGeometry(feature: { path: string; bounds: number[]; anchor: number[]; label: string }) {
  const [left, top, right, bottom] = feature.bounds;
  const [x, y] = feature.anchor;
  const paths = feature.path.match(/M[^z]+z/g) ?? [];
  return paths.length > 0 && paths.join('') === feature.path
    && paths.every((path) => /^M-?[\d.]+ -?[\d.]+l(?:-?[\d.]+ -?[\d.]+ ){1,}-?[\d.]+ -?[\d.]+z$/.test(path))
    && [left, top, right, bottom, x, y].every(Number.isFinite)
    && left <= x && x <= right && top <= y && y <= bottom
    && !!feature.label && !feature.label.includes(String.fromCharCode(0));
}

describe('Acervo geográfico local', () => {
  it('inclui as cinco regiões, 27 UFs e 5.573 geocódigos do IBGE 2025 sem duplicatas', async () => {
    const brazil = await readMesh('brasil.json');
    expect(brazil.regions.map(({ key }) => key).sort()).toEqual(['Centro-Oeste', 'Nordeste', 'Norte', 'Sudeste', 'Sul']);
    expect(Object.fromEntries(brazil.states.map(({ key, code }) => [key, code]))).toEqual(stateCodes);
    expect([...brazil.regions, ...brazil.states].every(verifyGeometry)).toBe(true);
    expect((await readdir(resolve(base, 'municipios'))).sort()).toEqual(Object.keys(stateCodes).map((uf) => `${uf}.json`));

    const municipalities: string[] = [];
    const operational: string[] = [];
    for (const [uf, code] of Object.entries(stateCodes)) {
      const mesh = await readMesh(`municipios/${uf}.json`);
      expect(mesh.state).toBe(uf);
      expect(mesh.features.length).toBeGreaterThan(0);
      const codePattern = new RegExp(`^${code}\\d{5}$`);
      const invalid = mesh.features.filter((feature) => !codePattern.test(feature.key) || !verifyGeometry(feature));
      expect(invalid.map(({ key }) => key), uf).toEqual([]);
      municipalities.push(...mesh.features.map(({ key }) => key));
      operational.push(...mesh.features.filter(({ operational }) => operational).map(({ key }) => key));
    }
    expect(municipalities).toHaveLength(5573);
    expect(new Set(municipalities).size).toBe(5573);
    expect(municipalities).toEqual(expect.arrayContaining(['5300108', '2605459', '5101837']));
    expect(operational).toEqual(['4300001', '4300002']);
  }, 15000);

  it('preserva polígonos Admin 0 sem inventar códigos ISO para áreas sem correspondência', async () => {
    const { features } = await readMesh('paises.json');
    expect(features).toHaveLength(242);
    expect(features.every(verifyGeometry)).toBe(true);
    const keys = features.flatMap(({ key }) => key ? [key] : []);
    expect(keys.every((key: string) => /^[A-Z]{2}$/.test(key))).toBe(true);
    expect(keys).toEqual(expect.arrayContaining(['BR', 'AU', 'US', 'CN', 'FR', 'NO', 'ZA']));
    expect(new Set(keys).size).toBe(keys.length);
    expect(features).toContainEqual(expect.objectContaining({ label: 'Kosovo', key: null }));
  });
});
