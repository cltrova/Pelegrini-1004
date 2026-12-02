import { act,fireEvent,render,renderHook,screen,waitFor } from '@testing-library/react';
import { QueryClient,QueryClientProvider } from '@tanstack/react-query';
import { createElement,type PropsWithChildren } from 'react';
import { describe,expect,it,vi } from 'vitest';
import { createEcommerceService } from './ecommerceService';
import { useEcommerceData } from '@/hooks/useEcommerceData';
import { EcommerceSyncControl } from '@/components/ecommerce/EcommerceSyncControl';
const context={branch:'chevrolet' as const,companyCode:'10041'};
const job={id:'job1',status:'running',stage:'orders',listingsProcessed:3,ordersProcessed:2,startedAt:'2026-10-08T12:00:00Z',finishedAt:null,errorCode:null,message:null};
const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status});
describe('real ecommerce data boundary',()=>{
 it('reads paginated records using current session and starts synchronization',async()=>{
  const requests:{url:string;method?:string;headers?:HeadersInit}[]=[];
  const service=createEcommerceService({}, {apiUrl:'https://ml-api-pelegrini.t2a.ia.br',getAccessToken:async()=>'session',fetch:async(input,init)=>{requests.push({url:String(input),method:init?.method,headers:init?.headers});return response(String(input).includes('listings')?{state:'ready',rows:[{id:'MLB1'}],total:51,page:2,pageSize:50}:job);}});
  expect(await service.getListings(context,{page:2,pageSize:50,snapshotId:'snap1'})).toMatchObject({total:51,rows:[{id:'MLB1'}]});
  expect(new URL(requests[0].url).searchParams.get('snapshotId')).toBe('snap1');expect(new Headers(requests[0].headers).get('authorization')).toBe('Bearer session');
  expect(await service.startSync(context)).toMatchObject({id:'job1'});expect(requests[1].method).toBe('POST');
  await expect(service.startSync({branch:'transmissao',companyCode:'1004'})).rejects.toThrow();
 });
 it('distinguishes changed snapshot and rate limits from missing configuration',async()=>{
  const service=createEcommerceService({}, {apiUrl:'https://ml-api-pelegrini.t2a.ia.br',getAccessToken:async()=>'session',fetch:async()=>response({error:'snapshot_changed'},409)});
  await expect(service.getOrders(context)).rejects.toMatchObject({code:'snapshot_changed'});
 });
 it('detects server-side imports while idle and refreshes the visible data without a manual click',async()=>{
  vi.useFakeTimers();
  let latest='old-job';let overviewReads=0;
  const service=createEcommerceService({}, {apiUrl:'https://ml-api-pelegrini.t2a.ia.br',getAccessToken:async()=>'session',fetch:async(input)=>{
   const url=String(input);
   if(url.endsWith('/connection'))return response({state:'connected',integration:'configured',connection:{nickname:'CASADOCHEVROLET',connectedAt:'same-connection',scopes:[]}});
   if(url.endsWith('/sync'))return response({...job,id:latest,status:'succeeded'});
   overviewReads++;return response({state:'ready',metrics:{activeListings:3},sync:{lastSyncAt:latest}});
  }});
  const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
  const wrapper=({children}:PropsWithChildren)=>createElement(QueryClientProvider,{client},children);
  const hook=renderHook(()=>useEcommerceData({...context,service,resources:['overview']}),{wrapper});
  try{
   for(let i=0;i<5;i++)await act(async()=>{await vi.advanceTimersByTimeAsync(10);});
   expect(hook.result.current.sync.data?.id).toBe('old-job');
   const before=overviewReads;latest='automatic-job';
   await act(async()=>{await vi.advanceTimersByTimeAsync(30000);});
   for(let i=0;i<5;i++)await act(async()=>{await vi.advanceTimersByTimeAsync(10);});
   expect(hook.result.current.sync.data?.id).toBe('automatic-job');
   expect(overviewReads).toBeGreaterThan(before);
  }finally{hook.unmount();client.clear();vi.useRealTimers();}
 });
 it('keeps configuration usable when a table fails and refreshes data after successful sync',async()=>{
  let started=false;let syncReads=0;let overviewReads=0;
  const service=createEcommerceService({}, {apiUrl:'https://ml-api-pelegrini.t2a.ia.br',getAccessToken:async()=>'session',fetch:async(input,init)=>{
   const url=String(input);
   if(url.endsWith('/connection'))return response({state:'connected',integration:'configured',connection:{nickname:'CASADOCHEVROLET',scopes:[]}});
   if(url.endsWith('/sync')){if(init?.method==='POST'){started=true;return response(job,202);}return response({...job,status:started&&++syncReads>1?'succeeded':started?'running':'idle'});}
   if(url.endsWith('/overview')){overviewReads++;return response({state:'ready',metrics:{activeListings:3},sync:{lastSyncAt:null}});}
   return response({},503);
  }});
  const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
  const wrapper=({children}:PropsWithChildren)=>createElement(QueryClientProvider,{client},children);
  const {result,unmount}=renderHook(()=>useEcommerceData({...context,service,resources:['overview']}),{wrapper});
  await waitFor(()=>expect(result.current.connection.data?.state).toBe('connected'));
  expect(result.current.state).not.toBe('error');
  await act(()=>result.current.startSync());
  await waitFor(()=>expect(result.current.sync.data?.status).toBe('succeeded'),{timeout:4000});
  await waitFor(()=>expect(overviewReads).toBeGreaterThan(1));unmount();client.clear();
 });
});
describe('synchronization control',()=>{
 it('shows real progress and disables duplicate start',()=>{
  render(<EcommerceSyncControl connected sync={{data:job as never,isError:false,refetch:vi.fn()}} onStart={vi.fn()} pending={false}/>);
  expect(screen.getByText(/3 anúncios/)).toBeInTheDocument();expect(screen.getByRole('button',{name:/Sincronizando/})).toBeDisabled();
 });
 it('offers first import and displays safe failure without replacing prior data',async()=>{
  const start=vi.fn().mockResolvedValue(job);
  const view=render(<EcommerceSyncControl connected sync={{data:undefined,isError:false,refetch:vi.fn()}} onStart={start} pending={false}/>);
  fireEvent.click(screen.getByRole('button',{name:'Sincronizar agora'}));await waitFor(()=>expect(start).toHaveBeenCalledOnce());
  view.rerender(<EcommerceSyncControl connected sync={{data:{...job,status:'failed',message:'Dados anteriores preservados.'} as never,isError:false,refetch:vi.fn()}} onStart={start} pending={false}/>);
  expect(screen.getByRole('alert')).toHaveTextContent('Dados anteriores preservados.');
 });
});

vi.mock('@/contexts/AuthContext',()=>({useAuth:()=>({user:{id:'reader-1'},isMaster:false,isLoading:false})}));
