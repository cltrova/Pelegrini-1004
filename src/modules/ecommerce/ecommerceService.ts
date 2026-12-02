import type { EcommerceSyncJob,EcommercePageRequest } from './ecommerceTypes';
import type {
  EcommerceBranch,
  EcommerceConnectionResponse,
  EcommerceIntegrationMetadata,
  EcommerceListingsResponse,
  EcommerceOAuthStartResponse,
  EcommerceOrdersResponse,
  EcommerceOverviewResponse,
} from './ecommerceTypes';
import { supabase } from '@/integrations/supabase/client';

export interface EcommerceServiceContext {
  branch: EcommerceBranch;
  companyCode?: string | null;
}

export interface EcommerceService {
  getConnectionStatus(context: EcommerceServiceContext): Promise<EcommerceConnectionResponse>;
  getSyncStatus(context: EcommerceServiceContext): Promise<EcommerceSyncJob>;
  startSync(context: EcommerceServiceContext): Promise<EcommerceSyncJob>;
  startOAuth(context: EcommerceServiceContext): Promise<EcommerceOAuthStartResponse>;
  getOverview(context: EcommerceServiceContext): Promise<EcommerceOverviewResponse>;
  getListings(context: EcommerceServiceContext, page?: EcommercePageRequest): Promise<EcommerceListingsResponse>;
  getOrders(context: EcommerceServiceContext, page?: EcommercePageRequest): Promise<EcommerceOrdersResponse>;
}

export class EcommerceApiError extends Error { constructor(public readonly code:string,message:string){super(message);} }

export type EcommerceTransport = Partial<EcommerceService>;

export interface EcommerceServiceOptions {
  apiUrl?: string;
  fetch?: typeof fetch;
  getAccessToken?: () => Promise<string | null>;
}

const notConfiguredIntegration: EcommerceIntegrationMetadata = {
  provider: 'mercado_livre',
  configured: false,
  clientIdConfigured: false,
  redirectUri: null,
  scopes: [],
  canConnect: false,
  canDisconnect: false,
  message: 'A integração com o Mercado Livre ainda não foi configurada.',
};

function configuredApiUrl(apiUrl: string | undefined): string | null {
  if (!apiUrl) return null;
  try {
    const url = new URL(apiUrl);
    if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

function assertSafeAuthorizationUrl(value: unknown): string {
  if (typeof value !== 'string') throw new Error('URL de autorização inválida.');
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== 'https://auth.mercadolivre.com.br'
    || url.pathname !== '/authorization' || url.username || url.password) {
    throw new Error('Destino de autorização não permitido.');
  }
  return url.toString();
}

export function createEcommerceService(
  transport: EcommerceTransport = {},
  options: EcommerceServiceOptions = {},
): EcommerceService {
  const apiUrl = configuredApiUrl(options.apiUrl ?? import.meta.env.VITE_MERCADOLIVRE_API_URL);
  const fetchImpl = options.fetch ?? fetch;
  const getAccessToken = options.getAccessToken ?? (async () => {
    const { data, error } = await supabase.auth.getSession();
    if (error) throw new Error('Não foi possível validar sua sessão.');
    return data.session?.access_token ?? null;
  });

  async function apiRequest(path: string, method: 'GET' | 'POST') {
    if (!apiUrl) throw new Error('API do Mercado Livre indisponível.');
    const token = await getAccessToken();
    if (!token) throw new Error('Sua sessão expirou. Entre novamente no sistema.');
    const response = await fetchImpl(`${apiUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
    if (!response.ok) {
      if (response.status === 401) throw new Error('Sua sessão expirou. Entre novamente no sistema.');
      if (response.status === 403) throw new Error('Seu usuário não tem permissão para esta integração.');
      const payload=await response.json().catch(()=>({}));
      const code=typeof payload.error==='string'?payload.error:'unavailable';
      const messages:Record<string,string>={snapshot_changed:'Os dados foram atualizados. Voltando à primeira página.',rate_limited:'Aguarde um minuto antes de sincronizar novamente.',not_connected:'Conecte a conta do Mercado Livre.',not_configured:'A integração ainda não foi configurada no servidor.'};
      throw new EcommerceApiError(code,messages[code]??'Não foi possível consultar a integração. Tente novamente.');
    }
    return response.json() as Promise<Record<string, unknown>>;
  }

  function available(context:EcommerceServiceContext){return context.branch==='chevrolet'&&context.companyCode==='10041'&&Boolean(apiUrl);}
  function assertScope(context:EcommerceServiceContext){if(!available(context))throw new Error('Sincronização disponível somente para a Casa do Chevrolet com API configurada.');}
  function pageUrl(resource:string,page?:EcommercePageRequest){const params=new URLSearchParams({page:String(page?.page??1),pageSize:String(page?.pageSize??50)});if(page?.snapshotId)params.set('snapshotId',page.snapshotId);return '/api/mercadolivre/'+resource+'?'+params;}
  return {
    getConnectionStatus: async (context) => {
      if (transport.getConnectionStatus) return transport.getConnectionStatus(context);
      if (context.branch !== 'chevrolet' || context.companyCode !== '10041' || !apiUrl) {
        return {
          state: 'not_configured',
          connection: {
            status: 'not_configured',
            lastSyncAt: null,
            message: 'A integração com o Mercado Livre ainda não foi configurada.',
          },
          integration: { ...notConfiguredIntegration },
        };
      }
      const response = await apiRequest('/api/mercadolivre/connection', 'GET');
      const backendConnection = response.connection as Record<string, unknown> | null;
      const isConfigured = response.integration === 'configured';
      const state = response.state === 'connected' ? 'connected' : 'disconnected';
      return {
        state: isConfigured ? state : 'not_configured',
        connection: backendConnection ? {
          status: state,
          accountName: typeof backendConnection.nickname === 'string' ? backendConnection.nickname : undefined,
          connectedAt: typeof backendConnection.connectedAt === 'string' ? backendConnection.connectedAt : undefined,
          lastSyncAt: typeof backendConnection.lastSyncAt === 'string' ? backendConnection.lastSyncAt : null,
        } : {
          status: isConfigured ? 'disconnected' : 'not_configured',
          lastSyncAt: null,
          message: isConfigured ? undefined : 'A integração ainda não foi configurada no servidor.',
        },
        integration: {
          provider: 'mercado_livre',
          configured: isConfigured,
          clientIdConfigured: isConfigured,
          redirectUri: typeof response.redirectUri === 'string' ? response.redirectUri : null,
          scopes: Array.isArray(backendConnection?.scopes)
            ? backendConnection.scopes.filter((scope): scope is string => typeof scope === 'string') : [],
          canConnect: isConfigured,
          canDisconnect: false,
          message: isConfigured ? undefined : 'Cadastre as credenciais da aplicação no servidor.',
        },
      };
    },
    startOAuth: async (context) => {
      if (transport.startOAuth) {
        const result = await transport.startOAuth(context);
        return { authorizationUrl: assertSafeAuthorizationUrl(result.authorizationUrl) };
      }
      if (context.branch !== 'chevrolet' || context.companyCode !== '10041') {
        throw new Error('A conexão está disponível somente para a Casa do Chevrolet.');
      }
      const response = await apiRequest('/api/mercadolivre/oauth/start', 'POST');
      return { authorizationUrl: assertSafeAuthorizationUrl(response.authorizationUrl) };
    },
    getSyncStatus: async(context) => {
      if(transport.getSyncStatus)return transport.getSyncStatus(context);
      assertScope(context);return await apiRequest('/api/mercadolivre/sync','GET') as unknown as EcommerceSyncJob;
    },
    startSync: async(context) => {
      assertScope(context);if(transport.startSync)return transport.startSync(context);
      return await apiRequest('/api/mercadolivre/sync','POST') as unknown as EcommerceSyncJob;
    },
    getOverview: async(context) => {
      if(transport.getOverview)return transport.getOverview(context);
      if(!available(context))return {state:'not_configured',metrics:{activeListings:null,pendingOrders:null,syncedOrders:null},sync:{health:'not_configured',lastSyncAt:null}};
      const result=await apiRequest('/api/mercadolivre/overview','GET');
      const sync=result.sync as Record<string,unknown>;
      return {...result,sync:{...sync,health:sync.status==='failed'||sync.status==='interrupted'?'error':sync.lastSyncAt?'healthy':'stale'}} as unknown as EcommerceOverviewResponse;
    },
    getListings: async(context,page) => {
      if(transport.getListings)return transport.getListings(context,page);
      if(!available(context))return {state:'not_configured',rows:[]};
      return await apiRequest(pageUrl('listings',page),'GET') as unknown as EcommerceListingsResponse;
    },
    getOrders: async(context,page) => {
      if(transport.getOrders)return transport.getOrders(context,page);
      if(!available(context))return {state:'not_configured',rows:[]};
      return await apiRequest(pageUrl('orders',page),'GET') as unknown as EcommerceOrdersResponse;
    },
  };
}

export const ecommerceService = createEcommerceService();
