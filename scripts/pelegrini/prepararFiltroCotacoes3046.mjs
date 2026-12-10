import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { aplicarVersaoDoPortal, gravarDelta, hash, lerScripts } from './deltaPortal.mjs';

const baseCommit = '7fa5176c3e377ea81edf9402165a98e5513710fc';
const baseVersion = '3.0.46';
const version = '3.0.47';
const suffix = '-df5b212-1d838ca-572bce8-9884884-be89656-1bd7cda-f2fb480-45a5560-78b2603-paginacao-9c5a9c2-a6ad42d-70b0e3c-9b8efc7-ca6b13f-7fa5176.js';
const helper = 'periodo-mensal-pelegrini-f790bf1aa637e055.js';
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
assert.equal(hash(html), 'ae6189645458e50d27c3e20023d14f4769a9b7072c1e9e260c9dddffe9f81c52');
const sources = await lerScripts(base, html);
assert(sources.get(helper)?.includes('periodoMensalSaoPaulo'));

const portalName = 'portal-CX-6ZvSu' + suffix;
const pageName = 'CotacoesAbertasPage-CnxDbXFd' + suffix;
const portal = sources.get(portalName);
let page = sources.get(pageName);
assert.equal(hash(portal), '3fa2ecf8942e5e4561f465781f6acc3270242835c9ef0c9c6fa02e6d2adfd7c3');
assert.equal(hash(page), 'dc0f7e4432e3a781e4f377bea9145a7832cda846cfc5fd725dbe274fffd4c6e7');

page = substituir(page, 'function te(){const s=new Date;return{dataIni:J(new Date(s.getFullYear(),s.getMonth(),1)),dataFim:J(s)}}',
  'function te(){const {inicio,fim}=__periodoMensal();return{dataIni:inicio,dataFim:fim}}');
page = substituir(page, '[C,N]=c.useState(te),[m,v]=c.useState(null)', '[C,N]=c.useState(te),[m,v]=c.useState(C)');
page = substituir(page, '()=>!h&&m?{dataIni:m.dataIni', '()=>!h?{dataIni:m.dataIni');
page = substituir(page, '{data:P,isLoading:E,isFetching:k', '{data:P,isLoading:E,isPending:pendente,isFetching:k');
page = substituir(page, '&&l!==null&&m!==null&&P!==void 0&&!E&&!V&&!Q', '&&l!==null&&P!==void 0&&!E&&!pendente&&!V&&!Q');
page = substituir(page, 'g=a!==null&&l!==null&&!R&&(r||E||k||V)', 'g=r||a!==null&&l!==null&&!R&&!Q');
page = substituir(page, '_=J(new Date),pe=', '_=__periodoMensal().fim,pe=');
page = substituir(page, 'N(u),v(null),S(M),F(M),x.current=null', 'N(u),v(u),S(M),F(M),x.current=null');
page = substituir(page, 'isApplying:g||q,toolbarContext:', 'isApplying:g||q,popoverPeriod:e.jsx(De,{label:"Período de cotações",value:C,onChange:N}),toolbarContext:');
page = substituir(page, ',X,e.jsx(De,{label:"Periodo de cotacoes",value:C,onChange:N})', ',X');
page = 'import {periodoMensalSaoPaulo as __periodoMensal} from "./' + helper + '";\n' + page;

await mkdir(target);
await mkdir(join(target, 'assets'));
const report = await gravarDelta({
  target, sources, html, baseCommit, commit, version, assets: new Map(),
  changed: new Map([[pageName, page], [portalName, aplicarVersaoDoPortal(portal, baseVersion, version)]]),
});
console.log(report.version + ' preparada. Arquivos do pacote: ' + Object.keys(report.files).length);
