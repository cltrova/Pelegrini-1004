import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { aplicarVersaoDoPortal, gravarDelta, hash, lerScripts } from './deltaPortal.mjs';

const baseCommit = 'e34392b1dc778a0cb2f36855874594b5ed315135';
const baseVersion = '3.0.44';
const version = '3.0.45';
const suffix = '-df5b212-1d838ca-572bce8-9884884-be89656-1bd7cda-f2fb480-45a5560-78b2603-paginacao-9c5a9c2-a6ad42d-70b0e3c-9b8efc7.js';
const arquivosPublicados = {
  portal: ['portal-CX-6ZvSu', '9120fe819e972b7432f27f9fb48ee7caf466459055d887fbf561c7c7a652d469'],
  vendas: ['VendasPerdidasPage-lehZ1Exc', 'c7bf19916962d9f1f5988ae2a1a3d521e47cfc6a32ae49de23b0709206529c8b'],
  consultas: ['cotacoesExcel-zjDzw4wJ', 'bef14a4ef14a94db9fb7a94d4528096212a3a20c1c9c05974b1b92b6b5f3a552'],
  fornecedores: ['DistributorEvolutionTab-Dz_pdDcw', '4eaa81a1c3aa8b1b9d870e7a36b9d49ce95ce128f52642893bf11af0b6b7032c'],
};
const [base, target, helperPath, commit] = process.argv.slice(2);
assert(base && target && helperPath && /^[a-f0-9]{40}$/.test(commit ?? ''));

function substituir(source, before, after) {
  assert.equal(source.split(before).length, 2, 'Trecho publicado divergente: ' + before.slice(0, 100));
  return source.replace(before, () => after);
}

function ajustarVendas(source) {
  source = substituir(source, 'function Z(){const a=new Date;return{dataIni:X(new Date(a.getFullYear(),a.getMonth(),1)),dataFim:X(a)}}',
    'function Z(){const {inicio,fim}=__periodoMensal();return{dataIni:inicio,dataFim:fim}}');
  source = substituir(source, '[a,i]=n.useState(Z),[s,o]=n.useState(null)', '[a,i]=n.useState(Z),[s,o]=n.useState(a)');
  source = substituir(source, 'i(m),o(null),c(g),x(g),y.current=null', 'i(m),o(m),c(g),x(g),y.current=null');
  source = substituir(source, '&&!l.isLoading&&!l.isPlaceholderData&&!l.isError?l.data:null',
    '&&!l.isLoading&&!l.isPending&&!l.isPlaceholderData&&!l.isError?l.data:null');
  return substituir(source, 'w=r!==null&&!_&&(l.isLoading||usaJustificativas&&p.isLoading),',
    'w=r!==null&&!_&&!T,');
}

function ajustarConsultas(source) {
  source = substituir(source, 'const r=fa(t,s,(a==null?void 0:a.cod_empresa_bi)',
    'const r=fa(t,t==="perdidas"?{...s,dataFim:__diaSeguinte(s.dataFim)}:s,(a==null?void 0:a.cod_empresa_bi)');
  return substituir(source, 'const u=new Date,p=pa(b).map(d=>We(d,t,u));return',
    'const u=new Date,linhas=pa(b).map(d=>We(d,t,u)),p=t==="perdidas"?linhas.filter(d=>d.dataCotacao>=s.dataIni&&d.dataCotacao<=s.dataFim):linhas;return');
}

function ajustarFornecedores(source) {
  source = substituir(source, 'function pa(){return{...aa(),incluirParcial:true,marcas:[...ue]',
    'function pa(){const {inicio,fim,fechamentoAnterior}=__periodoMensal();return{dataInicio:inicio,dataFim:fim,fechamentoAnterior,incluirParcial:true,marcas:[...ue]');
  source = substituir(source, 'function la(s){return "/api/operacional/preparado/distribuidores?"',
    'function la(s){const fim=s.incluirParcial?s.fechamentoAnterior??s.dataFim:s.dataFim;return "/api/operacional/preparado/distribuidores?"');
  source = substituir(source, 'cod_empresa_bi:"1004",inicio:s.dataInicio,fim:s.dataFim,marcas:s.marcas.join',
    'cod_empresa_bi:"1004",inicio:s.incluirParcial&&s.dataInicio>fim?fim:s.dataInicio,fim,marcas:s.marcas.join');
  return substituir(source, 'return {...consulta,data:consulta.data?.linhas,fimConsultado:consulta.data?.fimConsultado}',
    'const linhas=consulta.data?.linhas,fimConsultado=consulta.data?.fimConsultado;\n  return {...consulta,data:s.incluirParcial?linhas?.filter(linha=>linha.mes>=s.dataInicio.slice(0,7)):linhas,fimConsultado:fimConsultado&&fimConsultado>=s.dataInicio?fimConsultado:void 0}');
}

const manifest = JSON.parse(await readFile(join(base, 'app-version.json'), 'utf8'));
assert.equal(manifest.version, baseVersion);
assert.equal(manifest.commit, baseCommit);
const html = await readFile(join(base, 'index.html'), 'utf8');
assert.equal(hash(html), 'ad501c7388430135e4908f795a607d78ae03b5b3d28aea0c5b0afdf1401d5d0b');
const sources = await lerScripts(base, html);
const helper = await readFile(helperPath, 'utf8');
assert(helper.includes('periodoMensalSaoPaulo') && helper.includes('diaSeguinteIso'));
const helperName = 'periodo-mensal-pelegrini-' + hash(helper).slice(0, 16) + '.js';

const atualizadores = {
  portal: (source) => aplicarVersaoDoPortal(source, baseVersion, version),
  vendas: (source) => 'import {periodoMensalSaoPaulo as __periodoMensal} from "./' + helperName + '";\n' + ajustarVendas(source),
  consultas: (source) => 'import {diaSeguinteIso as __diaSeguinte} from "./' + helperName + '";\n' + ajustarConsultas(source),
  fornecedores: (source) => 'import {periodoMensalSaoPaulo as __periodoMensal} from "./' + helperName + '";\n' + ajustarFornecedores(source),
};
const changed = new Map();
for (const [modulo, [prefixo, checksum]] of Object.entries(arquivosPublicados)) {
  const arquivo = prefixo + suffix;
  const original = sources.get(arquivo);
  assert(typeof original === 'string', 'Arquivo ativo ausente: ' + arquivo);
  assert.equal(hash(original), checksum, 'Arquivo ativo alterado: ' + arquivo);
  changed.set(arquivo, atualizadores[modulo](original));
}

await mkdir(target);
await mkdir(join(target, 'assets'));
const report = await gravarDelta({
  target, sources, changed, html, baseCommit, commit, version,
  assets: new Map([[helperName, helper]]),
});
console.log(report.version + ' preparada sobre a ' + baseVersion + '. Arquivos do pacote: ' + Object.keys(report.files).length);
