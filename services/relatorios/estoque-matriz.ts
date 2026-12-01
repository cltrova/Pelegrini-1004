const serviceEmail = 'servico-estoque@pelegrini.t2a.ia.br';

export function createStockModuleLookup(password: string, fetchPortal = globalThis.fetch) {
  let session: { token: string; expires: number } | undefined;
  let signingIn: Promise<void> | undefined;

  async function signIn(origin: URL, apiKey: string) {
    const reply = await fetchPortal(new URL('/auth/v1/token?grant_type=password', origin), {
      method: 'POST', headers: { apikey: apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({ email: serviceEmail, password }),
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(4_000),
    });
    if (!reply.ok) { await reply.body?.cancel(); throw new Error('Falha na autenticação da conta de Estoque'); }
    const data = await reply.json();
    if (data.user?.email !== serviceEmail || typeof data.access_token !== 'string' || !data.access_token ||
        !Number.isFinite(data.expires_in) || data.expires_in <= 5) throw new Error('Sessão técnica inválida');
    session = { token: data.access_token, expires: Date.now() + (Math.min(3600, data.expires_in) - 5) * 1000 };
  }

  return async (origin: URL, apiKey: string, signal: AbortSignal): Promise<boolean> => {
    if (!session || Date.now() >= session.expires) {
      signingIn ??= signIn(origin, apiKey).finally(() => { signingIn = undefined; });
      await signingIn;
    }
    const current = session!;
    const url = new URL('/rest/v1/empresas', origin);
    url.search = new URLSearchParams({ cod_empresa_bi: 'eq.1004', select: 'cod_empresa_bi,ativo,modulo_operacional' }).toString();
    const reply = await fetchPortal(url, { headers: { apikey: apiKey, authorization: 'Bearer ' + current.token },
      signal, redirect: 'error', cache: 'no-store' });
    if (!reply.ok) {
      if (reply.status === 401 && session === current) session = undefined;
      await reply.body?.cancel();
      throw new Error('Consulta da configuração de Estoque indisponível');
    }
    const rows = await reply.json();
    if (!Array.isArray(rows) || rows.length !== 1 || String(rows[0]?.cod_empresa_bi) !== '1004') return false;
    return rows[0].ativo === true && rows[0].modulo_operacional === true;
  };
}
