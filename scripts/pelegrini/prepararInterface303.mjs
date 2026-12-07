import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { aplicarVersaoDoPortal, gravarDelta, hash, lerScripts } from './deltaPortal.mjs';

const baseCommit = '1d838caba30b84ada3da09815c743d523c7aa88e';
const version = '3.0.4';
const [base, reference, target, commit] = process.argv.slice(2);
assert(base && reference && target && /^[0-9a-f]{40}$/.test(commit ?? ''), 'Informe a base, a referência, o destino e o commit.');

async function checked(dir, path, expected) {
  const content = await readFile(join(dir, path), 'utf8');
  assert.equal(hash(content), expected, path);
  return content;
}

function replaceOnce(source, fragment, replacement) {
  assert.equal(source.split(fragment).length, 2, fragment);
  return source.replace(fragment, () => replacement);
}

function between(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert(first >= 0 && last > first, start);
  return source.slice(first, last);
}

const manifest = JSON.parse(await readFile(join(base, 'app-version.json'), 'utf8'));
assert.equal(manifest.version, '3.0.3');
assert.equal(manifest.commit, baseCommit);
const html = await checked(base, 'index.html', '3db18600399868a079b398a087bccebf569ef2122de4e902871609d548751a8b');
const referenceManifest = JSON.parse(await readFile(join(reference, 'app-version.json'), 'utf8'));
assert.equal(referenceManifest.version, '2.15.8');
assert(referenceManifest.commit.startsWith('8e7e71e2'));

const allScripts = await lerScripts(base);
const sources = new Map();
const pending = [...(html.match(/[\w.-]+\.js\b/g) ?? [])];
for (const name of pending) {
  if (sources.has(name) || !allScripts.has(name)) continue;
  const source = allScripts.get(name);
  sources.set(name, source);
  pending.push(...(source.match(/[\w.-]+\.js\b/g) ?? []));
}

const changed = new Map();
function patchScript(name, expected, transform) {
  const source = sources.get(name);
  assert(source, name + ' precisa estar ativo na publicação.');
  assert.equal(hash(source), expected, name);
  const result = transform(source);
  assert.notEqual(result, source, name);
  changed.set(name, result);
}

const oldPortal = await checked(reference, 'assets/portal-CAwFxZRP.js', '3d6ae3cf294ae297b913d716ac3ce9af807b4eab3caf6c5186a09152ee22d7f4');
const oldLogo = between(oldPortal, 'function Wg(', 'const jR=');
const oldWordmark = between(oldPortal, 'const jR=', 'const NR=') + between(oldPortal, 'function Lh(', 'function IR(');
const names = {
  Wg: '$g',
  Lh: 'yh',
  Tn: 'wn',
  jR: 'pelegriniVisualWordmarkCuts',
  OR: 'pelegriniVisualWordmarkReveal',
  Mc: 'pelegriniVisualTransmissionSymbol',
  zg: 'pelegriniVisualTransmissionWordmark',
};
const useCurrentBindings = source => source.replace(/\b(Wg|Lh|Tn|jR|OR|Mc|zg)\b/g, name => names[name]);
patchScript('portal-CX-6ZvSu-df5b212-1d838ca.js', '840fc1f894e73d4cd9d2bd53e905328b77889c88220af41fe1f89287b4824053', current => {
  const logoBindings =
    'const pelegriniVisualTransmissionSymbol="/brand/home/transmissao-transparent.png",' +
    'pelegriniVisualTransmissionWordmark="/brand/sidebar/transmissao-wordmark.png";';
  let result = aplicarVersaoDoPortal(current, '3.0.3', version);
  result = replaceOnce(result, between(result, 'function $g(', 'const eR='), logoBindings + useCurrentBindings(oldLogo));
  result = replaceOnce(result, between(result, 'function yh(', 'function tR('), useCurrentBindings(oldWordmark));
  const rotor = 'd.jsx("span",{className:"pelegrini-modules-rotor"})';
  result = replaceOnce(result, rotor, 'd.jsx("span",{className:"pelegrini-modules-rotor-motion",children:' + rotor + '})');
  result = replaceOnce(result, 'd.jsx(yh,{branch:T,fullWhite:!0,className:"pelegrini-modules-signature"})',
    'd.jsx(yh,{branch:T,fullWhite:!0,reveal:!0,className:"pelegrini-modules-signature"})');
  assert.equal(result.split('"pelegrini-modules-control"').length, 3);
  result = result.replaceAll('"pelegrini-modules-control"', '"pelegrini-modules-control pelegrini-glass"');
  for (const classes of [
    'pelegrini-modules-control pelegrini-modules-theme',
    'pelegrini-modules-control pelegrini-modules-branch',
    'pelegrini-home-module-card',
  ]) {
    result = replaceOnce(result, JSON.stringify(classes), JSON.stringify(classes + ' pelegrini-glass'));
  }
  return replaceOnce(result, '"pelegrini-login-submit h-11 w-full gap-2"', '"pelegrini-login-submit pelegrini-glass h-11 w-full gap-2"');
});

patchScript('entrada-comum-B0fL7DoJ.js', '520d8bc75b283302d142933bde066aa48b64dd89df753b4cbb98850e34aef83f', source => {
  let result = source;
  for (const [variant, firstClass] of [
    ['default', 'bg-primary'],
    ['destructive', 'bg-destructive'],
    ['outline', 'border border-input bg-transparent'],
    ['secondary', 'bg-secondary'],
    ['ghost', 'hover:bg-primary/10'],
  ]) {
    const anchor = variant + ':"' + firstClass + ' ';
    const prefix = variant === 'ghost' ? 'pelegrini-glass-quiet' : 'pelegrini-glass-control';
    result = replaceOnce(result, anchor, variant + ':"' + prefix + ' ' + firstClass + ' ');
  }
  return replaceOnce(result, 'className:te("flex h-10 w-full rounded-md border border-input bg-background',
    'className:te("pelegrini-glass-field flex h-10 w-full rounded-md border border-input bg-background');
});
patchScript('textarea-BJzvNOZ0.js', '1b6a865d9ecc033056d95d1fce0d382d79f9f97a6e822c37e557dfaab0fc46fc', source =>
  replaceOnce(source, 'className:t("flex min-h-[80px]', 'className:t("pelegrini-glass-field flex min-h-[80px]'));
patchScript('ConfiguracoesPage-BruZ4LLT-df5b212-1d838ca.js', 'ef8281993a6d9fee8643d0a88a5ba10b2506dbfd8d47832cbe51cfd39529d798', source =>
  replaceOnce(source, 'moduleKey:"financeiro",children:', 'moduleKey:"financeiro",className:"pelegrini-settings-surface",children:'));
patchScript('MetasVendedoresPage-Cy3fRN5--df5b212-1d838ca.js', '318145e7bdac7673c4334b37b432cb3cc3fc77fda469add97942fedc0a39784b', source => {
  assert(source.includes('__indicadores.metaTexto') && source.includes('__indicadores.abertoTexto'));
  return replaceOnce(source, 'dashboard-tab-actions flex shrink-0', 'dashboard-tab-actions flex min-h-9 min-w-9 shrink-0');
});

const toReplace = new Map();
const assets = new Map();
function addStyle(currentName, prefix, css) {
  const nextName = 'interface-' + prefix + '-' + hash(css).slice(0, 16) + '.css';
  toReplace.set(currentName, nextName);
  assets.set(nextName, css);
}

const liveGlobalName = 'index-BXpHXhol.css';
const currentCss = await checked(base, 'assets/' + liveGlobalName, '5adbbadd4c1f1aec86f353624297b1f9b25cfaef17005bf9157b0ed4be9b4b13');
const oldCss = await checked(reference, 'assets/index-CWsMbTxp.css', 'b9f4ed9a1c3a6040430f8427613ba400da9e070a4752fbff4cb45c3b53686da6');
// Utilitários acrescentados para telas recentes que continuam com os componentes atuais.
const utilities = [
  /\.shrink\{flex-shrink:1\}/,
  /\.group:hover \.group-hover\\:-translate-x-0\\\.5\{[^}]+\}/,
  /\.sm\\:max-w-\\\[19rem\\\]\{max-width:19rem\}/,
];
const [shrink, translate, width] = utilities.map(pattern => {
  const rule = currentCss.match(pattern)?.[0];
  assert(rule, String(pattern));
  return rule;
});
addStyle(liveGlobalName, 'global', [oldCss, shrink, translate, '@media (min-width: 640px){' + width + '}', ''].join('\n'));
addStyle('PelegriniModules-CyYCjkxp.css', 'modulos',
  await checked(reference, 'assets/PelegriniModules-BD11kOdo.css', '673d05df3f03e3d70d90b4cbc1ffb32f3008bf362f4f1310dbfa2f2241617cce'));
addStyle('MetasVendedoresPage-CM3SQc6q.css', 'dashboard',
  await checked(reference, 'assets/MetasVendedoresPage-LFIjH4mH.css', '56b93a07247b9fe9fe1972ed9e8083e9dde92ea8b62fb8339ebf362001a43f48'));

const adapter = await readFile(join(base, 'assets/indicadoresVendedorRsys-f96217d9766f8c93.js'));
assert.equal(hash(adapter), 'f96217d9766f8c9339abbd1322ffe0aa3c1cc648d0d74e21239619694c12a9a1');

await mkdir(target);
await mkdir(join(target, 'assets'));
const report = await gravarDelta({
  target, sources, changed, assets, html, cssNames: toReplace, baseCommit, commit, version,
  alterarHtml: content => replaceOnce(content, '<link rel="stylesheet" href="/assets/visao-geral-92c0cf474463b3ef.css" />', ''),
});
for (const name of assets.keys()) {
  assert(Object.hasOwn(report.files, 'assets/' + name), name);
}
console.log(version + ' preparada em cima da 3.0.3. Aparência restaurada da 2.15.8.');
