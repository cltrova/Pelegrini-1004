import { createServer, request } from 'node:http';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { authorizePortal, type PortalModule } from '../ia/portal-auth.ts';

import { createStockModuleLookup } from './estoque-matriz.ts';
import { criarFonteAssistenteEstoque } from './assistente-estoque.ts';

import { consultarExpedicao, filtroExpedicao, lerExpedicao } from './expedicao.ts';

const routes = new Map<string, { module: PortalModule; upstream: string }>([
  ['/api/comercial/preparado/cotacoes-abertas', { module: 'modulo_comercial', upstream: '/interno/relatorios/cotacoes-abertas' }],
  ['/api/comercial/preparado/vendas-perdidas', { module: 'modulo_comercial', upstream: '/interno/relatorios/vendas-perdidas' }],
  ['/api/comercial/preparado/produtos', { module: 'modulo_comercial', upstream: '/interno/relatorios/produtos' }],
  ['/api/comercial/preparado/grafo-carteira', { module: 'modulo_comercial', upstream: '/interno/relatorios/grafo-carteira' }],
  ['/api/comercial/preparado/pedidos-abertos', { module: 'modulo_comercial', upstream: '/interno/relatorios/pedidos-abertos' }],
  ['/api/comercial/preparado/pedidos-faturados', { module: 'modulo_comercial', upstream: '/interno/relatorios/pedidos-faturados' }],
  ['/api/comercial/preparado/comissoes', { module: 'modulo_comercial', upstream: '/interno/relatorios/comissoes' }],
  ['/api/operacional/preparado/produtividade', { module: 'modulo_operacional', upstream: '/interno/relatorios/produtividade' }],
  ['/api/operacional/preparado/expedicao', { module: 'modulo_operacional', upstream: '/interno/relatorios/expedicao' }],
  ['/api/operacional/preparado/estoque', { module: 'modulo_operacional', upstream: '/interno/relatorios/estoque' }],
  ['/api/operacional/preparado/estoque-retroativo', { module: 'modulo_operacional', upstream: '/interno/relatorios/estoque-retroativo' }],
  ['/api/operacional/preparado/distribuidores', { module: 'modulo_operacional', upstream: '/interno/relatorios/distribuidores' }],
  ['/api/financeiro/preparado/dre', { module: 'modulo_dre', upstream: '/interno/relatorios/dre' }],
  ['/api/financeiro/preparado/resultado-dfc', { module: 'modulo_variacao', upstream: '/interno/relatorios/resultado-dfc' }],
  ['/api/financeiro/preparado/resumo', { module: 'modulo_resumo', upstream: '/interno/relatorios/resumo-financeiro' }],
] as const);
const branchByCompany = new Map([['1004', 'transmissao'], ['10041', 'chevrolet']] as const);
const forwardedHeaders = ['content-type', 'content-encoding', 'content-length', 'vary',
  'x-data-as-of', 'x-data-version', 'retry-after', 'content-disposition'] as const;

export function createReportsGateway(token: string, port: number, env = process.env, fetchPortal = globalThis.fetch,
  stockModuleLookup?: ReturnType<typeof createStockModuleLookup>) {
  const productivityPort = Number(env.RELATORIOS_PRODUTIVIDADE_PORT ?? 8334);
  const productsPort = Number(env.RELATORIOS_PRODUTOS_PORT ?? port);
  const stockPort = Number(env.RELATORIOS_ESTOQUE_PORT ?? port);
  const retroactiveStockPort = Number(env.RELATORIOS_ESTOQUE_RETROATIVO_PORT ?? 8338);
  const distributorsPort = Number(env.RELATORIOS_DISTRIBUIDORES_PORT ?? 8360);
  const drePort = Number(env.RELATORIOS_DRE_PORT ?? 8340);
  const pendingOrdersPort = Number(env.RELATORIOS_PEDIDOS_ABERTOS_PORT ?? 8342);
  const invoicedOrdersPort = Number(env.RELATORIOS_PEDIDOS_FATURADOS_PORT ?? 8348);
  const commissionsPort = Number(env.RELATORIOS_COMISSOES_PORT ?? 8344);
  const resumoPort = Number(env.RELATORIOS_RESUMO_PORT ?? 8346);
  if (!/^[\x21-\x7e]{32,}$/.test(token) || !Number.isSafeInteger(port) || port < 1024 || port > 65535 ||
      !Number.isSafeInteger(productivityPort) || productivityPort < 1024 || productivityPort > 65535 ||
      !Number.isSafeInteger(productsPort) || productsPort < 1024 || productsPort > 65535 ||
      !Number.isSafeInteger(stockPort) || stockPort < 1024 || stockPort > 65535 ||
      !Number.isSafeInteger(retroactiveStockPort) || retroactiveStockPort < 1024 || retroactiveStockPort > 65535 ||
      !Number.isSafeInteger(distributorsPort) || distributorsPort < 1024 || distributorsPort > 65535 ||
      !Number.isSafeInteger(drePort) || drePort < 1024 || drePort > 65535 ||
      !Number.isSafeInteger(pendingOrdersPort) || pendingOrdersPort < 1024 || pendingOrdersPort > 65535 ||
      !Number.isSafeInteger(invoicedOrdersPort) || invoicedOrdersPort < 1024 || invoicedOrdersPort > 65535 ||
      !Number.isSafeInteger(commissionsPort) || commissionsPort < 1024 || commissionsPort > 65535 ||
      !Number.isSafeInteger(resumoPort) || resumoPort < 1024 || resumoPort > 65535) {
    throw new Error('Configuração inválida do gateway de relatórios');
  }

  const consultarAssistente = criarFonteAssistenteEstoque(stockPort, token);
  const gateway = createServer(async (incoming, outgoing) => {
    outgoing.setHeader('Cache-Control', 'private, no-store');
    outgoing.setHeader('X-Content-Type-Options', 'nosniff');
    incoming.resume();
    const fail = (status: number, code: string) => {
      if (outgoing.destroyed) return;
      if (outgoing.headersSent) { outgoing.destroy(); return; }
      outgoing.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      outgoing.end(JSON.stringify({ code }));
    };
    const target = URL.parse(incoming.url ?? '/', 'http://localhost');
    const route = target && routes.get(target.pathname);
    if (!route || target?.origin !== 'http://localhost') return fail(404, 'NOT_FOUND');
    const produtos = route.upstream === '/interno/relatorios/produtos';
    const grafo = route.upstream === '/interno/relatorios/grafo-carteira';
    const exportacao = produtos && target.searchParams.has('exportacao');
    const detalheVendedor = produtos && target.searchParams.getAll('painel').includes('dashboard-vendedor');
    if (incoming.method !== 'GET' && !(exportacao && incoming.method === 'POST')) {
      return fail(405, 'METHOD_NOT_ALLOWED');
    }
    const companies = target.searchParams.getAll('cod_empresa_bi');
    const company = companies[0];
    const branch = company === '1004' || company === '10041' ? branchByCompany.get(company) : undefined;
    if (!branch || companies.length !== 1) return fail(422, 'INVALID_FILTER');
    if (grafo && [...target.searchParams.keys()].some(nome => nome !== 'cod_empresa_bi')) {
      return fail(422, 'INVALID_FILTER');
    }

    const assistenteEstoque = route.upstream === '/interno/relatorios/estoque'
      && target.searchParams.getAll('painel').includes('assistente');
    const paginaAssistente = Number(target.searchParams.get('pagina') ?? 1);
    if (assistenteEstoque && (target.searchParams.getAll('painel').length !== 1 ||
        target.searchParams.getAll('pagina').length > 1 ||
        [...target.searchParams.keys()].some(nome => !['cod_empresa_bi', 'painel', 'pagina'].includes(nome)) ||
        !Number.isSafeInteger(paginaAssistente) || paginaAssistente < 1 || paginaAssistente > 2_147_483_647)) {
      return fail(422, 'INVALID_FILTER');
    }

    const quotes = route.upstream === '/interno/relatorios/cotacoes-abertas' ||
      route.upstream === '/interno/relatorios/vendas-perdidas';
    const productivity = route.upstream === '/interno/relatorios/produtividade';
    const retroactiveStock = route.upstream === '/interno/relatorios/estoque-retroativo';
    const distributors = route.upstream === '/interno/relatorios/distribuidores';
    const resultadoDfc = route.upstream === '/interno/relatorios/resultado-dfc';
    const livroContabil = route.upstream === '/interno/relatorios/dre' || resultadoDfc;
    const pendingOrders = route.upstream === '/interno/relatorios/pedidos-abertos';
    const invoicedOrders = route.upstream === '/interno/relatorios/pedidos-faturados';
    const commissions = route.upstream === '/interno/relatorios/comissoes';
    const resumo = route.upstream === '/interno/relatorios/resumo-financeiro';
    if (distributors && company !== '1004') return fail(422, 'INVALID_FILTER');
    if (productivity && (company !== '10041' || target.searchParams.getAll('cod_empresa').length !== 1 ||
        !['2', '3'].includes(target.searchParams.get('cod_empresa') ?? ''))) return fail(422, 'INVALID_FILTER');
    if (pendingOrders || invoicedOrders || commissions || resultadoDfc || resumo) {
      const branches = target.searchParams.getAll('cod_empresa');
      const allowed = company === '1004' ? ['1'] : ['2', '3'];
      if ((invoicedOrders && branches.length !== 1) || branches.length > 1 ||
          (branches.length === 1 && !allowed.includes(branches[0]))) return fail(422, 'INVALID_FILTER');
    }

    const expedicao = route.upstream === '/interno/relatorios/expedicao';
    const periodoExpedicao = expedicao ? filtroExpedicao(target.searchParams) : null;
    if (periodoExpedicao === false) return fail(422, 'INVALID_FILTER');

    const client = new AbortController();
    outgoing.on('close', () => client.abort());
    const started = performance.now();
    let usuario: string | undefined;
    const failure = await authorizePortal(incoming.headersDistinct.authorization, [route.module],
      env, fetchPortal, client.signal, branch, true, stockModuleLookup, resultadoDfc || resumo || invoicedOrders || detalheVendedor || grafo,
      exportacao ? id => { usuario = id; } : undefined);
    if (client.signal.aborted) return;
    if (failure) return fail(failure, failure === 401 ? 'UNAUTHORIZED' : failure === 403 ? 'FORBIDDEN' : 'AUTH_UNAVAILABLE');
    const authMs = (performance.now() - started).toFixed(1);

    if (expedicao) {
      try {
        const empresa = company === '10041' ? '10041' : '1004';
        const dados = periodoExpedicao ? await consultarExpedicao(empresa, periodoExpedicao) : await lerExpedicao(empresa);
        if (client.signal.aborted) return;
        outgoing.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        outgoing.end(JSON.stringify(dados));
      } catch {
        fail(503, 'DATA_UNAVAILABLE');
      }
      return;
    }

    if (assistenteEstoque) {
      try {
        const preparado = await consultarAssistente(company!);
        if (client.signal.aborted) return;
        const tamanho = 50;
        const total = preparado.insights.length;
        const pagina = Math.min(paginaAssistente, Math.max(1, Math.ceil(total / tamanho)));
        const inicio = (pagina - 1) * tamanho;
        outgoing.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Data-As-Of': preparado.origem,
          'X-Data-Version': preparado.versao,
        });
        outgoing.end(JSON.stringify({
          cod_empresa_bi: Number(company), contexto: preparado.contexto, pagina, tamanho, total,
          itens: preparado.insights.slice(inicio, inicio + tamanho),
        }));
      } catch {
        fail(503, 'DATA_UNAVAILABLE');
      }
      return;
    }

    const destination = produtos || grafo ? productsPort : quotes ? 8336 : productivity ? productivityPort : retroactiveStock ? retroactiveStockPort : livroContabil ? drePort
      : pendingOrders ? pendingOrdersPort : invoicedOrders ? invoicedOrdersPort : commissions ? commissionsPort : resumo ? resumoPort
      : distributors ? distributorsPort
      : route.module === 'modulo_operacional' ? stockPort : port;
    if (exportacao && !usuario) return fail(401, 'UNAUTHORIZED');
    const upstream = exportacao ? '/interno/relatorios/exportacoes-receita' : route.upstream;
    const internal = request({ hostname: '127.0.0.1', port: destination, method: incoming.method,
      path: `${upstream}${target.search}`, signal: client.signal,
      headers: {
        authorization: `Bearer ${token}`,
        'accept-encoding': incoming.headers['accept-encoding'] ?? 'identity',
        ...(exportacao && usuario ? { 'x-relatorio-usuario': usuario } : {}),
      },
    }, (reply) => {
      reply.on('error', () => fail(503, 'DATA_UNAVAILABLE'));
      if (reply.statusCode === 200 && !exportacao) {
        const age = Date.now() - Date.parse(String(reply.headers['x-data-as-of']));
        if (!(age >= 0 && age < (grafo ? 600_000 : 60_000))) {
          reply.resume();
          fail(503, 'DATA_UNAVAILABLE');
          return;
        }
      }
      outgoing.setHeader('Server-Timing', [String(reply.headers['server-timing'] || ''), `auth;dur=${authMs}`]
        .filter(Boolean).join(', '));
      for (const name of forwardedHeaders) {
        const value = reply.headers[name];
        if (value) outgoing.setHeader(name, value);
      }
      outgoing.statusCode = reply.statusCode ?? 503;
      reply.pipe(outgoing);
    });
    internal.on('error', () => fail(503, 'DATA_UNAVAILABLE'));
    internal.setTimeout(invoicedOrders ? 10_000 : 5_000, () => internal.destroy());
    internal.end();
  });
  const empresasAquecidas = [...new Set((env.RELATORIOS_ESTOQUE_ASSISTENTE_AQUECER ?? '').split(','))]
    .filter(empresa => empresa === '1004' || empresa === '10041');
  if (empresasAquecidas.length) {
    gateway.once('listening', () => {
      let atualizando = false;
      const renovar = async () => {
        if (atualizando) return;
        atualizando = true;
        try {
          for (const empresa of empresasAquecidas) {
            await consultarAssistente(empresa, true).catch(() => {});
          }
        } finally {
          atualizando = false;
        }
      };
      void renovar();
      const timer = setInterval(renovar, 10_000);
      timer.unref();
      gateway.once('close', () => clearInterval(timer));
    });
  }
  return gateway;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const token = readFileSync(process.env.RELATORIOS_TOKEN_FILE!, 'ascii').trim();
  const upstreamPort = Number(process.env.RELATORIOS_UPSTREAM_PORT ?? 8328);
  const port = Number(process.env.RELATORIOS_GATEWAY_PORT ?? 8329);
  const passwordFile = process.env.ESTOQUE_MATRIZ_CREDENCIAL;
  const lookup = passwordFile ? createStockModuleLookup(readFileSync(passwordFile, 'utf8').trim()) : undefined;
  createReportsGateway(token, upstreamPort, process.env, globalThis.fetch, lookup).listen(port, '127.0.0.1');
}
