import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: vi.fn(async () => ({ data: { session: { access_token: 'current-user-session' } }, error: null })) } },
}));

const context = { branch: 'chevrolet' as const, companyCode: '10041' };
const response = {
  integration: 'configured', state: 'connected',
  connection: { nickname: 'CASADOCHEVROLET', connectedAt: '2026-10-08T12:54:00.915Z', lastSyncAt: '2026-10-26T11:11:39.209Z', scopes: ['read'] },
};

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

describe('published ecommerce connection regression', () => {
  it('uses the configured backend and existing session instead of a fixed not-configured response', async () => {
    vi.stubEnv('VITE_MERCADOLIVRE_API_URL', 'https://ml-api-pelegrini.t2a.ia.br');
    const request = vi.fn(async () => new Response(JSON.stringify(response), { status: 200 }));
    vi.stubGlobal('fetch', request);
    const { ecommerceService } = await import('./ecommerceService');
    const result = await ecommerceService.getConnectionStatus(context);
    expect(result.state).toBe('connected');
    expect(result.connection.accountName).toBe('CASADOCHEVROLET');
    expect(result.connection.connectedAt).toBe(response.connection.connectedAt);
    expect(request).toHaveBeenCalledWith('https://ml-api-pelegrini.t2a.ia.br/api/mercadolivre/connection', expect.objectContaining({ headers: expect.objectContaining({ authorization: 'Bearer current-user-session' }) }));
  });

  it('reports temporary backend failures as errors without claiming the account was disconnected', async () => {
    vi.stubEnv('VITE_MERCADOLIVRE_API_URL', 'https://ml-api-pelegrini.t2a.ia.br');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
    const { ecommerceService } = await import('./ecommerceService');
    await expect(ecommerceService.getConnectionStatus(context)).rejects.toThrow('Não foi possível consultar');
  });

  it('does not request Chevrolet data from a Transmission context', async () => {
    vi.stubEnv('VITE_MERCADOLIVRE_API_URL', 'https://ml-api-pelegrini.t2a.ia.br');
    const request = vi.fn(); vi.stubGlobal('fetch', request);
    const { ecommerceService } = await import('./ecommerceService');
    await ecommerceService.getConnectionStatus({ branch: 'transmissao', companyCode: '1004' });
    expect(request).not.toHaveBeenCalled();
  });
});
