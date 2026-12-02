import type { EcommerceOrderRow, EcommerceListingRow, EcommercePageRequest, EcommercePageMetadata, EcommerceResourceState } from './ecommerceTypes';
export type OrderFilter = 'all' | 'approved' | 'paid' | 'pending' | 'cancelled' | 'attention';
export type Collection<T> = EcommercePageMetadata & { state:EcommerceResourceState; rows:T[] };
export async function loadCollection<T extends {id:string}>(getPage:(p:EcommercePageRequest)=>Promise<Collection<T>>, signal:AbortSignal):Promise<Collection<T>> {
  const check=()=>{if(signal.aborted)throw new Error('Consulta cancelada.');};
  check();const first=await getPage({page:1,pageSize:100});check();
  if(first.state!=='ready')return first;
  const total=first.total, size=first.pageSize;
  if(!Number.isInteger(total)||total!<0||!Number.isInteger(size)||size!<1||!first.snapshotId)throw new Error('Não foi possível validar o conjunto completo de dados.');
  const rows=[...first.rows];const ids=new Set(rows.map(r=>r.id));
  if(ids.size!==rows.length||rows.length>total!||(rows.length===0&&total!>0))throw new Error('A consulta retornou dados incompletos.');
  for(let page=2;rows.length<total!;page++) {
    check();const next=await getPage({page,pageSize:size!,snapshotId:first.snapshotId});check();
    if(next.state!=='ready'||next.snapshotId!==first.snapshotId||next.total!==total||next.page!==page||next.pageSize!==size||!next.rows.length)throw new Error('Os dados mudaram durante a consulta. Atualize o painel.');
    for(const row of next.rows){if(ids.has(row.id))throw new Error('A consulta retornou registros repetidos.');ids.add(row.id);rows.push(row);}
    if(rows.length>total!)throw new Error('A consulta retornou um total inconsistente.');
  }
  return {...first,rows};
}
const dayFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'});
export function businessDay(value:string):string {
  const d=new Date(value);if(!Number.isFinite(d.getTime()))return '';
  const parts=dayFormatter.formatToParts(d);const part=(type:string)=>parts.find(p=>p.type===type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
export function periodStart(anchor:string,days:number):string {
  const end=businessDay(anchor);if(!end)return '';
  const d=new Date(end+'T12:00:00Z');d.setUTCDate(d.getUTCDate()-(days-1));return d.toISOString().slice(0,10);
}
export const isApproved=(r:EcommerceOrderRow)=>r.status==='paid'&&r.paymentStatus==='approved';
export function filterOrders(rows:EcommerceOrderRow[],options:{days:number;anchor:string;search:string;status:OrderFilter;date?:string;currency?:string}):EcommerceOrderRow[] {
  const from=periodStart(options.anchor,options.days),to=businessDay(options.anchor),term=options.search.trim().toLocaleLowerCase('pt-BR');
  return rows.filter(r=>{
    const day=r.createdAt?businessDay(r.createdAt):'';
    return (options.days===0||day>=from)&&day<=to&&Boolean(day)&&(!options.date||day===options.date)
      &&(!options.currency||!r.currencyId||r.currencyId===options.currency)
      &&(!term||`${r.id} ${r.buyerName??''}`.toLocaleLowerCase('pt-BR').includes(term))
      &&(options.status==='all'||options.status==='approved'&&isApproved(r)||options.status===r.status||options.status==='attention'&&['unknown','partial_refund'].includes(r.paymentStatus));
  });
}
export function summarizeOrders(rows:EcommerceOrderRow[],currency:string) {
  const monetary=rows.filter(r=>r.currencyId===currency&&isApproved(r));
  const known=monetary.filter(r=>r.total!==null&&Number.isFinite(r.total)&&r.total>=0);
  const gross=known.reduce((sum,r)=>sum+Math.round(r.total!*100),0)/100;
  const netKnown=monetary.filter(r=>typeof r.netReceivedAmount==='number'&&Number.isFinite(r.netReceivedAmount));
  const netMissing=monetary.length-netKnown.length;
  const net=netMissing?null:netKnown.reduce((sum,r)=>sum+Math.round(r.netReceivedAmount!*100),0)/100;
  const cancelled=rows.filter(r=>r.status==='cancelled').length;
  return {gross,net,netMissing,average:known.length?gross/known.length:null,approved:monetary.length,count:rows.length,cancelled,cancellationRate:rows.length?cancelled/rows.length*100:0,missingAmounts:monetary.length-known.length,attention:rows.filter(r=>['unknown','partial_refund'].includes(r.paymentStatus)).length,pending:rows.filter(r=>r.status==='pending').length};
}
export function listingSignals(rows:EcommerceListingRow[]) {
  return {total:rows.length,active:rows.filter(r=>r.status==='active').length,paused:rows.filter(r=>r.status==='paused').length,closed:rows.filter(r=>r.status==='closed').length,zero:rows.filter(r=>r.status==='active'&&r.stock===0).length,low:rows.filter(r=>r.status==='active'&&r.stock!==null&&r.stock>0&&r.stock<=5).length,unknown:rows.filter(r=>r.status==='active'&&r.stock===null).length};
}
export function salesSeries(rows:EcommerceOrderRow[],currency:string,anchor:string,days:number) {
  const end=businessDay(anchor);const start=periodStart(anchor,days);if(!start||!end)return [];
  const totals=new Map<string,{value:number;orders:number}>();
  for(const r of rows){if(!r.createdAt||r.currencyId!==currency||!isApproved(r))continue;const day=businessDay(r.createdAt);const prev=totals.get(day)??{value:0,orders:0};if(r.total!==null&&Number.isFinite(r.total)&&r.total>=0)prev.value+=Math.round(r.total*100)/100;prev.orders++;totals.set(day,prev);}
  const result=[];for(let d=new Date(start+'T12:00:00Z');d.toISOString().slice(0,10)<=end;d.setUTCDate(d.getUTCDate()+1)){const day=d.toISOString().slice(0,10);const amount=totals.get(day)??{value:0,orders:0};result.push({day,label:day.slice(8,10)+'/'+day.slice(5,7),...amount});}return result;
}
export const orderLabels:Record<string,string>={all:'Todos',approved:'Pagamento aprovado',paid:'Pagos',pending:'Pendente de Pagamento',cancelled:'Cancelados',attention:'Conferir pagamento',unknown:'Sem informação'};
export const listingLabels:Record<string,string>={all:'Todos',active:'Ativos',paused:'Pausados',closed:'Encerrados',unknown:'Sem informação'};
export const paymentLabels:Record<string,string>={approved:'Aprovado',pending:'Pendente',refunded:'Reembolsado',partial_refund:'Reembolso parcial',unknown:'A conferir'};
export const money=(v:number|null,currency='BRL')=>v===null?'—':new Intl.NumberFormat('pt-BR',{style:'currency',currency}).format(v);
export const dateLabel=(v:string|null|undefined)=>v?new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeZone:'America/Sao_Paulo'}).format(new Date(v)):'—';
