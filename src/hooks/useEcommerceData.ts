import { useAuth } from '@/contexts/AuthContext';
import { useEffect,useRef } from 'react';
import { useMutation,useQuery,useQueryClient } from '@tanstack/react-query';
import { resolveCodEmpresaBiParam } from '@/utils/filialEndpoint';
import { ecommerceService,type EcommerceService,type EcommerceServiceContext } from '@/modules/ecommerce/ecommerceService';
import type { EcommerceBranch,EcommercePageRequest } from '@/modules/ecommerce/ecommerceTypes';
export const ecommerceQueryKeys={
 connection:(company:string|null|undefined,branch:EcommerceBranch)=>['ecommerce','connection',company??'unknown',branch] as const,
 overview:(company:string|null|undefined,branch:EcommerceBranch)=>['ecommerce','overview',company??'unknown',branch] as const,
 listings:(company:string|null|undefined,branch:EcommerceBranch,page?:EcommercePageRequest)=>['ecommerce','listings',company??'unknown',branch,...(page?[page.page,page.pageSize,page.snapshotId??'']:[])] as const,
 orders:(company:string|null|undefined,branch:EcommerceBranch,page?:EcommercePageRequest)=>['ecommerce','orders',company??'unknown',branch,...(page?[page.page,page.pageSize,page.snapshotId??'']:[])] as const,
};
type Resource='overview'|'listings'|'orders';
export interface UseEcommerceDataOptions {branch:EcommerceBranch|null|undefined;companyCode?:string|null;service?:EcommerceService;resources?:Resource[];listingsPage?:EcommercePageRequest;ordersPage?:EcommercePageRequest}
export type EcommerceDataState='disabled'|'loading'|'error'|'not_configured'|'ready';
export function useEcommerceData(options:UseEcommerceDataOptions) {
 const {user}=useAuth(); const userScope=user?.id??'anonymous';
 const service=options.service??ecommerceService;const client=useQueryClient();const enabled=options.branch==='chevrolet';const branch=options.branch??'transmissao';
 const context:EcommerceServiceContext={branch:'chevrolet',companyCode:resolveCodEmpresaBiParam({cod_empresa_bi:options.companyCode},options.branch)};
 const resources=options.resources??['overview','listings','orders'];
 const connectionKey=[...ecommerceQueryKeys.connection(context.companyCode,branch),userScope];
 const connection=useQuery({queryKey:connectionKey,queryFn:()=>service.getConnectionStatus(context),enabled,refetchInterval:60000,refetchOnWindowFocus:true});
 const connectionIdentity=connection.data?.state==='connected'?connection.data.connection.connectedAt??'connected':connection.data?.state??'pending';
 const scoped=(key:readonly unknown[])=>[...key,userScope,connectionIdentity];
 const keys={connection:connectionKey,overview:scoped(ecommerceQueryKeys.overview(context.companyCode,branch)),listings:scoped(ecommerceQueryKeys.listings(context.companyCode,branch,options.listingsPage)),orders:scoped(ecommerceQueryKeys.orders(context.companyCode,branch,options.ordersPage))};
 const requested=(r:Resource)=>enabled&&Boolean(connection.data)&&resources.includes(r);
 const priorIdentity=useRef(connectionIdentity);
 useEffect(()=>{const prior=priorIdentity.current;priorIdentity.current=connectionIdentity;if(prior===connectionIdentity)return;void client.cancelQueries({predicate:q=>q.queryKey[0]==='ecommerce'&&q.queryKey[1]!=='connection'&&q.queryKey[2]===context.companyCode&&q.queryKey[3]===branch&&q.queryKey[q.queryKey.length-1]===prior});},[connectionIdentity,client,context.companyCode,branch]);
 const overview=useQuery({queryKey:keys.overview,queryFn:()=>service.getOverview(context),enabled:requested('overview')});
 const listings=useQuery({queryKey:keys.listings,queryFn:()=>service.getListings(context,options.listingsPage),enabled:requested('listings'),retry:false});
 const orders=useQuery({queryKey:keys.orders,queryFn:()=>service.getOrders(context,options.ordersPage),enabled:requested('orders'),retry:false});
 const syncKey=['ecommerce','sync',context.companyCode,branch,userScope,connectionIdentity];
 const sync=useQuery({queryKey:syncKey,queryFn:()=>service.getSyncStatus(context),enabled:enabled&&connection.data?.state==='connected'&&Boolean(service.getSyncStatus),retry:1,refetchOnWindowFocus:true,refetchInterval:q=>q.state.fetchFailureCount>=3?60000:q.state.data?.status==='running'?2000:30000});
 const completed=useRef<string|null>(null);
 useEffect(()=>{const data=sync.data;if(!data?.id||data.status==='running'||data.status==='idle'||completed.current===data.id)return;completed.current=data.id;void client.invalidateQueries({predicate:q=>q.queryKey[0]==='ecommerce'&&q.queryKey[1]!=='sync'&&q.queryKey[2]===context.companyCode&&q.queryKey[3]===branch});},[sync.data,client,context.companyCode,branch]);
 const start=useMutation({mutationFn:()=>service.startSync(context),onSuccess:data=>{completed.current=null;client.setQueryData(syncKey,data);void client.invalidateQueries({queryKey:syncKey});}});
 const queries=[connection,...(resources.includes('overview')?[overview]:[]),...(resources.includes('listings')?[listings]:[]),...(resources.includes('orders')?[orders]:[])];
 let state:EcommerceDataState='disabled';
 if(enabled){if(queries.some(q=>q.isError))state='error';else if(queries.some(q=>q.isPending))state='loading';else if(queries.some(q=>q.data?.state==='not_configured'))state='not_configured';else state='ready';}
 return {connectionIdentity,connection,overview,listings,orders,sync,syncPending:start.isPending,startSync:()=>start.mutateAsync(),startOAuth:()=>service.startOAuth(context),queryKeys:keys,state};
}
export type EcommerceDataQueries=ReturnType<typeof useEcommerceData>;
