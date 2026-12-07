import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const BASE = 'b478952269509ce9990e24174b874a183c540aec';
// As âncoras abaixo pertencem aos arquivos da 3.0.1 com estes SHA-256.
// Os demais módulos só recebem novos nomes quando importam um arquivo alterado.
const DASHBOARD = 'MetasVendedoresPage-Cy3fRN5-.js';
const PORTAL = 'portal-CX-6ZvSu.js';
const BASE_HASHES = {
  'index.html': '5168dd636b30d08c80bad1e543cee472c9055851560488c8a3960c3a7c98148a',
  ['assets/' + DASHBOARD]: 'f876a63e42a5c65f882bf19a2aa309a1a3360c3d2b649cb1935a1098abeaf63b',
  ['assets/' + PORTAL]: '6ec9124fcd2326c7fd1463cb6f8538ef658a9fd6e4810a622d639390bdb3e597',
};
const hash = (content) => createHash('sha256').update(content).digest('hex');
const imports = (content) => new Set(content.match(/[\w.-]+\.js\b/g) ?? []);
const [base, target, clientFile, commit] = process.argv.slice(2);
assert(base && target && clientFile && /^[0-9a-f]{40}$/.test(commit ?? ''), 'Informe a base, o destino, o cliente e o commit.');
await mkdir(target, { recursive: false });
await mkdir(join(target, 'assets'));
const read = async (path) => readFile(join(base, path), 'utf8');
const manifest = JSON.parse(await read('app-version.json'));
assert.equal(manifest.version, '3.0.1');
assert.equal(manifest.commit, BASE);
for (const [path, expected] of Object.entries(BASE_HASHES)) assert.equal(hash(await read(path)), expected, path);

function replaceOnce(content, before, after) {
  assert.equal(content.split(before).length, 2, 'Âncora divergente: ' + before);
  return content.replace(before, () => after);
}

const html = await read('index.html');
const adapter = await readFile(clientFile, 'utf8');
const adapterName = 'indicadoresVendedorRsys-' + hash(adapter).slice(0, 16) + '.js';
await writeFile(join(target, 'assets', adapterName), adapter, { flag: 'wx' });
const sources = new Map();
for (const nome of await readdir(join(base, 'assets'))) {
  if (nome.endsWith('.js')) sources.set(nome, await read('assets/' + nome));
}
const fileDashboard = sources.get(DASHBOARD);
const fetchAuthorization = fileDashboard.match(/async function Mo\(.{0,300}Authorization:("Bearer [^"]+")/u)?.[1];
assert(fetchAuthorization, 'Transporte comercial da publicação divergente.');
const dialogStart = 'function vo({vendedor:a,ranking:s,pedidos:r,devolucoes:o,diasUteisNoMes:t,diasUteisDecorridos:m,open:i,onOpenChange:b}){qa();';
let dashboard = replaceOnce(fileDashboard, dialogStart,
  dialogStart.replace('onOpenChange:b}){qa();', 'onOpenChange:b,indicadoresEscopo:__escopo}){') +
  'const __usuarioEmpresa=qa();' +
  'const __buscar=(path,signal)=>fetch(Gs(__usuarioEmpresa.empresa,path),{cache:"no-store",headers:{Authorization:' +
  fetchAuthorization + '},signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])});' +
  'const __indicadores=__useIndicadores(ft,__escopo,a,i,__usuarioEmpresa.usuarioId,__buscar,u,t,m);a=__indicadores.vendedor;'
);
dashboard = replaceOnce(dashboard, 'e.jsx(vo,{vendedor:',
  'e.jsx(vo,{indicadoresEscopo:c&&O==="visao-geral"&&Ce?{empresa:_?"10041":"1004",filial:t,periodo:se?.periodo,cliente:se?.cliente,uf:se?.uf}:null,vendedor:');
dashboard = replaceOnce(dashboard, 'label:"Meta",value:u(a.metaMensal)',
  'label:"Meta",value:__escopo?__indicadores.metaTexto:u(a.metaMensal)');
dashboard = replaceOnce(dashboard, 'label:"Em Aberto",value:u(a.valorPendente)',
  'label:"Em Aberto",value:__escopo?__indicadores.abertoTexto:u(a.valorPendente)');
dashboard = replaceOnce(dashboard, 'label:"Atingimento",value:ve(a.percentualMetaFaturado)',
  'label:"Atingimento",value:__indicadores.temMeta?ve(a.percentualMetaFaturado):"—"');
dashboard = replaceOnce(dashboard, 'children:[u(a.faturamentoMesAtual)," / ",u(a.metaMensal)]',
  'children:[u(a.faturamentoMesAtual)," / ",__escopo?__indicadores.metaTexto:u(a.metaMensal)]');
dashboard = replaceOnce(dashboard, 'label:"Meta diária",value:u(a.metaDiaria)',
  'label:"Meta diária",value:__indicadores.temMeta?u(a.metaDiaria):"—"');
dashboard = replaceOnce(dashboard, 'label:"Meta esperada hoje",value:u(a.metaEsperada)',
  'label:"Meta esperada hoje",value:__indicadores.temMeta?u(a.metaEsperada):"—"');
dashboard = replaceOnce(dashboard, 'label:"Diferença",value:u(a.diferenca)',
  'label:"Diferença",value:__indicadores.temMeta?u(a.diferenca):"—"');
dashboard = 'import{useIndicadoresPublicados as __useIndicadores}from"./' + adapterName + '";\n' + dashboard;
const oldPortal = sources.get(PORTAL);
const versionStart = oldPortal.indexOf('function Uk(){return d.jsx("p",{"aria-label":"Versão 3.0.1"');
assert(versionStart >= 0, 'Indicador de versão divergente.');
const versionEnd = oldPortal.indexOf('}', oldPortal.indexOf('children:"3.0.1"', versionStart));
assert(versionEnd > versionStart && versionEnd - versionStart < 300, 'Indicador de versão divergente.');
const oldFooter = oldPortal.slice(versionStart, versionEnd);
assert.equal(oldFooter.split('3.0.1').length, 3);
const portal = replaceOnce(oldPortal, oldFooter, oldFooter.replaceAll('3.0.1', '3.0.2'));

const changed = new Map([[DASHBOARD, dashboard], [PORTAL, portal]]);
const references = new Map([...sources].map(([name, content]) => [name, imports(content)]));
const affected = new Set(changed.keys());
for (let n = 0; ; n++) {
  const size = affected.size;
  for (const [name, dependencies] of references) {
    if ([...dependencies].some((dependency) => affected.has(dependency))) affected.add(name);
  }
  if (affected.size === size) break;
  assert(n < sources.size, 'Não foi possível resolver as dependências.');
}

const newNames = new Map([...affected].map((name) => [name, name.slice(0, -3) + '-' + commit.slice(0, 7) + '.js']));
const rewrite = (content, names) => content.replace(/[\w.-]+\.js\b/g, (name) => names.get(name) ?? name);
const originals = new Map([...newNames].map(([oldName, newName]) => [newName, oldName]));
const report = { base: BASE, commit, version: '3.0.2', files: {}, changed: [...changed.keys()] };
for (const [oldName, newName] of newNames) {
  assert(!sources.has(newName), 'Nome de arquivo já existe: ' + newName);
  const content = changed.get(oldName) ?? sources.get(oldName);
  const next = rewrite(content, newNames);
  assert.equal(rewrite(next, originals), content, 'A alteração das referências precisa ser reversível.');
  await writeFile(join(target, 'assets', newName), next, { flag: 'wx' });
  report.files['assets/' + newName] = { original: oldName, before: hash(sources.get(oldName)), after: hash(next) };
}

const nextHtml = rewrite(html, newNames);
assert.notEqual(nextHtml, html, 'O HTML não aponta para o pacote correto.');
assert.equal(rewrite(nextHtml, originals), html);
await writeFile(join(target, 'index.html'), nextHtml, { flag: 'wx' });
const nextVersion = JSON.stringify({ version: report.version, commit, baseCommit: BASE, builtAt: new Date().toISOString() }, null, 2) + '\n';
await writeFile(join(target, 'app-version.json'), nextVersion, { flag: 'wx' });
report.files['index.html'] = { before: hash(html), after: hash(nextHtml) };
report.files['app-version.json'] = { after: hash(nextVersion) };
report.files['assets/' + adapterName] = { after: hash(adapter) };
await writeFile(join(target, 'verificacao.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log('Pacote ' + report.version + ' sobre ' + BASE + ' com ' + Object.keys(report.files).length + ' arquivos.');
