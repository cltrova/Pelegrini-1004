import { useAuth } from '@/contexts/AuthContext';
import { useQuery } from '@tanstack/react-query';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { useEcommerceData } from './useEcommerceData';
import { ecommerceService } from '@/modules/ecommerce/ecommerceService';
import { loadCollection } from '@/modules/ecommerce/ecommerceAnalytics';
export function useEcommerceWorkspace(resource:'overview'|'orders'|'listings') {
  const {isMaster,isLoading,user}=useAuth();
  const {filialAtiva,codEmpresaContexto}=useFilialSelecionada();
  const branch=filialAtiva==='chevrolet'?'chevrolet':'transmissao';
  const base=useEcommerceData({branch,companyCode:codEmpresaContexto,resources:[]});
  const connection=base.connection.data;
  const enabled=branch==='chevrolet'&&connection?.state==='connected';
  const context={branch:'chevrolet' as const,companyCode:'10041'};
  const version=[user?.id??'anonymous',base.connectionIdentity,connection?.connection.lastSyncAt??'not-synced'];
  const listings=useQuery({queryKey:['ecommerce','catalog','10041',branch,...version],enabled:enabled&&resource!=='orders',queryFn:({signal})=>loadCollection(p=>ecommerceService.getListings(context,p),signal),retry:1,staleTime:60000});
  const orders=useQuery({queryKey:['ecommerce','sales','10041',branch,...version],enabled:enabled&&resource!=='listings',queryFn:({signal})=>loadCollection(p=>ecommerceService.getOrders(context,p),signal),retry:1,staleTime:60000});
  const queries=resource==='overview'?[listings,orders]:resource==='orders'?[orders]:[listings];
  const mismatch=resource==='overview'&&listings.data?.state==='ready'&&orders.data?.state==='ready'&&listings.data.snapshotId!==orders.data.snapshotId;
  const state=base.connection.isError||queries.some(q=>q.isError||q.data?.state==='error')||mismatch?'error':base.connection.isPending?'loading':!enabled||queries.some(q=>q.data?.state==='disconnected'||q.data?.state==='not_configured')?'disconnected':queries.some(q=>q.isPending)?'loading':queries.some(q=>q.data?.state==='not_synced')?'not_synced':'ready';
  return {canManageIntegration:isMaster&&!isLoading,base,state,orders:orders.data?.rows??[],listings:listings.data?.rows??[],lastSyncAt:orders.data?.lastSyncAt??listings.data?.lastSyncAt??connection?.connection.lastSyncAt??null,refresh:()=>Promise.all([base.connection.refetch(),...queries.map(q=>q.refetch())]),error:mismatch?'Os dados foram atualizados. Recarregue para consultar a mesma versão.':queries.find(q=>q.error)?.error?.message??base.connection.error?.message};
}
export type EcommerceWorkspace=ReturnType<typeof useEcommerceWorkspace>;
