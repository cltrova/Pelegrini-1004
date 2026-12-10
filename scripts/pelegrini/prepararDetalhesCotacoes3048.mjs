import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { aplicarVersaoDoPortal, gravarDelta, hash, lerScripts } from './deltaPortal.mjs';

const [base, target, helperPath, commit] = process.argv.slice(2);
if (base === '--compilar') {
  const { build } = await import('esbuild');
  const source = new URL('../../src/components/comercial/cotacoes/CotacaoItens.tsx', import.meta.url);
  const code = (await readFile(source, 'utf8')).replace(
    /^import [^\n]+ from '(?:@tanstack\/react-query|@\/[^']+)';\r?$/gm, '',
  );
  const result = await build({
    stdin: { contents: code, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, write: false, minify: true, format: 'iife', globalName: '__cotacaoItensCompilado',
    jsxFactory: 'c.createElement', jsxFragment: 'c.Fragment',
  });
  await writeFile(target, result.outputFiles[0].text);
} else {
  assert(base && target && helperPath && /^[a-f0-9]{40}$/.test(commit ?? ''));
  await preparar();
}

function substituir(source, before, after) {
  assert.equal(source.split(before).length, 2, 'Trecho publicado divergente: ' + before.slice(0, 100));
  return source.replace(before, () => after);
}

async function preparar() {
  const baseCommit = '8501283d1e2536db4851ca175c5a1646a52db960';
  const baseVersion = '3.0.48';
  const version = '3.0.49';
  const suffix = '-df5b212-1d838ca-572bce8-9884884-be89656-1bd7cda-f2fb480-45a5560-78b2603-paginacao-9c5a9c2-a6ad42d-70b0e3c-9b8efc7-ca6b13f-7fa5176-c06b211-8501283.js';
  const manifest = JSON.parse(await readFile(join(base, 'app-version.json'), 'utf8'));
  assert.equal(manifest.version, baseVersion);
  assert.equal(manifest.commit, baseCommit);
  const html = await readFile(join(base, 'index.html'), 'utf8');
  assert.equal(hash(html), '482181f58fbd948276598fed1c5dcef6e703a8934febb0d3ad8939f14e914206');
  const sources = await lerScripts(base, html);
  const portalName = 'portal-CX-6ZvSu' + suffix;
  const pageName = 'CotacoesAbertasPage-CnxDbXFd' + suffix;
  const sharedName = 'cotacoesExcel-zjDzw4wJ' + suffix;
  const portal = sources.get(portalName);
  let page = sources.get(pageName);
  let shared = sources.get(sharedName);
  assert.equal(hash(portal), 'b68d0921107cbfc68f25faf6663ca701ee7bf495166f42d64ab866d74f3fa5a0');
  assert.equal(hash(page), 'dcea212b32b98f78e733db82bb3274d2d9f9acae00e6424bfd03b9828661f401');
  assert.equal(hash(shared), 'd5c554dbe4d66ceaeb79548a938b0e42234b760dcb6ec629b4a71bf760d9e055');

  const ui = await readFile(helperPath, 'utf8');
  assert(ui.includes('cotacao-itens') && ui.includes('c.createElement(') && ui.includes('/api/comercial/preparado/cotacoes-abertas?'));
  page = substituir(page, 'const K=50,Te=new Map;',
    'const __cotacaoItens = (() => {\n' +
    'const useQuery = be, LoadingState = ie, Button = y, formatCurrency = je;\n' +
    'const supabase = {get auth(){return Se.auth;}};\n' +
    ui + '\nreturn __cotacaoItensCompilado.CotacaoItens;\n})();\nconst K=50,Te=new Map;');
  page = substituir(page, 'mode:"abertas",cotacao:U,motivos:W}',
    'mode:"abertas",cotacao:U,motivos:W,painelItens:U&&t?e.jsx(__cotacaoItens,{empresa:t,numero:U.numeroCotacao,valorLista:U.valor}):null}');

  const numberButton = 'u&&r?e.jsx(V,{type:"button",variant:"link",className:"h-auto p-0 font-semibold tabular-nums",' +
    '"aria-label":"Abrir cotação "+d.numeroCotacao,onClick:()=>r(d),children:';
  shared = substituir(shared, 'className:"px-3 py-2 font-semibold tabular-nums",children:d.numeroCotacao}',
    'className:"px-3 py-2 font-semibold tabular-nums",children:' + numberButton + 'd.numeroCotacao}):d.numeroCotacao}');
  shared = substituir(shared, 'e.jsxs("p",{className:"font-semibold tabular-nums",children:["Cotacao ",d.numeroCotacao]})',
    'e.jsx("p",{className:"font-semibold tabular-nums",children:' + numberButton +
    '"Cotação "+d.numeroCotacao}):"Cotacao "+d.numeroCotacao})');
  shared = substituir(shared, 'function $a({open:a,onOpenChange:t,mode:s,cotacao:n,motivos:r})',
    'function $a({open:a,onOpenChange:t,mode:s,cotacao:n,motivos:r,painelItens})');
  shared = substituir(shared, 'className:"commercial-overlay w-full overflow-y-auto sm:max-w-md"',
    'className:painelItens?"commercial-overlay w-full overflow-y-auto sm:max-w-2xl":"commercial-overlay w-full overflow-y-auto sm:max-w-md"');
  shared = substituir(shared, 'className:"mt-5 space-y-4",children:[e.jsxs("section"',
    'className:"mt-5 space-y-4",children:[painelItens,e.jsxs("section"');
  const totalNaGrade = 'className:"grid grid-cols-2 gap-2",children:[e.jsxs("div",' +
    '{className:"rounded-md border border-border bg-background/50 p-3",children:[e.jsxs("p",' +
    '{className:"flex items-center gap-1.5 text-xs text-muted-foreground",children:[e.jsx(be,';
  shared = substituir(shared, totalNaGrade, totalNaGrade.replace('children:[e.jsxs("div"', 'children:[!painelItens&&e.jsxs("div"'));

  await mkdir(target);
  await mkdir(join(target, 'assets'));
  const report = await gravarDelta({
    target, sources, html, baseCommit, commit, version, assets: new Map(),
    changed: new Map([[pageName, page], [sharedName, shared], [portalName, aplicarVersaoDoPortal(portal, baseVersion, version)]]),
  });
  console.log(report.version + ' preparada. Arquivos do pacote: ' + Object.keys(report.files).length);
}
