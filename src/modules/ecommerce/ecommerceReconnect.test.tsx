import {act,renderHook,waitFor} from '@testing-library/react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {createElement,type PropsWithChildren} from 'react';
import {it,expect,vi} from 'vitest';
import {useEcommerceData} from '@/hooks/useEcommerceData';
import type {EcommerceService} from './ecommerceService';
it('hides cached prior-account rows immediately and discards its delayed response on reconnect',async()=>{
 let account='A';let delayA=false;let resolveA!:(v:unknown)=>void;let resolveB!:(v:unknown)=>void;
 const data=(id:string)=>({state:'ready',rows:[{id}],total:1});
 const service={getConnectionStatus:vi.fn(async()=>({state:'connected',connection:{status:'connected',connectedAt:account},integration:{}})),getListings:vi.fn(async()=>account==='B'?new Promise(r=>{resolveB=r;}):delayA?new Promise(r=>{resolveA=r;}):data('A')),getSyncStatus:vi.fn(async()=>({status:'idle'}))} as unknown as EcommerceService;
 const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
 const wrapper=({children}:PropsWithChildren)=>createElement(QueryClientProvider,{client},children);
 const {result,unmount}=renderHook(()=>useEcommerceData({branch:'chevrolet',companyCode:'10041',resources:['listings'],service}),{wrapper});
 await waitFor(()=>expect(result.current.listings.data?.rows[0].id).toBe('A'));
 delayA=true;act(()=>{void result.current.listings.refetch();});await waitFor(()=>expect(resolveA).toBeDefined());
 account='B';await act(async()=>{await result.current.connection.refetch();});
 await waitFor(()=>expect(result.current.connection.data?.connection.connectedAt).toBe('B'));
 expect(result.current.listings.data?.rows.some(r=>r.id==='A')).not.toBe(true);
 await waitFor(()=>expect(resolveB).toBeDefined());
 await act(async()=>{resolveA(data('A-late'));});
 expect(result.current.listings.data?.rows.some(r=>r.id.startsWith('A'))).not.toBe(true);
 await act(async()=>{resolveB(data('B'));});await waitFor(()=>expect(result.current.listings.data?.rows[0].id).toBe('B'));
 unmount();client.clear();
});

vi.mock('@/contexts/AuthContext',()=>({useAuth:()=>({user:{id:'reader-1'},isMaster:false,isLoading:false})}));
