import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { aplicarVersaoDoPortal, gravarDelta, hash, lerScripts } from './deltaPortal.mjs';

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
const sources = await lerScripts(base);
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
const portal = aplicarVersaoDoPortal(sources.get(PORTAL), '3.0.1', '3.0.2');
const report = await gravarDelta({
  target, sources, html, baseCommit: BASE, commit, version: '3.0.2',
  changed: new Map([[DASHBOARD, dashboard], [PORTAL, portal]]),
  assets: new Map([[adapterName, adapter]]),
});
console.log('Pacote ' + report.version + ' sobre ' + BASE + ' com ' + Object.keys(report.files).length + ' arquivos.');
