import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { aplicarVersaoDoPortal, gravarDelta, hash, lerScripts } from './deltaPortal.mjs';

const [base, target, commit] = process.argv.slice(2);
assert(base && target && /^[a-f0-9]{40}$/.test(commit ?? ''));
const baseCommit = 'b40c54e7a7b5defa25bb30f7c09a2adf40b6ff9a';
const baseVersion = '3.0.49';
const version = '3.0.50';
const suffix = '-df5b212-1d838ca-572bce8-9884884-be89656-1bd7cda-f2fb480-45a5560-78b2603-paginacao-9c5a9c2-a6ad42d-70b0e3c-9b8efc7-ca6b13f-7fa5176-c06b211-8501283-b40c54e.js';

function substituir(source, before, after) {
  assert.equal(source.split(before).length, 2, 'Trecho publicado divergente: ' + before.slice(0, 100));
  return source.replace(before, () => after);
}

const manifest = JSON.parse(await readFile(join(base, 'app-version.json'), 'utf8'));
assert.equal(manifest.version, baseVersion);
assert.equal(manifest.commit, baseCommit);
const html = await readFile(join(base, 'index.html'), 'utf8');
assert.equal(hash(html), '59d7edbf86d47471ac0bc55994e936c98f8b494d5b6b3ad0043c2d86b56b0835');
const sources = await lerScripts(base, html);
const portalName = 'portal-CX-6ZvSu' + suffix;
const sharedName = 'cotacoesExcel-zjDzw4wJ' + suffix;
const portal = sources.get(portalName);
let shared = sources.get(sharedName);
assert.equal(hash(portal), '6d76e92568df22f7ab7ae81bc66127cfad908dd7ac76f99121cf16e1a0edb30e');
assert.equal(hash(shared), '9e33d3103d322da2b23d7ba494f825247bef22ab448aa86325433f14ab1a97e4');

const vendedor = 'e.jsxs("section",{className:"rounded-lg border border-border bg-card p-4",' +
  'children:[e.jsxs("p",{className:"flex items-center gap-1.5 text-xs text-muted-foreground",' +
  'children:[e.jsx(pe,{"aria-hidden":"true",className:"h-3.5 w-3.5"}),"Vendedor"]}),' +
  'e.jsx("p",{className:"mt-1 font-semibold",children:n.nomeVendedor||"--"})]})';
const validade = 'children:"Validade"}),e.jsx("p",{className:"mt-1 font-semibold tabular-nums",children:C(n.dataValidade)})]})';
const card = vendedor
  .replace('e.jsxs("section"', 'e.jsxs("div"')
  .replace('className:"rounded-lg border border-border bg-card p-4"',
    'className:painelItens?"min-w-0 rounded-md border border-border bg-background/50 p-3":"min-w-0 rounded-lg border border-border bg-card p-4"')
  .replace('mt-1 font-semibold', 'mt-1 break-words font-semibold');
const inicio = 'function $a({open:a,onOpenChange:t,mode:s,cotacao:n,motivos:r,painelItens}){const o=n?te(n,s):null,c=n?k(n,r):null;';
shared = substituir(shared, inicio, inicio + 'const vendedor=n?' + card + ':null;');
shared = substituir(shared, validade + ']}),' + vendedor,
  validade + ',painelItens&&vendedor]}),!painelItens&&vendedor');

await mkdir(target);
await mkdir(join(target, 'assets'));
const report = await gravarDelta({
  target, sources, html, baseCommit, commit, version, assets: new Map(),
  changed: new Map([[sharedName, shared], [portalName, aplicarVersaoDoPortal(portal, baseVersion, version)]]),
});
console.log(report.version + ' preparada. Arquivos do pacote: ' + Object.keys(report.files).length);
