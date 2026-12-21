import type { InsightsBranch } from './daily-insight-types.ts';

export type PortalModule =
  | 'modulo_comercial'
  | 'modulo_dre'
  | 'modulo_operacional'
  | 'modulo_resumo'
  | 'modulo_variacao'
  | 'modulo_whatsapp';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bearerPattern = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i;
const companyCodes = new Set<unknown>(['1004', '10041', 1004, 10041]);
const maxPortalBodyBytes = 64 * 1024;
const portalTimeoutMs = 5_000;
type PortalFailure = 401 | 403 | 503;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function singleRow(value: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(value) && value.length === 1 && isRecord(value[0])) return value[0];
}

function portalOrigin(configuredUrl: string | undefined): URL | null {
  const url = configuredUrl && URL.parse(configuredUrl);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.href !== `${url.origin}/`) return null;
  return url;
}

async function readPortalJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('Missing portal response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let raw = '';
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return JSON.parse(raw + decoder.decode());
      bytes += part.value.byteLength;
      if (bytes > maxPortalBodyBytes) throw new Error('Portal response exceeds the limit');
      raw += decoder.decode(part.value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

class PortalLookupError extends Error {
  readonly status: PortalFailure;

  constructor(status: PortalFailure) {
    super('Portal lookup failed');
    this.status = status;
  }
}

export async function authorizePortal(
  authorization: readonly string[] | undefined,
  requiredModules: readonly PortalModule[],
  env: NodeJS.ProcessEnv,
  fetchPortal: typeof fetch,
  requestSignal: AbortSignal,
  branch?: InsightsBranch,
  validarEmpresaDoPerfil = false,
  consultarEstoqueMatriz?: (origin: URL, apiKey: string, signal: AbortSignal) => Promise<boolean>,
  exigirGerencial = false,
  identificarUsuario?: (id: string) => void,
  emailMasterObrigatorio?: string,
): Promise<PortalFailure | undefined> {
  if (authorization?.length !== 1 || authorization[0].length > 8192 + 'Bearer '.length) return 401;
  const bearer = bearerPattern.exec(authorization[0]);
  if (!bearer) return 401;

  const origin = portalOrigin(env.PORTAL_AUTH_URL);
  const apiKey = env.PORTAL_PUBLIC_KEY?.trim();
  if (!origin || !apiKey) return 503;

  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(portalTimeoutMs)]);
  const headers = { authorization: `Bearer ${bearer[1]}`, apikey: apiKey, accept: 'application/json' };

  const get = async (path: string, fields?: Record<string, string>): Promise<unknown> => {
    const url = new URL(path, origin);
    if (fields) url.search = new URLSearchParams(fields).toString();
    const reply = await fetchPortal(url, { method: 'GET', headers, signal, redirect: 'error', cache: 'no-store' });
    if (reply.status === 200) return readPortalJson(reply);

    void reply.body?.cancel().catch(() => {});
    if (reply.status === 401 || (path === '/auth/v1/user' && [400, 403].includes(reply.status))) {
      throw new PortalLookupError(401);
    }
    throw new PortalLookupError(reply.status === 403 ? 403 : 503);
  };

  try {
    const account = await get('/auth/v1/user');
    if (!isRecord(account) || typeof account.id !== 'string' || !uuidPattern.test(account.id) || typeof account.email !== 'string') {
      return 401;
    }
    const email = account.email.trim();
    if (!email || email.length > 254 || typeof account.email_confirmed_at !== 'string' || !account.email_confirmed_at.trim()) {
      return 403;
    }
    if (emailMasterObrigatorio && email.toLowerCase() !== emailMasterObrigatorio) return 403;

    const actor = account.id.toLowerCase();
    identificarUsuario?.(actor);
    const actorFilter = `eq.${actor}`;
    const select = requiredModules.join(',');
    const lerPerfil = () => get('/rest/v1/profiles', {
      user_id: actorFilter, select: branch ? 'cod_empresa_bi,filiais_permitidas,filial_id' : 'cod_empresa_bi',
    });
    const lerPermissoes = () => get('/rest/v1/user_module_permissions', { user_id: actorFilter, select });
    // RLS restringe as empresas visíveis. A decisão usa apenas a linha da empresa do perfil.
    const lerEscopo = () => Promise.all([
      lerPerfil(), lerPermissoes(), validarEmpresaDoPerfil ? get('/rest/v1/empresas', {
        cod_empresa_bi: 'in.(1004,10041)', select: 'cod_empresa_bi,' + select,
      }) : [],
    ]);
    const roles = get('/rest/v1/user_roles', { user_id: actorFilter, select: 'role' });
    // No gateway de relatórios, evita três esperas consecutivas por requisição.
    const escopoAntecipado = validarEmpresaDoPerfil ? Promise.allSettled([lerEscopo()]) : undefined;
    const papeis = await roles;
    if (!Array.isArray(papeis)) return 503;
    if (papeis.some((row) => isRecord(row) && row.role === 'master')) return;
    if (emailMasterObrigatorio) return 403;
    if (exigirGerencial && !papeis.some((row) => isRecord(row) && row.role === 'gerencial')) return 403;

    const leitura = (await escopoAntecipado)?.[0];
    if (leitura?.status === 'rejected') throw leitura.reason;
    const [profileRows, permissionRows, empresas] = leitura?.value ?? await lerEscopo();
    const profile = singleRow(profileRows);
    if (!profile || !companyCodes.has(profile.cod_empresa_bi)) return 403;
    if (branch) {
      if (String(profile.cod_empresa_bi) === '10041' && branch !== 'chevrolet') return 403;
      const branches = Array.isArray(profile.filiais_permitidas) ? profile.filiais_permitidas : [profile.filial_id];
      if (!branches.includes(branch)) return 403;
    }

    const permissions = singleRow(permissionRows);
    if (!Array.isArray(empresas)) return 503;
    const companyRows = empresas.filter(row => isRecord(row) && String(row.cod_empresa_bi) === String(profile.cod_empresa_bi));
    const company = singleRow(companyRows);
    if (companyRows.length > 1) return 503;
    if (validarEmpresaDoPerfil && !company) {
      // O cadastro 10041 pode herdar o módulo da matriz. A sessão do gerente
      // continua determinando tanto a filial quanto a permissão individual.
      if (consultarEstoqueMatriz && empresas.length === 0 && branch === 'chevrolet' &&
          String(profile.cod_empresa_bi) === '10041' && requiredModules.length === 1 &&
          requiredModules[0] === 'modulo_operacional' && permissions?.modulo_operacional === true &&
          papeis.some(row => isRecord(row) && row.role === 'gerencial')) {
        return await consultarEstoqueMatriz(origin, apiKey, signal) ? undefined : 403;
      }
      return 403;
    }
    if (!permissions || !requiredModules.some((module) => permissions[module] === true && (!validarEmpresaDoPerfil || company?.[module] === true))) return 403;
  } catch (error) {
    return error instanceof PortalLookupError ? error.status : 503;
  }
}
