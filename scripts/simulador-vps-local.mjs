import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const source = new URL('./simulador-mes-rsys.py', import.meta.url);
const scopes = new Map([['1004', '1'], ['10041', '2']]);
const base = '/api/simulador-mes-atual';

function querySnapshot(company, monthStart) {
  const command = 'cd /opt/pelegrini-pedidos-faturados && '
    + 'PYTHONPATH=/opt/pelegrini-estoque-retroativo-carga:/opt/pelegrini-relatorios-homologacao/lib:'
    + '/opt/pelegrini-produtos-vps/services/relatorios timeout 110 python3 - '
    + company + ' ' + monthStart;
  const operation = execute('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', 'caspper-vps', command],
    { timeout: 118_000, maxBuffer: 16 * 1024 * 1024 });
  operation.child.stdin.on('error', () => {});
  operation.child.stdin.end(readFileSync(source));
  return operation;
}

export function createSimulatorMonthMiddleware({ authorize, readSnapshot = querySnapshot }) {
  const captured = new Map();
  const pending = new Map();
  const productVersions = new Map();

  async function load(company, monthStart) {
    const key = company + ':' + monthStart;
    const cached = captured.get(key);
    if (cached && Date.now() - Date.parse(cached.stamp) < 30_000) return cached;
    if (!pending.has(key)) {
      pending.set(key, readSnapshot(company, monthStart).then(({ stdout }) => {
        const result = JSON.parse(stdout);
        if (!Array.isArray(result.rows) || result.goal?.empresa !== company
            || String(result.goal?.filial) !== scopes.get(company)
            || !Number.isFinite(Date.parse(result.stamp))
            || Date.now() - Date.parse(result.stamp) >= 60_000
            || !Number.isFinite(Date.parse(result.goalStamp))) {
          throw new Error('Captura do mês incompleta ou vencida');
        }
        captured.set(key, result);
        return result;
      }).finally(() => pending.delete(key)));
    }
    return pending.get(key);
  }

  return async (request, response, next) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    if (!url.pathname.startsWith(base + '/')) return next();
    const send = (status, body, origin) => {
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        ...(origin ? { 'X-Data-As-Of': origin } : {}),
      });
      response.end(JSON.stringify(body));
    };
    if (request.method !== 'GET' || !['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(request.socket.remoteAddress)
        || !/^(127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? '')
        || request.headers['sec-fetch-site'] === 'cross-site') {
      return send(403, { code: 'FORBIDDEN' });
    }
    const company = url.searchParams.get('cod_empresa_bi');
    const monthStart = url.searchParams.get('inicio') ?? '';
    const current = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const expectedStart = current.slice(0, 7) + '-01';
    const expectedEnd = new Date(Date.UTC(Number(current.slice(0, 4)), Number(current.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const products = url.pathname === base + '/produtos' && url.searchParams.get('visao') === 'linhas';
    const goals = url.pathname === base + '/pedidos-faturados' && url.searchParams.get('visao') === 'metas'
      && url.searchParams.get('cod_empresa') === scopes.get(company);
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const version = url.searchParams.get('versao');
    if (!scopes.has(company) || monthStart !== expectedStart || url.searchParams.get('fim') !== expectedEnd
        || (!products && !goals) || !Number.isSafeInteger(offset) || offset < 0 || (offset && !version)) {
      return send(422, { code: 'INVALID_FILTER' });
    }
    try {
      if (!await authorize(request.headers.authorization)) return send(403, { code: 'FORBIDDEN' });
      if (goals) {
        const data = await load(company, monthStart);
        return send(200, data.goal, data.goalStamp);
      }

      const now = Date.now();
      for (const [key, entry] of productVersions) {
        if (entry.expiresAt <= now) productVersions.delete(key);
      }
      const scope = company + ':' + monthStart + ':';
      const data = version ? productVersions.get(scope + version)?.data : await load(company, monthStart);
      if (!data) return send(409, { code: 'VERSION_CHANGED' });
      if (!version && data.rows.length > 5000) {
        // Continuations must use the first page's snapshot, even after a refresh.
        productVersions.set(scope + data.stamp, { data, expiresAt: Date.now() + 120_000 });
      }
      return send(200, { linhas: data.rows.slice(offset, offset + 5000), total: data.rows.length,
        versao: data.stamp }, data.stamp);
    } catch (error) {
      console.warn('[Simulador Pelegrini]', error.code ?? error.name);
      return send(503, { code: 'DATA_UNAVAILABLE' });
    }
  };
}

export function authorizeSimulator(authBase, apiKey) {
  return async (authorization) => {
    if (!authBase || !apiKey || !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(authorization ?? '')
        || authorization.length > 8200) return false;
    const headers = { apikey: apiKey, authorization };
    const user = await fetch(new URL('/auth/v1/user', authBase), { headers, signal: AbortSignal.timeout(8000), redirect: 'error' });
    if (!user.ok) return false;
    const account = await user.json();
    if (account.email?.toLowerCase() !== 'ctrova@cyft.com.br' || !account.id) return false;
    const url = new URL('/rest/v1/user_roles', authBase);
    url.search = new URLSearchParams({ select: 'role', user_id: 'eq.' + account.id, role: 'eq.master' }).toString();
    const roles = await fetch(url, { headers, signal: AbortSignal.timeout(8000), redirect: 'error' });
    return roles.ok && (await roles.json()).some(({ role }) => role === 'master');
  };
}

export function simulatorMonthLocalPlugin(env) {
  const authorize = authorizeSimulator(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY);
  return {
    name: 'pelegrini-simulador-vps-local',
    configureServer(server) {
      server.middlewares.use(createSimulatorMonthMiddleware({ authorize }));
    },
  };
}
