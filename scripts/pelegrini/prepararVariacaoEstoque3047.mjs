import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { aplicarVersaoDoPortal, gravarDelta, hash, lerScripts } from './deltaPortal.mjs';

const baseCommit = 'c06b2111d0e95e7f9ffcee035302942e242c5a0d';
const baseVersion = '3.0.47';
const version = '3.0.48';
const suffix = '-df5b212-1d838ca-572bce8-9884884-be89656-1bd7cda-f2fb480-45a5560-78b2603-paginacao-9c5a9c2-a6ad42d-70b0e3c-9b8efc7-ca6b13f-7fa5176-c06b211.js';
const [base, target, helperPath, commit] = process.argv.slice(2);
assert(base && target && helperPath && /^[a-f0-9]{40}$/.test(commit ?? ''));

function substituir(source, before, after) {
  assert.equal(source.split(before).length, 2, 'Trecho publicado divergente: ' + before.slice(0, 100));
  return source.replace(before, () => after);
}

const manifest = JSON.parse(await readFile(join(base, 'app-version.json'), 'utf8'));
assert.equal(manifest.version, baseVersion);
assert.equal(manifest.commit, baseCommit);
const html = await readFile(join(base, 'index.html'), 'utf8');
assert.equal(hash(html), 'fb909682904ee65e702940b199ddc87e48671dfc69cfe81db24a297851b61884');
const sources = await lerScripts(base, html);
const helper = await readFile(helperPath, 'utf8');
assert(helper.includes('fechamentoDoMesAnterior') && helper.includes('estoqueNoFechamento'));
const helperName = 'fechamento-estoque-distribuidores-' + hash(helper).slice(0, 16) + '.js';

const portalName = 'portal-CX-6ZvSu' + suffix;
const pageName = 'DistributorEvolutionTab-Dz_pdDcw' + suffix;
const portal = sources.get(portalName);
let page = sources.get(pageName);
assert.equal(hash(portal), '9e0d618b60f8c7237131c19a92bb34d6e1e5788558bca3b05b1f547fbfa35f50');
assert.equal(hash(page), 'a94deefa3255fc1887edc772bd568a200439a4edcfd1b05df8d4dedeaeb6ff5e');

page = substituir(page,
  '  return {...consulta,data:s.incluirParcial?linhas?.filter(linha=>linha.mes>=s.dataInicio.slice(0,7)):linhas,fimConsultado:fimConsultado&&fimConsultado>=s.dataInicio?fimConsultado:void 0}',
  '  const data=s.incluirParcial?linhas?.filter(linha=>linha.mes>=s.dataInicio.slice(0,7)):linhas;\n' +
  '  const dataBase=__fechamentoAnterior(data?.at(-1)?.mes),estoqueNaResposta=__estoqueNoFechamento(linhas,dataBase);\n' +
  '  const caminhoBase=dataBase&&la({...s,dataInicio:dataBase,dataFim:dataBase,incluirParcial:false,fechamentoAnterior:void 0});\n' +
  '  const consultaBase=ye({queryKey:["estoque-evolucao-distribuidores-base",u,caminhoBase],queryFn:({signal})=>ca(caminhoBase,signal),enabled:r&&!!t&&!!u&&!!caminhoBase&&estoqueNaResposta===void 0,staleTime:900000,retry:!1});\n' +
  '  const estoqueBase=estoqueNaResposta===void 0?__estoqueNoFechamento(consultaBase.data?.linhas,dataBase):estoqueNaResposta;\n' +
  '  return {...consulta,data,fimConsultado:fimConsultado&&fimConsultado>=s.dataInicio?fimConsultado:void 0,referenciaEstoque:dataBase&&estoqueBase!=null?{data:dataBase,valor:estoqueBase}:void 0}');
page = substituir(page, 'function xa({summary:s,preview:r}){const t=',
  'function xa({summary:s,preview:r,referenciaEstoque:referencia}){const variacaoEstoque=X(s.valor_estoque,referencia?.valor);const t=');
page = substituir(page, 'children:r?"Indisponível":e.jsx(B,{value:s.variacao_valor_estoque})})',
  'children:r?"Indisponível":e.jsx(B,{value:variacaoEstoque})}),!r&&variacaoEstoque!==null&&referencia&&e.jsxs("span",{className:"block text-[10px] text-muted-foreground",title:"Fechamento em "+re(referencia.data)+" · "+H(referencia.valor),children:["vs. ",w(referencia.data.slice(0,7))]})');
page = substituir(page, 'e.jsx(xa,{preview:d,summary:u.summary})', 'e.jsx(xa,{preview:d,summary:u.summary,referenciaEstoque:f.referenciaEstoque})');
page = 'import {fechamentoDoMesAnterior as __fechamentoAnterior, estoqueNoFechamento as __estoqueNoFechamento} from "./' + helperName + '";\n' + page;

await mkdir(target);
await mkdir(join(target, 'assets'));
const report = await gravarDelta({
  target, sources, html, baseCommit, commit, version,
  assets: new Map([[helperName, helper]]),
  changed: new Map([[pageName, page], [portalName, aplicarVersaoDoPortal(portal, baseVersion, version)]]),
});
console.log(report.version + ' preparada. Arquivos do pacote: ' + Object.keys(report.files).length);
