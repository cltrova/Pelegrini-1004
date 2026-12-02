import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { EcommerceSyncJob } from '@/modules/ecommerce/ecommerceTypes';
interface Props { connected:boolean; sync?:{data?:EcommerceSyncJob;isError:boolean;refetch:()=>unknown}; onStart?:()=>Promise<unknown>; pending?:boolean }
export function EcommerceSyncControl({connected,sync,onStart,pending=false}:Props) {
 const [error,setError]=useState<string|null>(null);const running=sync?.data?.status==='running';
 const stages={listings:'Importando anúncios',orders:'Importando pedidos',publishing:'Concluindo importação'};
 async function start(){setError(null);try{await onStart?.();}catch(e){setError(e instanceof Error?e.message:'Não foi possível iniciar a sincronização.');}}
 if(!connected)return null;
 return <section className="ec-sync" aria-label="Sincronização do Mercado Livre">
  <div className="ec-sync-main"><div><h2 className="font-semibold">Sincronização</h2><p className="text-sm text-muted-foreground">Catálogo e pedidos disponíveis dos últimos 12 meses. Histórico já importado é preservado.</p></div>
   <button className="ec-button ec-button-primary" onClick={()=>void start()} disabled={pending||running||!onStart}><RefreshCw className={running?'animate-spin':''}/>{running?'Sincronizando...':'Sincronizar agora'}</button></div>
  {running&&<p role="status" className="text-sm">{stages[sync.data.stage??'listings']} · {sync.data.listingsProcessed} anúncios · {sync.data.ordersProcessed} pedidos</p>}
  {sync?.data?.status==='succeeded'&&<p role="status" className="ec-sync-success">Importação concluída.</p>}
  {(!sync?.data||sync.data.status==='idle')&&<p className="text-sm text-muted-foreground">Inicie a importação para exibir os dados da conta conectada.</p>}
  {(error||sync?.data?.status==='failed'||sync?.data?.status==='interrupted')&&<p role="alert" className="ec-sync-error">{error??sync?.data?.message??'A importação não foi concluída. Tente novamente.'}</p>}
  {sync?.isError&&<div role="alert" className="text-sm text-destructive">Não foi possível consultar o andamento. A importação pode continuar no servidor. <Button variant="outline" onClick={()=>void sync.refetch()}>Consultar andamento</Button></div>}
 </section>;
}
