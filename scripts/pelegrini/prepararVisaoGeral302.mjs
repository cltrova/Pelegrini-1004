import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { aplicarVersaoDoPortal, gravarDelta, hash, lerScripts } from './deltaPortal.mjs';

const baseCommit = 'df5b212cfaedc8767ad13e3241827d4ca493db42';
const portalName = 'portal-CX-6ZvSu-df5b212.js';
const dashboardName = 'MetasVendedoresPage-Cy3fRN5--df5b212.js';
const [base, target, stylesheet, commit] = process.argv.slice(2);
assert(base && target && stylesheet && /^[0-9a-f]{40}$/.test(commit ?? ''), 'Informe a base, o destino, a folha e o commit.');
const read = (path) => readFile(join(base, path), 'utf8');
const manifest = JSON.parse(await read('app-version.json'));
assert.equal(manifest.version, '3.0.2');
assert.equal(manifest.commit, baseCommit);
const html = await read('index.html');
assert.equal(hash(html), '3395a8d674b0c3274b565442f8484516abd746497d57a6ba4c94119fcb18ac2c');
assert.equal(html.split('</head>').length, 2);

const sources = await lerScripts(base);
const portal = sources.get(portalName);
const dashboard = sources.get(dashboardName);
assert.equal(hash(portal), '4d3160563053f1384f9e24294c95eb4846bf2f27abdbe9811748e854a56a1d97');
assert.equal(hash(dashboard), '3a7a7a280d3346435cf07453f7b08dbf14dadf191415a4bbe6c35f42e392eb80');
assert(dashboard.includes('__indicadores.metaTexto') && dashboard.includes('__indicadores.abertoTexto'));

const css = await readFile(stylesheet, 'utf8');
assert(css.includes('.dashboard-overview-viewport[data-state=') && css.includes('--glass-ui-lens:'));
const cssName = 'visao-geral-' + hash(css).slice(0, 16) + '.css';
const styleLink = '<link rel="stylesheet" href="/assets/' + cssName + '" />';
await mkdir(target);
await mkdir(join(target, 'assets'));
const result = await gravarDelta({
  target, sources, html, baseCommit, commit, version: '3.0.3',
  changed: new Map([[portalName, aplicarVersaoDoPortal(portal, '3.0.2', '3.0.3')]]),
  assets: new Map([[cssName, css]]),
  alterarHtml: content => content.replace('</head>', '  ' + styleLink + '\n  </head>'),
});
assert(result.changed.length === 1 && result.changed[0] === portalName);
console.log('Visão geral preparada sobre a 3.0.2. Somente a folha e o indicador de versão foram alterados.');
