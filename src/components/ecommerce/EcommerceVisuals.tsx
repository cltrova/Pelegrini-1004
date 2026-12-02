import { PelegriniKpiCard, PelegriniDataPanel } from '@/components/pelegrini';
import { useState, type MouseEventHandler, type ReactNode } from 'react';
import { Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, RefreshCw, Search, SlidersHorizontal } from 'lucide-react';
import { money, orderLabels, salesSeries } from '@/modules/ecommerce/ecommerceAnalytics';
import type { EcommerceOrderRow } from '@/modules/ecommerce/ecommerceTypes';
export const colors={paid:'#2cc99b',pending:'#e8b923',cancelled:'#ef7783',unknown:'#8593a8',active:'#2cc99b',paused:'#e8b923',closed:'#8593a8'};
export function Metric({label,value,note,icon,accent,onClick}:{label:string;value:ReactNode;note:string;icon:ReactNode;accent?:boolean;onClick?:MouseEventHandler<HTMLButtonElement>}) {
 const card=<PelegriniKpiCard label={label} value={value} helper={note} tone={accent?'gold':'blue'} className="ec-standard-metric"/>;
 return onClick?<button className="ec-metric-action" aria-label={`${label} ${typeof value==='string'||typeof value==='number'?value:''} ${note}`} onClick={onClick}>{card}<ArrowUpRight className="ec-metric-arrow" size={14}/></button>:card;
}

export function PeriodPicker({days,onChange}:{days:number;onChange:(n:number)=>void}) {
 return <div className="ec-period" aria-label="Período dos pedidos"><CalendarDays size={15}/>{[7,30,90,180,0].map(n=><button key={n} aria-pressed={days===n} onClick={()=>onChange(n)}>{n===0?'Todo histórico':n+' dias'}</button>)}</div>;
}
export function SearchBox({label,value,onChange,placeholder}:{label:string;value:string;onChange:(s:string)=>void;placeholder:string}) {
 return <label className="ec-search"><Search size={17}/><input aria-label={label} value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder}/>{value&&<button aria-label="Limpar busca" onClick={()=>onChange('')}>×</button>}</label>;
}
export function Panel({title,kicker,action,children,className=''}:{title:string;kicker?:string;action?:ReactNode;children:ReactNode;className?:string}) {
 return <PelegriniDataPanel title={title} eyebrow={kicker} action={action} className={`ec-standard-panel ${className}`}>{children}</PelegriniDataPanel>;
}
export function SalesChart({rows,currency,anchor,days,onDay}:{rows:EcommerceOrderRow[];currency:string;anchor:string;days:number;onDay:(day:string)=>void}) {
 const [mode,setMode]=useState<'value'|'orders'>('value');const data=salesSeries(rows,currency,anchor,days);
 return <Panel title="Evolução das vendas" kicker="PAGAMENTOS APROVADOS" action={<div className="ec-switch" aria-label="Medida do gráfico"><button aria-pressed={mode==='value'} onClick={()=>setMode('value')}>Valor</button><button aria-pressed={mode==='orders'} onClick={()=>setMode('orders')}>Pedidos</button></div>}>
  <div className="ec-chart" aria-label={`Gráfico diário de ${mode==='value'?'vendas aprovadas':'pedidos aprovados'}`}>
   <ResponsiveContainer width="100%" height="100%"><AreaChart data={data} margin={{top:16,right:16,left:4,bottom:0}} onClick={event=>{const day=event?.activePayload?.[0]?.payload?.day;if(day)onDay(day);}}>
    <defs><linearGradient id="ec-sales-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#e8b923" stopOpacity={0.3}/><stop offset="100%" stopColor="#e8b923" stopOpacity={0.015}/></linearGradient></defs>
    <CartesianGrid vertical={false} stroke="var(--ec-line)" strokeDasharray="4 6"/>
    <XAxis dataKey="label" minTickGap={days===7?8:38} tickLine={false} axisLine={false} tick={{fill:'var(--ec-muted)',fontSize:11}} dy={8}/>
    <YAxis width={58} tickLine={false} axisLine={false} allowDecimals={mode==='value'} tick={{fill:'var(--ec-muted)',fontSize:11}} tickFormatter={v=>mode==='value'?new Intl.NumberFormat('pt-BR',{notation:'compact',maximumFractionDigits:1}).format(v):String(v)}/>
    <Tooltip content={({active,payload})=>active&&payload?.length?<div className="ec-chart-tooltip"><b>{payload[0].payload.label}</b><strong>{mode==='value'?money(Number(payload[0].value),currency):`${payload[0].value} pedido(s)`}</strong><small>Clique para ver os pedidos do dia</small></div>:null}/>
    <Area type="monotone" dataKey={mode} stroke="#e8b923" fill="url(#ec-sales-fill)" strokeWidth={2.5} dot={days===7?{r:3,fill:'#e8b923',strokeWidth:0}:false} activeDot={{r:5,stroke:'var(--ec-panel)',strokeWidth:3}} isAnimationActive={false}/>
   </AreaChart></ResponsiveContainer>
  </div>
  <p className="ec-chart-note">{mode==='value'?`Valores brutos em ${currency}, antes de taxas e custos.`:'Quantidade de pedidos com pagamento aprovado.'} Clique em uma data para explorar.</p>
 </Panel>;
}
export function OrderStatusChart({rows,onStatus}:{rows:EcommerceOrderRow[];onStatus:(status:string)=>void}) {
 const data=['paid','pending','cancelled','unknown'].map(status=>({status,name:orderLabels[status],value:rows.filter(r=>r.status===status).length})).filter(r=>r.value>0);
 return <Panel title="Distribuição dos pedidos" kicker="VISÃO DO PERÍODO"><div className="ec-donut-wrap"><div className="ec-donut">
  <ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={data} dataKey="value" nameKey="name" innerRadius="68%" outerRadius="92%" paddingAngle={data.length>1?4:0} stroke="none" onClick={entry=>onStatus(entry.status)} isAnimationActive={false}>{data.map(entry=><Cell key={entry.status} fill={colors[entry.status as keyof typeof colors]} style={{cursor:'pointer'}}/>)}</Pie><Tooltip formatter={(value:number,name:string)=>[`${value} pedido(s)`,name]} contentStyle={{background:'var(--ec-panel)',border:'1px solid var(--ec-line)',borderRadius:12,color:'var(--ec-text)'}}/></PieChart></ResponsiveContainer>
  <div className="ec-donut-center"><strong>{rows.length}</strong><span>pedidos</span></div>
 </div></div><div className="ec-legend">{data.length?data.map(entry=><button key={entry.status} onClick={()=>onStatus(entry.status)}><span className="ec-legend-dot" style={{background:colors[entry.status as keyof typeof colors]}}/><span>{entry.name}</span><b>{entry.value}</b><small>{Math.round(entry.value/rows.length*100)}%</small><ArrowUpRight size={14}/></button>):<p className="ec-muted">Sem pedidos neste período.</p>}</div></Panel>;
}
export function Pagination({page,total,pageSize,onPage}:{page:number;total:number;pageSize:number;onPage:(n:number)=>void}) {
 const pages=Math.max(1,Math.ceil(total/pageSize));
 return <nav className="ec-pagination" aria-label="Paginação"><span>{total?`${(page-1)*pageSize+1}–${Math.min(page*pageSize,total)} de ${total} registros`:'Nenhum registro'}</span><div><button className="ec-icon-button" aria-label="Página anterior" disabled={page<=1} onClick={()=>onPage(page-1)}><ChevronLeft size={17}/></button><span>Página <b>{page}</b> de {pages}</span><button className="ec-icon-button" aria-label="Próxima página" disabled={page>=pages} onClick={()=>onPage(page+1)}><ChevronRight size={17}/></button></div></nav>;
}
export function EmptyResults({onClear}:{onClear:()=>void}) {
 return <div className="ec-empty"><SlidersHorizontal size={30}/><h3>Nenhum resultado para estes filtros</h3><p>Experimente outro período, termo de busca ou status.</p><button className="ec-button" onClick={onClear}>Limpar filtros</button></div>;
}
export function Status({value,label}:{value:string;label:string}) {return <span className={`ec-status ec-status-${value}`}><i/>{label}</span>;}
export function Updating({date}:{date:string|null}) {return <span className="ec-freshness"><span className="ec-live-dot"/>Atualizado {date?new Intl.DateTimeFormat('pt-BR',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'America/Sao_Paulo'}).format(new Date(date)):'—'}</span>;}
