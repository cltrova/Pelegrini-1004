export type EcommerceBranch = 'chevrolet' | 'transmissao';

export type MercadoLivreConnectionStatus =
  | 'connected'
  | 'disconnected'
  | 'not_configured'
  | 'error';

export type EcommerceSyncHealth = 'healthy' | 'stale' | 'error' | 'not_configured';

export type EcommerceResourceState = 'ready' | 'not_configured' | 'error' | 'not_synced' | 'disconnected';

export interface EcommerceConnection {
  status: MercadoLivreConnectionStatus;
  accountName?: string;
  connectedAt?: string;
  lastSyncAt?: string | null;
  message?: string;
}

export interface EcommerceSyncState {
  health: EcommerceSyncHealth;
  lastSyncAt: string | null;
  message?: string;
}

export interface EcommerceOverviewMetrics {
  activeListings: number | null;
  pendingOrders: number | null;
  syncedOrders: number | null;
}

export interface EcommerceIntegrationMetadata {
  provider: 'mercado_livre';
  configured: boolean;
  clientIdConfigured: boolean;
  redirectUri: string | null;
  scopes: readonly string[];
  canConnect: boolean;
  canDisconnect: boolean;
  message?: string;
}

export interface EcommerceConnectionResponse {
  state: MercadoLivreConnectionStatus;
  connection: EcommerceConnection;
  integration: EcommerceIntegrationMetadata;
}

export interface EcommerceOAuthStartResponse {
  authorizationUrl: string;
}

export type EcommerceListingStatus = 'active' | 'paused' | 'closed' | 'unknown';

export interface EcommerceListingRow {
  id: string;
  title: string;
  sku: string | null;
  status: EcommerceListingStatus;
  price: number | null;
  currencyId?: string | null;
  hasVariations?: boolean;
  stock: number | null;
  updatedAt: string | null;
}

export interface EcommerceOrderRow {
  id: string;
  buyerName: string | null;
  status: 'paid' | 'pending' | 'cancelled' | 'unknown';
  total: number | null;
  netReceivedAmount?: number | null;
  currencyId?: string | null;
  paymentStatus: 'approved' | 'pending' | 'refunded' | 'partial_refund' | 'unknown';
  createdAt: string | null;
}

export interface EcommerceOverviewResponse {
  state: EcommerceResourceState;
  metrics: EcommerceOverviewMetrics;
  sync: EcommerceSyncState;
}

export interface EcommerceListingsResponse extends EcommercePageMetadata {
  state: EcommerceResourceState;
  rows: EcommerceListingRow[];
}

export interface EcommerceOrdersResponse extends EcommercePageMetadata {
  state: EcommerceResourceState;
  rows: EcommerceOrderRow[];
}

export interface EcommercePageRequest { page:number; pageSize:number; snapshotId?:string }
export interface EcommercePageMetadata { total?:number; page?:number; pageSize?:number; snapshotId?:string|null; lastSyncAt?:string|null }
export interface EcommerceSyncJob { id:string|null;status:'idle'|'running'|'succeeded'|'failed'|'interrupted';stage:'listings'|'orders'|'publishing'|null;listingsProcessed:number;ordersProcessed:number;startedAt:string|null;finishedAt:string|null;errorCode:string|null;message:string|null }
export function formatMarketplaceMoney(value:number|null,currencyId?:string|null):string {
 if(value===null)return '—';if(!currencyId||!/^[A-Z]{3}$/.test(currencyId))return value.toLocaleString('pt-BR')+' (moeda indisponível)';
 try{return new Intl.NumberFormat('pt-BR',{style:'currency',currency:currencyId}).format(value);}catch{return value.toLocaleString('pt-BR')+' '+currencyId;}
}
