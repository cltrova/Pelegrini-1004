import { describe, expect, it } from 'vitest';
import { salesSeries, summarizeOrders, filterOrders, listingSignals, loadCollection } from './ecommerceAnalytics';
import type { EcommerceOrderRow } from './ecommerceTypes';
const order=(id:string,extra:Partial<EcommerceOrderRow>={}):EcommerceOrderRow=>({id,buyerName:'Cliente',status:'paid',paymentStatus:'approved',total:100,currencyId:'BRL',createdAt:'2026-10-07T15:00:00Z',...extra});
describe('decision metrics',()=>{
 it('totals only official net values of approved orders in the selected currency',()=>{
  const rows=[order('1',{netReceivedAmount:7.11}),order('2',{netReceivedAmount:2.09}),order('3',{status:'cancelled',netReceivedAmount:99}),order('4',{paymentStatus:'pending',netReceivedAmount:99}),order('5',{currencyId:'USD',netReceivedAmount:99})];
  expect(summarizeOrders(rows,'BRL')).toMatchObject({net:9.2,netMissing:0});
 });
 it('does not pass off missing financial data as zero or a complete subtotal',()=>{
  expect(summarizeOrders([order('1',{netReceivedAmount:7.11}),order('2')],'BRL')).toMatchObject({net:null,netMissing:1});
  expect(summarizeOrders([order('1',{netReceivedAmount:0})],'BRL')).toMatchObject({net:0,netMissing:0});
  expect(summarizeOrders([],'BRL')).toMatchObject({net:0,netMissing:0});
 });
 it('never treats cancelled, refunded, unknown payments or another currency as approved sales',()=>{
  const rows=[order('1'),order('2',{total:200}),order('3',{status:'cancelled',paymentStatus:'refunded'}),order('4',{paymentStatus:'unknown'}),order('5',{currencyId:'USD'}),order('6',{total:null})];
  const summary=summarizeOrders(rows,'BRL');
  expect(summary.gross).toBe(300);expect(summary.average).toBe(150);expect(summary.cancelled).toBe(1);expect(summary.missingAmounts).toBe(1);
 });
 it('filters using the snapshot date, including local calendar day boundaries',()=>{
  const rows=[order('recent'),order('boundary',{createdAt:'2026-10-02T03:00:00Z'}),order('old',{createdAt:'2026-10-02T02:59:59Z'})];
  expect(filterOrders(rows,{days:7,anchor:'2026-10-08T13:00:00Z',search:'',status:'all'}).map(r=>r.id)).toEqual(['recent','boundary']);
  expect(filterOrders(rows,{days:90,anchor:'2026-10-08T13:00:00Z',search:'RECENT',status:'all'})).toHaveLength(1);
 });
 it('distinguishes unknown inventory, zero inventory and active low stock',()=>{
  expect(listingSignals([{status:'active',stock:null},{status:'active',stock:0},{status:'active',stock:3},{status:'closed',stock:2}] as never)).toMatchObject({zero:1,low:1,unknown:1,active:3});
 });
});
describe('complete snapshot for client analytics',()=>{
 it('loads every page and pins the snapshot, without exposing partial totals',async()=>{
  const requests:unknown[]=[];
  const result=await loadCollection(async p=>{requests.push(p);return {state:'ready',rows:p.page===1?[{id:'1'},{id:'2'}]:[{id:'3'}],total:3,page:p.page,pageSize:2,snapshotId:'snapshot',lastSyncAt:'2026-10-08T13:00:00Z'};},new AbortController().signal);
  expect(result.rows).toHaveLength(3);expect(requests[1]).toMatchObject({page:2,pageSize:2,snapshotId:'snapshot'});
 });
 it('rejects inconsistent snapshots, duplicate pages and cancellation',async()=>{
  await expect(loadCollection(async p=>({state:'ready',rows:[{id:'1'}],total:2,page:p.page,pageSize:1,snapshotId:p.page===1?'one':'two'}),new AbortController().signal)).rejects.toThrow();
  await expect(loadCollection(async p=>({state:'ready',rows:[{id:'1'}],total:2,page:p.page,pageSize:1,snapshotId:'one'}),new AbortController().signal)).rejects.toThrow();
  const controller=new AbortController();controller.abort();await expect(loadCollection(async()=>{throw Error('should not fetch');},controller.signal)).rejects.toThrow();
 });
});

it('uses the same 90-day window for totals and charts',()=>{expect(filterOrders([order('outside',{createdAt:'2026-07-10T15:00:00Z'}),order('inside',{createdAt:'2026-07-11T15:00:00Z'})],{days:90,anchor:'2026-10-08T13:00:00Z',search:'',status:'all'}).map(r=>r.id)).toEqual(['inside']);});
it('counts approved orders with unavailable amounts without adding invented money',()=>{const points=salesSeries([order('missing',{total:null})],'BRL','2026-10-08T13:00:00Z',7);expect(points.reduce((n,p)=>n+p.orders,0)).toBe(1);expect(points.reduce((n,p)=>n+p.value,0)).toBe(0);});

it('keeps orders with missing currency available for inspection',()=>{expect(filterOrders([order('missing',{currencyId:null})],{days:90,anchor:'2026-10-08T13:00:00Z',search:'',status:'all',currency:'USD'}).map(r=>r.id)).toEqual(['missing']);});

it('includes imported orders older than 90 days in complete history',()=>{expect(filterOrders([order('old',{createdAt:'2025-12-01T13:00:00Z'})],{days:0,anchor:'2026-10-08T13:00:00Z',search:'',status:'all'})).toHaveLength(1);});
it('loads retained history beyond one hundred thousand rows',async()=>{
 const total=100001;
 const result=await loadCollection(async p=>({state:'ready',rows:Array.from({length:Math.min(1000,total-(p.page-1)*1000)},(_,i)=>({id:String((p.page-1)*1000+i)})),total,page:p.page,pageSize:1000,snapshotId:'archive'}),new AbortController().signal);
 expect(result.rows).toHaveLength(total);
});
