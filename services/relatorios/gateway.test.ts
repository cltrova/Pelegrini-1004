import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { createReportsGateway } from './gateway.ts';

const shared = 'internal-test-token-established-for-relatorios';
const jwt = 'Bearer test.portal.session';
const userId = '4e3e9d04-bf4d-4cc4-830c-7f28e6c2ad76';
const env = { PORTAL_AUTH_URL: 'https://example.test', PORTAL_PUBLIC_KEY: 'test-public-key' };
async function listen(t: TestContext, server: Server) {
  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

function portal(role: string, moduloUsuario = true, moduloEmpresa = true) {
  return (async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === '/auth/v1/user') return Response.json({ id: userId, email: 'test@example.test', email_confirmed_at: 'a-date' });
    if (path === '/rest/v1/user_roles') return Response.json([{ role }]);
    if (path === '/rest/v1/profiles') return Response.json([{ cod_empresa_bi: 10041, filiais_permitidas: ['chevrolet'] }]);
    if (path === '/rest/v1/user_module_permissions') return Response.json([{ modulo_comercial: moduloUsuario }]);
    if (path === '/rest/v1/empresas') return Response.json([{ cod_empresa_bi: '10041', modulo_comercial: moduloEmpresa }]);
    return new Response(null, { status: 404 });
  }) satisfies typeof fetch;
}

test('o grafo exige acesso gerencial ao Comercial e consulta apenas a empresa autorizada', async t => {
  let papel = 'vendedor';
  let modulo = true;
  let minutos = 2;
  let chamadas = 0;
  const fonte = await listen(t, createServer((req, res) => {
    chamadas++;
    assert.equal(req.url, '/interno/relatorios/grafo-carteira?cod_empresa_bi=10041');
    assert.equal(req.headers.authorization, `Bearer ${shared}`);
    res.writeHead(200, {
      'X-Data-As-Of': new Date(Date.now() - minutos * 60_000).toISOString(),
      'Cache-Control': 'private, no-store',
    }).end('{"empresa":"10041","clientes":[],"grupos":[],"conexoes":[]}');
  }));
  const port = await listen(t, createReportsGateway(shared, fonte,
    { ...env, RELATORIOS_PRODUTOS_PORT: String(fonte) }, input => portal(papel, modulo)(input)));
  const endpoint = `http://127.0.0.1:${port}/api/comercial/preparado/grafo-carteira`;
  const ler = (filtro = '10041') => fetch(`${endpoint}?cod_empresa_bi=${filtro}`, { headers: { authorization: jwt } });
  assert.equal((await fetch(`${endpoint}?cod_empresa_bi=10041`)).status, 401);
  assert.equal((await ler()).status, 403);
  papel = 'gerencial';
  modulo = false;
  assert.equal((await ler()).status, 403);
  modulo = true;
  assert.equal((await ler('1004')).status, 403);
  assert.equal((await ler('10041&cod_empresa_bi=1004')).status, 422);
  assert.equal((await ler('10041&inicio=2000-01-01')).status, 422);
  assert.equal(chamadas, 0);
  const autorizado = await ler();
  assert.equal(autorizado.status, 200);
  assert.equal(autorizado.headers.get('cache-control'), 'private, no-store');
  assert.equal((await autorizado.json()).empresa, '10041');
  minutos = 12;
  assert.equal((await ler()).status, 503);
});

test('a exportação transmite só a identidade autorizada e preserva o anexo', async t => {
  const fonte = await listen(t, createServer((req, res) => {
    assert.ok(req.url?.startsWith('/interno/relatorios/exportacoes-receita?cod_empresa_bi=10041&'));
    assert.equal(req.headers['x-relatorio-usuario'], userId);
    assert.equal(req.headers.authorization, `Bearer ${shared}`);
    if (req.method === 'POST') {
      res.writeHead(202).end();
      return;
    }
    res.setHeader('Content-Disposition', 'attachment; filename="receita.xlsx"');
    res.end('excel de teste');
  }));
  const outraFonte = await listen(t, createServer((_req, res) => res.writeHead(500).end()));
  const port = await listen(t, createReportsGateway(shared, outraFonte,
    { ...env, RELATORIOS_PRODUTOS_PORT: String(fonte) }, portal('gerencial')));
  const endpoint = `http://127.0.0.1:${port}/api/comercial/preparado/produtos?cod_empresa_bi=10041`;
  const headers = { authorization: jwt, 'X-Relatorio-Usuario': 'tentativa-de-trocar-usuario' };
  assert.equal((await fetch(endpoint, { method: 'POST', headers })).status, 405);
  assert.equal((await fetch(endpoint + '&exportacao=iniciar', { method: 'POST' })).status, 401);
  assert.equal((await fetch(endpoint + '&exportacao=iniciar', { method: 'POST', headers })).status, 202);
  const download = await fetch(endpoint + '&exportacao=arquivo&baixar=1', { headers });
  assert.equal(download.headers.get('Content-Disposition'), 'attachment; filename="receita.xlsx"');
  assert.equal(await download.text(), 'excel de teste');
});

test('a DRE exige a permissão específica de usuário e empresa e preserva o escopo da casa', async t => {
  let dreUsuario = true, dreEmpresa = true;
  const fonte = await listen(t, createServer((req, res) => {
    assert.equal(req.url, '/interno/relatorios/dre?cod_empresa_bi=10041&cod_empresa=2');
    assert.equal(req.headers.authorization, `Bearer ${shared}`);
    res.setHeader('X-Data-As-Of', new Date().toISOString());
    res.end('[]');
  }));
  const lerPortal: typeof fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === '/rest/v1/user_module_permissions') return Response.json([{ modulo_dre: dreUsuario, modulo_operacional: true }]);
    if (path === '/rest/v1/empresas') return Response.json([{ cod_empresa_bi: '10041', modulo_dre: dreEmpresa }]);
    return portal('gerencial')(input);
  };
  const port = await listen(t, createReportsGateway(shared, fonte, { ...env, RELATORIOS_DRE_PORT: String(fonte) }, lerPortal));
  const endpoint = `http://127.0.0.1:${port}/api/financeiro/preparado/dre`;
  const ler = (bi = '10041') => fetch(`${endpoint}?cod_empresa_bi=${bi}&cod_empresa=2`, { headers: { authorization: jwt } });
  assert.equal((await fetch(`${endpoint}?cod_empresa_bi=10041`)).status, 401);
  assert.equal((await ler('1004')).status, 403);
  dreUsuario = false;
  assert.equal((await ler()).status, 403);
  dreUsuario = true;
  dreEmpresa = false;
  assert.equal((await ler()).status, 403);
  dreEmpresa = true;
  assert.equal((await ler()).status, 200);
});

test('pedidos em aberto usa a réplica comercial e valida as filiais físicas', async t => {
  let chamadas = 0;
  const source = await listen(t, createServer((req, res) => {
    chamadas++;
    assert.equal(req.url, '/interno/relatorios/pedidos-abertos?cod_empresa_bi=10041&cod_empresa=3&inicio=2026-12-01&fim=2026-12-01');
    assert.equal(req.headers.authorization, `Bearer ${shared}`);
    res.setHeader('X-Data-As-Of', new Date().toISOString());
    res.end('{"total_pedidos":1,"por_vendedor":{"10":"15.03"}}');
  }));
  const port = await listen(t, createReportsGateway(shared, source,
    { ...env, RELATORIOS_PEDIDOS_ABERTOS_PORT: String(source) }, portal('gerencial')));
  const url = `http://127.0.0.1:${port}/api/comercial/preparado/pedidos-abertos`;
  const headers = { authorization: jwt };
  assert.equal((await fetch(`${url}?cod_empresa_bi=10041`)).status, 401);
  assert.equal((await fetch(`${url}?cod_empresa_bi=1004&cod_empresa=1`, { headers })).status, 403);
  assert.equal((await fetch(`${url}?cod_empresa_bi=10041&cod_empresa=1`, { headers })).status, 422);
  assert.equal((await fetch(`${url}?cod_empresa_bi=10041&cod_empresa=2&cod_empresa=3`, { headers })).status, 422);
  assert.equal(chamadas, 0);
  const autorizado = await fetch(`${url}?cod_empresa_bi=10041&cod_empresa=3&inicio=2026-12-01&fim=2026-12-01`, { headers });
  assert.equal(autorizado.status, 200);
  assert.deepEqual(await autorizado.json(), { total_pedidos: 1, por_vendedor: { '10': '15.03' } });
  assert.equal(chamadas, 1);
});

test('pedidos faturados exige filial física e acesso gerencial ao Comercial', async t => {
  let papel = 'vendedor';
  let autorizadoDoModulo = true;
  let chamadas = 0;
  const fonte = await listen(t, createServer((req, res) => {
    chamadas++;
    assert.equal(req.url, '/interno/relatorios/pedidos-faturados?cod_empresa_bi=10041&cod_empresa=2&limit=50');
    assert.equal(req.headers.authorization, `Bearer ${shared}`);
    res.setHeader('X-Data-As-Of', new Date().toISOString());
    res.setHeader('X-Data-Version', 'faturados-1');
    res.end('{"itens":[],"total":0}');
  }));
  const port = await listen(t, createReportsGateway(shared, fonte,
    { ...env, RELATORIOS_PEDIDOS_FATURADOS_PORT: String(fonte) }, (input) => portal(papel, autorizadoDoModulo)(input)));
  const endpoint = `http://127.0.0.1:${port}/api/comercial/preparado/pedidos-faturados`;
  const headers = { authorization: jwt };
  assert.equal((await fetch(`${endpoint}?cod_empresa_bi=10041`, { headers })).status, 422);
  assert.equal((await fetch(`${endpoint}?cod_empresa_bi=10041&cod_empresa=1`, { headers })).status, 422);
  const url = `${endpoint}?cod_empresa_bi=10041&cod_empresa=2&limit=50`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers })).status, 403);
  papel = 'gerencial';
  autorizadoDoModulo = false;
  assert.equal((await fetch(url, { headers })).status, 403);
  autorizadoDoModulo = true;
  assert.equal((await fetch(`${endpoint}?cod_empresa_bi=1004&cod_empresa=1`, { headers })).status, 403);
  assert.equal(chamadas, 0);
  const autorizado = await fetch(url, { headers });
  assert.equal(autorizado.status, 200);
  assert.equal(autorizado.headers.get('X-Data-Version'), 'faturados-1');
  assert.equal(chamadas, 1);
});

test('o resultado da DFC exige Variação e não libera as contas da DRE', async t => {
  let papel = 'gerencial';
  const fonte = await listen(t, createServer((req, res) => {
    assert.equal(req.url, '/interno/relatorios/resultado-dfc?cod_empresa_bi=10041&cod_empresa=3');
    res.setHeader('X-Data-As-Of', new Date().toISOString());
    res.end('[{"filial":3,"ano_mes":"2026-11","centavos":12}]');
  }));
  const lerPortal: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/rest/v1/user_module_permissions') return Response.json([{ modulo_variacao: true, modulo_dre: false }]);
    if (url.pathname === '/rest/v1/empresas') return Response.json([{ cod_empresa_bi: '10041', modulo_variacao: true }]);
    return portal(papel)(input);
  };
  const port = await listen(t, createReportsGateway(shared, fonte, { ...env, RELATORIOS_DRE_PORT: String(fonte) }, lerPortal));
  const ler = (rota: string, empresa = '10041&cod_empresa=3') => fetch(
    `http://127.0.0.1:${port}/api/financeiro/preparado/${rota}?cod_empresa_bi=${empresa}`, { headers: { authorization: jwt } },
  );
  assert.equal((await ler('dre')).status, 403);
  assert.equal((await ler('resultado-dfc', '1004&cod_empresa=1')).status, 403);
  assert.equal((await ler('resultado-dfc', '10041&cod_empresa=1')).status, 422);
  const resultado = await ler('resultado-dfc');
  assert.equal(resultado.status, 200);
  assert.deepEqual(await resultado.json(), [{ filial: 3, ano_mes: '2026-11', centavos: 12 }]);
  papel = 'vendedor';
  assert.equal((await ler('resultado-dfc')).status, 403);
});

test('restringe o Resumo Financeiro ao perfil gerencial autorizado', async t => {
  let papel = 'gerencial', autorizado = true;
  const fonte = await listen(t, createServer((req, res) => {
    assert.equal(req.url, '/interno/relatorios/resumo-financeiro?cod_empresa_bi=10041&cod_empresa=2&visao=pedidos');
    res.setHeader('X-Data-As-Of', new Date().toISOString());
    res.end('{"totais":{"pedidos_abertos":1}}');
  }));
  const lerPortal: typeof fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === '/rest/v1/user_module_permissions') return Response.json([{ modulo_resumo: autorizado }]);
    if (path === '/rest/v1/empresas') return Response.json([{ cod_empresa_bi: '10041', modulo_resumo: true }]);
    return portal(papel)(input);
  };
  const port = await listen(t, createReportsGateway(shared, fonte, { ...env, RELATORIOS_RESUMO_PORT: String(fonte) }, lerPortal));
  const ler = (escopo = '10041&cod_empresa=2') => fetch(
    `http://127.0.0.1:${port}/api/financeiro/preparado/resumo?cod_empresa_bi=${escopo}&visao=pedidos`,
    { headers: { authorization: jwt } },
  );
  const resposta = await ler();
  assert.equal(resposta.status, 200);
  assert.deepEqual(await resposta.json(), { totais: { pedidos_abertos: 1 } });
  assert.equal((await ler('1004&cod_empresa=1')).status, 403);
  assert.equal((await ler('10041&cod_empresa=1')).status, 422);
  papel = 'vendedor';
  assert.equal((await ler()).status, 403);
  papel = 'gerencial'; autorizado = false;
  assert.equal((await ler()).status, 403);
});

test('valida o gerente e a filial antes de encaminhar a consulta com seu próprio segredo', async (t) => {
    const hits: (string | undefined)[][] = [];
    const db = await listen(t, createServer((req, res) => {
      hits.push([req.url, req.headers.authorization]);
      res.setHeader('X-Data-As-Of', new Date().toISOString());
      res.setHeader('X-Data-Version', 'version');
      res.end(JSON.stringify({ total: 1 }));
    }));
    const port = await listen(t, createReportsGateway(shared, db, env, portal('gerencial')));
    const url = `http://127.0.0.1:${port}/api/comercial/preparado/produtos`;
    assert.equal((await fetch(`${url}?cod_empresa_bi=10041`)).status, 401);
    assert.equal((await fetch(`${url}?cod_empresa_bi=1004`, { headers: { authorization: jwt } })).status, 403);
    const perdas = `http://127.0.0.1:${port}/api/comercial/preparado/vendas-perdidas`;
    assert.equal((await fetch(`${perdas}?cod_empresa_bi=10041`)).status, 401);
    assert.equal((await fetch(`${perdas}?cod_empresa_bi=1004`, { headers: { authorization: jwt } })).status, 403);
    const cotacoes = `http://127.0.0.1:${port}/api/comercial/preparado/cotacoes-abertas`;
    assert.equal((await fetch(`${cotacoes}?cod_empresa_bi=10041&cotacao=9012`)).status, 401);
    assert.equal((await fetch(`${cotacoes}?cod_empresa_bi=1004&cotacao=9012`, { headers: { authorization: jwt } })).status, 403);
    assert.deepEqual(hits, []);
    const response = await fetch(`${url}?cod_empresa_bi=10041&limit=1`, { headers: { authorization: jwt } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Data-Version'), 'version');
    assert.deepEqual(await response.json(), { total: 1 });
    assert.deepEqual(hits, [['/interno/relatorios/produtos?cod_empresa_bi=10041&limit=1', `Bearer ${shared}`]]);
});

test('aplica o módulo Comercial do usuário e da empresa, e rejeita dados vencidos', async (t) => {
    const db = await listen(t, createServer((_req, res) => {
      res.setHeader('X-Data-As-Of', new Date(Date.now() - 60_100).toISOString());
      res.end(JSON.stringify({ total: 1 }));
    }));
    const seller = await listen(t, createReportsGateway(shared, db, env, portal('vendedor', false)));
    const sellerAllowed = await listen(t, createReportsGateway(shared, db, env, portal('vendedor')));
    const moduleDisabled = await listen(t, createReportsGateway(shared, db, env, portal('gerencial', true, false)));
    const master = await listen(t, createReportsGateway(shared, db, env, portal('master')));
    const read = (port: number, extra = '') => fetch(`http://127.0.0.1:${port}/api/comercial/preparado/produtos?cod_empresa_bi=10041${extra}`,
      { headers: { authorization: jwt } });
    assert.equal((await read(seller)).status, 403);
    assert.equal((await read(moduleDisabled)).status, 403);
    assert.equal((await read(sellerAllowed)).status, 503);
    assert.equal((await read(master)).status, 503);
    const detalhe = '&painel=dashboard-vendedor&codigo=47';
    assert.equal((await read(sellerAllowed, detalhe)).status, 403);
    assert.equal((await read(master, detalhe)).status, 503);
});

test('estoque exige módulo Operacional e acesso à empresa, e recusa dados vencidos', async (t) => {
  const db = await listen(t, createServer((req, res) => {
      assert.match(req.url ?? '', /^\/interno\/relatorios\/estoque(?:-retroativo)?\?/);
      res.setHeader('X-Data-As-Of', new Date().toISOString());
      res.end(JSON.stringify({ summary: {} }));
    }));
    const portalEstoque = (allowed: boolean) => (async (input: string | URL | globalThis.Request) => {
      const path = new URL(String(input)).pathname;
      if (path === '/auth/v1/user') return Response.json({ id: userId, email: 'test@example.test', email_confirmed_at: 'a-date' });
      if (path === '/rest/v1/user_roles') return Response.json([{ role: 'gerencial' }]);
      if (path === '/rest/v1/profiles') return Response.json([{ cod_empresa_bi: 10041, filiais_permitidas: ['chevrolet'] }]);
      if (path === '/rest/v1/empresas') return Response.json([{ cod_empresa_bi: '10041', modulo_operacional: allowed }]);
      if (path === '/rest/v1/user_module_permissions') return Response.json([{ modulo_operacional: allowed }]);
      return new Response(null, { status: 404 });
    }) satisfies typeof fetch;
    const permitted = await listen(t, createReportsGateway(shared, db, env, portalEstoque(true)));
    const denied = await listen(t, createReportsGateway(shared, db, env, portalEstoque(false)));
    const read = (port: number, company: string) => fetch(
      `http://127.0.0.1:${port}/api/operacional/preparado/estoque?cod_empresa_bi=${company}&periodo_meses=3`,
      { headers: { authorization: jwt } },
    );
    assert.equal((await read(permitted, '10041')).status, 200);
    assert.equal((await read(permitted, '1004')).status, 403);
    assert.equal((await read(denied, '10041')).status, 403);
    const oldDb = await listen(t, createServer((_req, res) => {
      res.setHeader('X-Data-As-Of', new Date(Date.now() - 60_100).toISOString());
      res.end(JSON.stringify({ summary: {} }));
    }));
    const old = await listen(t, createReportsGateway(shared, oldDb, env, portalEstoque(true)));
    assert.equal((await read(old, '10041')).status, 503);
    const separado = await listen(t, createReportsGateway(shared, oldDb,
      { ...env, RELATORIOS_ESTOQUE_PORT: String(db), RELATORIOS_ESTOQUE_RETROATIVO_PORT: String(db) }, portalEstoque(true)));
    assert.equal((await read(separado, '10041')).status, 200);
    const retroativo = new URL(`http://127.0.0.1:${separado}/api/operacional/preparado/estoque-retroativo?cod_empresa_bi=10041&data_estoque=2020-10-15`);
    assert.equal((await fetch(retroativo)).status, 401);
    assert.equal((await fetch(retroativo, { headers: { authorization: jwt } })).status, 200);
    retroativo.searchParams.set('cod_empresa_bi', '1004');
    assert.equal((await fetch(retroativo, { headers: { authorization: jwt } })).status, 403);
    const withoutCompany: typeof fetch = async (input, init) => new URL(String(input)).pathname === '/rest/v1/empresas'
      ? Response.json([]) : portalEstoque(true)(input, init);
    const noCompany = await listen(t, createReportsGateway(shared, db, env, withoutCompany));
    assert.equal((await read(noCompany, '10041')).status, 403);
    const otherCompany: typeof fetch = async (input, init) => new URL(String(input)).pathname === '/rest/v1/empresas'
      ? Response.json([{ cod_empresa_bi: '1004', modulo_operacional: true }]) : portalEstoque(true)(input, init);
    const wrongCompany = await listen(t, createReportsGateway(shared, db, env, otherCompany));
    assert.equal((await read(wrongCompany, '10041')).status, 403);
});

test('a matriz confirma somente o módulo do gerente Chevrolet já autorizado na filial', async t => {
  let matriz = true, empresa: unknown[] = [], role = 'gerencial', moduleAllowed = true;
  let branches = ['chevrolet'];
  let lookups = 0, forwarded = 0;
  const upstream = await listen(t, createServer((_req, res) => {
    forwarded++;
    res.setHeader('X-Data-As-Of', new Date().toISOString());
    res.end('{}');
  }));
  const userPortal: typeof fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === '/rest/v1/profiles') return Response.json([{ cod_empresa_bi: '10041', filiais_permitidas: branches }]);
    if (path === '/rest/v1/user_module_permissions') return Response.json([{ modulo_operacional: moduleAllowed, modulo_comercial: true }]);
    if (path === '/rest/v1/empresas') return Response.json(empresa);
    return portal(role)(input);
  };
  const port = await listen(t, createReportsGateway(shared, upstream, env, userPortal,
    async () => { lookups++; return matriz; }));
  const read = (company = '10041', route = 'operacional/preparado/estoque') =>
    fetch(`http://127.0.0.1:${port}/api/${route}?cod_empresa_bi=${company}`, { headers: { authorization: jwt } });
  assert.equal((await read()).status, 200);
  matriz = false;
  assert.equal((await read()).status, 403);
  matriz = true;
  assert.equal((await read('1004')).status, 403);
  assert.equal((await read('10041', 'comercial/preparado/produtos')).status, 403);
  empresa = [{ cod_empresa_bi: '10041', modulo_operacional: false }];
  assert.equal((await read()).status, 403);
  empresa = []; branches = [];
  assert.equal((await read()).status, 403);
  branches = ['chevrolet']; moduleAllowed = false;
  assert.equal((await read()).status, 403);
  moduleAllowed = true; role = 'vendedor';
  assert.equal((await read()).status, 403);
  empresa = [{ cod_empresa_bi: '10041', modulo_operacional: true }];
  assert.equal((await read()).status, 200);
  moduleAllowed = false;
  assert.equal((await read()).status, 403);
  assert.equal(lookups, 2);
  assert.equal(forwarded, 2);
});

test('o Assistente calcula contexto e pagina os insights sem expor o catálogo bruto', async t => {
  let consultas = 0;
  const origem = new Date().toISOString();
  const fonte = await listen(t, createServer((req, res) => {
    consultas++;
    assert.equal(req.url, '/interno/relatorios/estoque-assistente?cod_empresa_bi=10041');
    assert.equal(req.headers.authorization, `Bearer ${shared}`);
    const corpo = gzipSync(JSON.stringify({
      estoque: [[2, 10, 'Chevrolet', 'Rolamento', 'GM', 'Grupo', '1', 'A', 0, 0, 25, null, null, null]],
      giro: [[2, 10, new Date(Date.now() - 86_400_000).toISOString(), 3, 75, 0, 0, 0]],
    }));
    res.writeHead(200, { 'X-Data-As-Of': origem, 'X-Data-Version': '5:9:10',
      'Content-Encoding': 'gzip', 'Content-Length': corpo.length, Connection: 'close' }).end(corpo);
  }));
  const port = await listen(t, createReportsGateway(shared, fonte, env, portal('master')));
  const endpoint = `http://127.0.0.1:${port}/api/operacional/preparado/estoque?cod_empresa_bi=10041&painel=assistente`;
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint + '&pagina=1&pagina=2', { headers: { authorization: jwt } })).status, 422);
  assert.equal(consultas, 0);
  const resposta = await fetch(endpoint + '&pagina=2', { headers: { authorization: jwt } });
  assert.equal(resposta.status, 200);
  assert.equal(resposta.headers.get('x-data-as-of'), origem);
  const dados = await resposta.json();
  assert.equal(dados.pagina, 1);
  assert.equal(dados.total, 1);
  assert.match(dados.contexto, /Últimos 90 dias: 3 unidades, R\$ 75\.00/);
  assert.match(dados.itens[0].reason, /3 unidade/);
  assert.ok(!('estoque' in dados) && !('giro' in dados));
  assert.equal((await fetch(endpoint, { headers: { authorization: jwt } })).status, 200);
  assert.equal(consultas, 1);
});
