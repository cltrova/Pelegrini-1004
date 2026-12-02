import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { type PropsWithChildren } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useEcommerceWorkspace } from './useEcommerceWorkspace';

const mocks=vi.hoisted(()=>({identity:'a',branch:'chevrolet',getOrders:vi.fn(),getListings:vi.fn()}));
vi.mock('@/contexts/FilialSelecionadaContext',()=>({useFilialSelecionada:()=>({filialAtiva:mocks.branch,codEmpresaContexto:'1004'})}));
vi.mock('./useEcommerceData',()=>({useEcommerceData:()=>({connectionIdentity:mocks.identity,connection:{data:{state:'connected',connection:{lastSyncAt:'2026-10-08T13:00:00Z'}},refetch:vi.fn()}})}));
vi.mock('@/modules/ecommerce/ecommerceService',()=>({ecommerceService:{getOrders:(...args:unknown[])=>mocks.getOrders(...args),getListings:(...args:unknown[])=>mocks.getListings(...args)}}));
const snapshot=(id='a')=>({state:'ready',rows:[{id}],total:1,page:1,pageSize:100,snapshotId:id,lastSyncAt:'2026-10-08T13:00:00Z'});
function wrapper(){const client=new QueryClient({defaultOptions:{queries:{retry:false}}});return ({children}:PropsWithChildren)=><QueryClientProvider client={client}>{children}</QueryClientProvider>;}
beforeEach(()=>{mocks.identity='a';mocks.branch='chevrolet';mocks.getOrders.mockReset().mockResolvedValue(snapshot());mocks.getListings.mockReset().mockResolvedValue(snapshot());});
it('does not show zero metrics for a disconnected resource',async()=>{
 mocks.getOrders.mockResolvedValue({state:'disconnected',rows:[]});
 const {result}=renderHook(()=>useEcommerceWorkspace('orders'),{wrapper:wrapper()});
 await waitFor(()=>expect(result.current.state).toBe('disconnected'));
});
it('rejects overview resources from different snapshots',async()=>{
 mocks.getListings.mockResolvedValue(snapshot('b'));
 const {result}=renderHook(()=>useEcommerceWorkspace('overview'),{wrapper:wrapper()});
 await waitFor(()=>expect(result.current.state).toBe('error'));
});
it('hides the previous account rows while a new connection loads',async()=>{
 const {result,rerender}=renderHook(()=>useEcommerceWorkspace('orders'),{wrapper:wrapper()});
 await waitFor(()=>expect(result.current.state).toBe('ready'));
 mocks.identity='b';mocks.getOrders.mockImplementation(()=>new Promise(()=>{}));rerender();
 expect(result.current.state).toBe('loading');expect(result.current.orders).toEqual([]);
});
it('does not fetch collections outside Casa do Chevrolet',()=>{
 mocks.branch='transmissao';renderHook(()=>useEcommerceWorkspace('overview'),{wrapper:wrapper()});
 expect(mocks.getOrders).not.toHaveBeenCalled();expect(mocks.getListings).not.toHaveBeenCalled();
});

vi.mock('@/contexts/AuthContext',()=>({useAuth:()=>({isMaster:true,isLoading:false})}));
