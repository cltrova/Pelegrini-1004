import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import type { Plugin } from 'vite';

const baseline = JSON.parse(readFileSync(new URL('../release-version.json', import.meta.url), 'utf8'));
const origins = ['https://pelegrini.t2a.ia.br', 'https://www.pelegrini.t2a.ia.br'];

function versionParts(version: string): number[] {
  if (!/^[1-9]\d*\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version)) {
    throw new Error(`Versao invalida: ${version}.`);
  }
  const parts = version.split('.').map(Number);
  if (!parts.every(Number.isSafeInteger)) throw new Error('Versao fora do limite numerico.');
  return parts;
}

function compareVersions(left: string, right: string): number {
  const a = versionParts(left);
  const b = versionParts(right);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function nextVersion(version: string): string {
  const [major, minor, patch] = versionParts(version);
  // Publicações que já ultrapassaram o limite histórico continuam a sequência publicada.
  if (patch !== 15 || minor > 15) return `${major}.${minor}.${patch + 1}`;
  if (minor === 15) return `${major + 1}.0.0`;
  return `${major}.${minor + 1}.0`;
}

async function publishedVersion(origin: string): Promise<string | null> {
  const response = await fetch(`${origin}/app-version.json?build=${Date.now()}`, {
    headers: { 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(15000),
  });
  const body = await response.text();
  // A primeira entrega ainda nao tem manifesto; o roteamento SPA pode devolver HTML.
  if (response.status === 404 || (response.ok && body.trimStart().startsWith('<'))) return null;
  if (!response.ok) throw new Error(`${origin}: HTTP ${response.status}`);
  const manifest = JSON.parse(body);
  versionParts(manifest.version);
  return manifest.version;
}

export async function releaseVersionConfig(productionBuild: boolean) {
  let version = baseline.version as string;
  if (productionBuild) {
    const results = await Promise.allSettled(origins.map(publishedVersion));
    const versions = results.flatMap((result) =>
      result.status === 'fulfilled' && result.value ? [result.value] : [],
    );
    if (versions.length) {
      const next = nextVersion(versions.sort(compareVersions).at(-1)!);
      if (compareVersions(next, version) > 0) version = next;
    } else if (results.some((result) => result.status === 'rejected')) {
      throw new Error('Nao foi possivel consultar a versao publicada. Build interrompido para evitar repetir ou retroceder a versao.');
    }
  }

  let commit: string | null = null;
  try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* Builds de arquivo sem Git. */ }
  const manifest = { version, commit, builtAt: new Date().toISOString() };
  const plugin: Plugin = {
    name: 'pelegrini-release-version',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'app-version.json', source: JSON.stringify(manifest, null, 2) + '\n' });
    },
  };
  console.log(`Pelegrini ${version}`);
  return { define: { __APP_VERSION__: JSON.stringify(version) }, plugin };
}
