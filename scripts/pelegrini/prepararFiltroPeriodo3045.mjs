import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { aplicarVersaoDoPortal, gravarDelta, hash, lerScripts } from './deltaPortal.mjs';

const baseCommit = 'ca6b13f2441b686bfd60cd1425f018de08ae7783';
const baseVersion = '3.0.45';
const version = '3.0.46';
const suffix = '-df5b212-1d838ca-572bce8-9884884-be89656-1bd7cda-f2fb480-45a5560-78b2603-paginacao-9c5a9c2-a6ad42d-70b0e3c-9b8efc7-ca6b13f.js';
const [base, target, commit] = process.argv.slice(2);
assert(base && target && /^[a-f0-9]{40}$/.test(commit ?? ''));

function substituir(source, before, after) {
  assert.equal(source.split(before).length, 2, 'Trecho publicado divergente: ' + before.slice(0, 100));
  return source.replace(before, () => after);
}

const manifest = JSON.parse(await readFile(join(base, 'app-version.json'), 'utf8'));
assert.equal(manifest.version, baseVersion);
assert.equal(manifest.commit, baseCommit);
const html = await readFile(join(base, 'index.html'), 'utf8');
assert.equal(hash(html), '4a640027188a49bfb61b6d7d12f88cef8381b4c26249f9b35a358e4d8d9815fa');
const sources = await lerScripts(base, html);

const portalName = 'portal-CX-6ZvSu' + suffix;
const pageName = 'VendasPerdidasPage-lehZ1Exc' + suffix;
const filtersName = 'cotacoesExcel-zjDzw4wJ' + suffix;
assert.equal(hash(sources.get(portalName)), 'd378b2dc39071c04c8f74f6f5a4e9ef7174447ef5f2b6a1a1f9d4bac8aeb9cd1');
assert.equal(hash(sources.get(pageName)), 'a82501f55c7fa4fb96672f81fdfab54fb46f259b07c25f988bd69d957a4b491e');
assert.equal(hash(sources.get(filtersName)), 'aa56dead0b753e5ac5c5122c06f17fbd130b7e1f6673443479257592bf2bb859');

const page = substituir(sources.get(pageName), 'toolbarContext:e.jsx(ke,{label:"Período de vendas perdidas"',
  'popoverPeriod:e.jsx(ke,{label:"Período de vendas perdidas"');

let filters = substituir(sources.get(filtersName), 'toolbarContext:m,toolbarActions:x}){const b=a==="abertas"',
  'popoverPeriod:periodo,toolbarContext:m,toolbarActions:x}){const [filtrosAbertos,setFiltrosAbertos]=W.useState(false),aplicarFiltros=()=>c(ra(t));const b=a==="abertas"');
filters = substituir(filters, 'e.jsxs(je,{children:[e.jsx(ve,', 'e.jsxs(je,{open:filtrosAbertos,onOpenChange:setFiltrosAbertos,children:[e.jsx(ve,');
filters = substituir(filters, 'e.jsx("div",{className:"space-y-4",children:de})',
  'e.jsxs("div",{className:"space-y-4",children:[periodo,de,periodo&&e.jsx("div",{className:"flex justify-end border-t border-border pt-3",children:e.jsx(V,{type:"button",size:"sm",disabled:l,onClick:()=>{aplicarFiltros();setFiltrosAbertos(false)},children:"Aplicar filtros"})})]})');
filters = substituir(filters, 'onClick:()=>c(ra(t)),disabled:l', 'onClick:aplicarFiltros,disabled:l');

await mkdir(target);
await mkdir(join(target, 'assets'));
const report = await gravarDelta({
  target, sources, html, baseCommit, commit, version,
  assets: new Map(),
  changed: new Map([
    [pageName, page], [filtersName, filters],
    [portalName, aplicarVersaoDoPortal(sources.get(portalName), baseVersion, version)],
  ]),
});
console.log(report.version + ' preparada. Arquivos do pacote: ' + Object.keys(report.files).length);
