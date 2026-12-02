import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
  ecommerceQueryKeys,
  useEcommerceData,
} from './useEcommerceData';
import type { EcommerceService } from '@/modules/ecommerce/ecommerceService';

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return function Wrapper({ children }: PropsWithChildren) {
    return createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

function createService(): EcommerceService {
  return {
    getSyncStatus: vi.fn().mockResolvedValue({status: 'idle'}),
    startSync: vi.fn().mockResolvedValue({status: 'running'}),
    startOAuth: vi.fn().mockResolvedValue({ authorizationUrl: 'https://auth.mercadolivre.com.br/authorization' }),
    getConnectionStatus: vi.fn().mockResolvedValue({
      state: 'not_configured',
      connection: { status: 'not_configured', message: 'Integração ainda não configurada.' },
      integration: {
        provider: 'mercado_livre',
        configured: false,
        clientIdConfigured: false,
        redirectUri: null,
        scopes: [],
        canConnect: false,
        canDisconnect: false,
      },
    }),
    getOverview: vi.fn().mockResolvedValue({
      state: 'not_configured',
      metrics: { activeListings: null, pendingOrders: null, syncedOrders: null },
      sync: { health: 'not_configured', lastSyncAt: null },
    }),
    getListings: vi.fn().mockResolvedValue({ state: 'not_configured', rows: [] }),
    getOrders: vi.fn().mockResolvedValue({ state: 'not_configured', rows: [] }),
  };
}

describe('useEcommerceData', () => {
  it('resolves Chevrolet selected inside Pelegrini to company 10041 for queries and OAuth', async () => {
    const service = createService();
    const { result } = renderHook(
      () => useEcommerceData({ branch: 'chevrolet', companyCode: '1004', service }),
      { wrapper: createWrapper() },
    );
    await waitFor(() => expect(service.getConnectionStatus).toHaveBeenCalledWith({ branch: 'chevrolet', companyCode: '10041' }));
    await result.current.startOAuth();
    expect(service.startOAuth).toHaveBeenCalledWith({ branch: 'chevrolet', companyCode: '10041' });
    expect(result.current.queryKeys.connection).toEqual([...ecommerceQueryKeys.connection('10041', 'chevrolet'),'reader-1']);
  });
  it('keeps all ecommerce queries disabled outside the Chevrolet branch', async () => {
    const service = createService();
    const { result } = renderHook(
      () => useEcommerceData({ branch: 'transmissao', companyCode: '1004', service }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.connection.fetchStatus).toBe('idle'));

    expect(service.getConnectionStatus).not.toHaveBeenCalled();
    expect(service.getOverview).not.toHaveBeenCalled();
    expect(service.getListings).not.toHaveBeenCalled();
    expect(service.getOrders).not.toHaveBeenCalled();
    expect(result.current.state).toBe('disabled');
  });

  it('uses stable branch-scoped keys and exposes the not-configured state', async () => {
    const service = createService();
    const { result } = renderHook(
      () => useEcommerceData({ branch: 'chevrolet', companyCode: '10041', service }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.state).toBe('not_configured'));

    expect(result.current.connection.data?.state).toBe('not_configured');
    expect(result.current.overview.data?.metrics.activeListings).toBeNull();
    expect(result.current.listings.data?.rows).toEqual([]);
    expect(result.current.orders.data?.rows).toEqual([]);
    expect(result.current.queryKeys).toEqual({
      connection: [...ecommerceQueryKeys.connection('10041', 'chevrolet'),'reader-1'],
      overview: [...ecommerceQueryKeys.overview('10041', 'chevrolet'),'reader-1','not_configured'],
      listings: [...ecommerceQueryKeys.listings('10041', 'chevrolet'),'reader-1','not_configured'],
      orders: [...ecommerceQueryKeys.orders('10041', 'chevrolet'),'reader-1','not_configured'],
    });
  });
});

vi.mock('@/contexts/AuthContext',()=>({useAuth:()=>({user:{id:'reader-1'},isMaster:false,isLoading:false})}));
