import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { aplicarVersaoDoPortal, gravarDelta, hash, lerScripts } from './deltaPortal.mjs';

const baseCommit = '572bce8dcd0ae1aad0df37cbe05cfd50375f90a9';
const version = '3.0.5';
const dashboardName = 'MetasVendedoresPage-Cy3fRN5--df5b212-1d838ca-572bce8.js';
const portalName = 'portal-CX-6ZvSu-df5b212-1d838ca-572bce8.js';
const commonName = 'entrada-comum-B0fL7DoJ-572bce8.js';
const oldAdapter = 'indicadoresVendedorRsys-f96217d9766f8c93.js';

const [base, target, builtDashboardFile, styleFile, adapterFile, commit] = process.argv.slice(2);
assert(base && target && builtDashboardFile && styleFile && adapterFile && /^[0-9a-f]{40}$/.test(commit ?? ''),
  'Informe a base, o destino, o Dashboard compilado, a folha, o adaptador e o commit.');

function replaceOnce(source, fragment, replacement) {
  assert.equal(source.split(fragment).length, 2, 'Âncora divergente na publicação.');
  return source.replace(fragment, () => replacement);
}

function between(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert(first >= 0 && last > first, 'Limites divergentes do arquivo: ' + start);
  return source.slice(first, last);
}

const manifest = JSON.parse(await readFile(join(base, 'app-version.json'), 'utf8'));
assert.equal(manifest.version, '3.0.4');
assert.equal(manifest.commit, baseCommit);
const html = await readFile(join(base, 'index.html'), 'utf8');
assert.equal(hash(html), '8ad29f76ed4721f80dceb2be33f3640e14d69165bab95ab6e8e952ff227dc5a8');
const sources = await lerScripts(base, html);
for (const [name, expected] of [
  [dashboardName, '48fad99a1bc02dd44417b0fe00ad351c14caae990a146de33789718c304a4dc4'],
  [portalName, '8c5ae047dd1265beb8d1c34f1a4a0bca96585bda91ec080c017c910de7b1f481'],
  [commonName, 'c7e08b1e4649d819e3f4be512947a1b18a580a7e9ca923e80ba07103b3ee7818'],
  [oldAdapter, 'f96217d9766f8c9339abbd1322ffe0aa3c1cc648d0d74e21239619694c12a9a1'],
]) {
  const source = sources.get(name);
  assert(source, name);
  assert.equal(hash(source), expected, name);
}

const builtDashboard = await readFile(builtDashboardFile, 'utf8');
assert.equal(hash(builtDashboard), '4083b5864662a89534907f98f34318e212a4da2db98ac5a497407cce621eb8df');
// O build fornece somente o componente do card e o componente do indicador.
// Os nomes à esquerda pertencem ao build e os da direita à 3.0.4.
const card = between(builtDashboard, 'function xn({vendedor:', 'function hn(t)');
assert(card.includes('function mt({icon:') && card.includes('commercial-vendedor-dialog') && card.includes('aria-valuetext'));
const bindings = [
  ['l', 'd'], ['Fo', 'Kr'], ['g', 'u'], ['e', 'e'],
  ['Ut', 'Ra'], ['Gt', 'za'], ['ea', 'Wa'], ['Wt', 'Ia'], ['ta', 'Ya'],
  ['wa', 'ht'], ['Mt', 'ja'], ['da', 'et'], ['Ne', 've'], ['Ls', 'Ns'],
  ['sn', 'io'], ['ms', 'ns'], ['Ht', 'Ga'], ['ut', 'ca'], ['za', '$t'],
  ['xt', 'ma'], ['qt', '__cardFormatNumber'], ['Ma', 'pt'], ['dt', 'la'],
  ['eo', 'xr'], ['Yt', 'Ka'], ['Ye', 'Ke'], ['to', 'hr'], ['rn', 'lo'],
];
const getNames = index => bindings.map(binding => binding[index]).join(',');
const factory = 'function __criarCardVendedor(' + getNames(0) + '){' + card + 'return xn;}';
const currentDashboard = sources.get(dashboardName);
const previousCard = between(currentDashboard, 'function vo({vendedor:', 'function jo(a)');
const controller = between(previousCard, 'function vo({vendedor:', 'a=__indicadores.vendedor;');
assert(controller.includes('__useIndicadores(ft,__escopo,a,i,__usuarioEmpresa.usuarioId,__buscar,u,t,m);'));
const newController = 'let __CardVendedor;'+ controller +
  'const Card=__CardVendedor??=(__criarCardVendedor(' + getNames(1) + '));' +
  'return e.jsx(Card,{vendedor:__indicadores.vendedor,ranking:s,pedidos:r,devolucoes:o,' +
  'indicadoresRsys:__indicadores.indicadoresRsys,diasUteisNoMes:t,diasUteisDecorridos:m,open:i,onOpenChange:b})}';

const adapter = await readFile(adapterFile, 'utf8');
assert(adapter.includes('useIndicadoresPublicados') && adapter.includes('indicadoresRsys') && adapter.includes('dashboard-aberto-vendedor-rsys'));
const adapterName = 'indicadoresVendedorRsys-' + hash(adapter).slice(0, 16) + '.js';
let dashboard = replaceOnce(currentDashboard, previousCard, factory + newController);
dashboard = replaceOnce(dashboard, './' + oldAdapter, './' + adapterName);
dashboard = 'import{ag as __cardFormatNumber}from"./' + commonName + '";\n' + dashboard;
assert(dashboard.includes('indicadoresEscopo:c&&O==="visao-geral"'));

const oldCommon = sources.get(commonName);
let common = replaceOnce(oldCommon,
  'Sx=y.forwardRef(({className:e,children:t,...n},r)=>',
  'Sx=y.forwardRef(({className:e,children:t,closeLabel:__labelFechar="Close",...n},r)=>');
common = replaceOnce(common,
  'M.jsx(Vw,{className:"h-4 w-4"}),M.jsx("span",{className:"sr-only",children:"Close"})',
  'M.jsx(Vw,{className:"h-4 w-4"}),M.jsx("span",{className:"sr-only",children:__labelFechar})');
const portal = aplicarVersaoDoPortal(sources.get(portalName), '3.0.4', version);

const style = await readFile(styleFile, 'utf8');
assert(style.includes('.commercial-vendedor-dialog') && style.includes('.vendedor-dialog-body'));
const styleName = 'card-vendedor-' + hash(style).slice(0, 16) + '.css';
const styleLink = '<link rel="stylesheet" href="/assets/' + styleName + '" />';
await mkdir(target);
await mkdir(join(target, 'assets'));
const report = await gravarDelta({
  target, sources, html, baseCommit, commit, version,
  changed: new Map([[dashboardName, dashboard], [commonName, common], [portalName, portal]]),
  assets: new Map([[adapterName, adapter], [styleName, style]]),
  alterarHtml: markup => replaceOnce(markup, '</head>', '  ' + styleLink + '\n  </head>'),
});
console.log(version + ' preparada sobre a 3.0.4. Card, adaptador RSYS e ' + Object.keys(report.files).length + ' arquivos verificados.');
