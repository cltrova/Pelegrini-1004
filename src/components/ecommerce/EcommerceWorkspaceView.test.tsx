import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { EcommerceWorkspaceView } from './EcommerceWorkspaceView';
vi.mock('recharts',async original=>{const actual=await original<typeof import('recharts')>();return {...actual,ResponsiveContainer:({children}:any)=><div>{children}</div>};});
const order=(id:string,extra:Record<string,unknown>={})=>({id,buyerName:'Cliente '+id,status:'paid',paymentStatus:'approved',total:100,currencyId:'BRL',createdAt:'2026-10-07T15:00:00Z',...extra});
const workspace={state:'ready',lastSyncAt:'2026-10-08T13:00:00Z',refresh:vi.fn(),orders:[order('1'),order('2',{total:200}),order('3',{status:'cancelled',paymentStatus:'refunded'})],listings:[{id:'MLB1',title:'Filtro original',sku:'SKU-1',status:'active',price:80,currencyId:'BRL',stock:3,updatedAt:null,hasVariations:false},{id:'MLB2',title:'Pastilha',sku:'SKU-2',status:'paused',price:90,currencyId:'BRL',stock:20,updatedAt:null,hasVariations:false}],base:{connection:{data:{connection:{accountName:'CASADOCHEVROLET',status:'connected'}}},sync:{data:{status:'idle'},isError:false,refetch:vi.fn()},startSync:vi.fn(),syncPending:false}} as any;
function Location(){const location=useLocation();return <output aria-label="Destino">{location.pathname+location.search}</output>;}
function setup(kind:'overview'|'orders'|'listings'){return render(<MemoryRouter><EcommerceWorkspaceView kind={kind} data={workspace}/><Location/></MemoryRouter>);}
function setOverviewPeriod(value:string){if(!screen.queryByLabelText('Período dos pedidos'))fireEvent.click(screen.getByRole('button',{name:/Filtros/}));fireEvent.change(screen.getByLabelText('Período dos pedidos'),{target:{value}});}

describe('interactive ecommerce workspace',()=>{
 it('shows the net card on orders and opens its filtered breakdown without leaving the page',()=>{
  render(<MemoryRouter initialEntries={['/ecommerce/pedidos']}><EcommerceWorkspaceView kind="orders" data={{...workspace,orders:[order('recent',{netReceivedAmount:70}),order('other',{netReceivedAmount:50}),order('old',{createdAt:'2026-09-01T15:00:00Z',netReceivedAmount:150}),order('cancelled',{status:'cancelled',netReceivedAmount:99}),order('usd',{currencyId:'USD',netReceivedAmount:99})]}}/><Location/></MemoryRouter>);
  expect(screen.getByRole('button',{name:/Valor líquido/})).toHaveTextContent(/R\$\s*270,00/);
  fireEvent.click(screen.getByRole('button',{name:'7 dias'}));
  fireEvent.change(screen.getByLabelText('Status dos pedidos'),{target:{value:'approved'}});
  fireEvent.change(screen.getByLabelText('Buscar pedidos'),{target:{value:'Cliente recent'}});
  const card=screen.getByRole('button',{name:/Valor líquido/});expect(card).toHaveTextContent(/R\$\s*70,00/);fireEvent.click(card);
  const modal=screen.getByRole('dialog',{name:'Valor líquido'});
  expect(within(modal).getByText('#recent')).toBeInTheDocument();
  for(const id of ['other','old','cancelled','usd'])expect(within(modal).queryByText('#'+id)).not.toBeInTheDocument();
  expect(screen.getByLabelText('Destino')).toHaveTextContent(/^\/ecommerce\/pedidos$/);
  fireEvent.click(within(modal).getByRole('button',{name:'Fechar detalhamento'}));
  expect(screen.getByLabelText('Buscar pedidos')).toHaveValue('Cliente recent');
  expect(screen.getByLabelText('Status dos pedidos')).toHaveValue('approved');
 });
 it('shows all history by default with overview filters collapsed',()=>{
  render(<MemoryRouter><EcommerceWorkspaceView kind="overview" data={{...workspace,orders:[order('recent',{netReceivedAmount:70}),order('historic',{createdAt:'2025-10-01T15:00:00Z',total:200,netReceivedAmount:150})]}}/></MemoryRouter>);
  expect(screen.getByRole('button',{name:/Filtros/})).toHaveAttribute('aria-expanded','false');
  expect(screen.queryByLabelText('Período dos pedidos')).not.toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'90 dias'})).not.toBeInTheDocument();
  expect(screen.getByText(/R\$\s*300,00/)).toBeInTheDocument();
  expect(screen.getByText(/R\$\s*220,00/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:/Valor líquido/}));
  expect(within(screen.getByRole('dialog')).getByText('#historic')).toBeInTheDocument();
 });
 it('combines overview period, status and search, keeps filters when collapsed and resets to all history',()=>{
  setup('overview');setOverviewPeriod('7');
  fireEvent.change(screen.getByLabelText('Status dos pedidos'),{target:{value:'approved'}});
  fireEvent.change(screen.getByLabelText('Buscar pedidos'),{target:{value:'Cliente 2'}});
  fireEvent.click(screen.getByRole('button',{name:/Filtros/}));
  expect(screen.queryByLabelText('Buscar pedidos')).not.toBeInTheDocument();
  expect(screen.getByRole('button',{name:/Filtros/})).toHaveTextContent('3');
  fireEvent.click(screen.getByRole('button',{name:/Vendas aprovadas/}));
  const modal=screen.getByRole('dialog');expect(within(modal).getByText('#2')).toBeInTheDocument();
  expect(within(modal).queryByText('#1')).not.toBeInTheDocument();
  fireEvent.click(within(modal).getByRole('button',{name:'Fechar detalhamento'}));
  fireEvent.click(screen.getByRole('button',{name:/Filtros/}));
  expect(screen.getByLabelText('Buscar pedidos')).toHaveValue('Cliente 2');
  fireEvent.click(screen.getByRole('button',{name:'Limpar filtros'}));
  expect(screen.getByLabelText('Período dos pedidos')).toHaveValue('0');
  expect(screen.getByLabelText('Status dos pedidos')).toHaveValue('all');
  expect(screen.getByLabelText('Buscar pedidos')).toHaveValue('');
  expect(screen.getByText(/R\$\s*300,00/)).toBeInTheDocument();
 });
 it('opens the net card with the approved orders and net amounts for the selected period and currency',()=>{
  render(<MemoryRouter><EcommerceWorkspaceView kind="overview" data={{...workspace,orders:[order('recent',{netReceivedAmount:70}),order('zero',{netReceivedAmount:0}),order('old',{createdAt:'2026-09-01T15:00:00Z',netReceivedAmount:150}),order('cancelled',{status:'cancelled',netReceivedAmount:99}),order('usd',{currencyId:'USD',netReceivedAmount:99})]}}/></MemoryRouter>);
  setOverviewPeriod('7');
  fireEvent.click(screen.getByRole('button',{name:/Valor líquido/}));
  const modal=screen.getByRole('dialog',{name:'Valor líquido'});
  expect(within(modal).getByRole('columnheader',{name:'Valor líquido'})).toBeInTheDocument();
  expect(within(modal).getByText('#recent')).toBeInTheDocument();
  expect(within(modal).getByText('#zero')).toBeInTheDocument();
  for(const id of ['old','cancelled','usd'])expect(within(modal).queryByText('#'+id)).not.toBeInTheDocument();
  expect(within(modal).getAllByText(/R\$\s*70,00/)).toHaveLength(2);
  expect(within(modal).getByText(/R\$\s*0,00/)).toBeInTheDocument();
  fireEvent.click(within(modal).getByRole('button',{name:'Fechar detalhamento'}));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Período dos pedidos')).toHaveValue('7');
 });
 it('includes orders missing net data in the breakdown and marks the total incomplete',()=>{
  setup('overview');fireEvent.click(screen.getByRole('button',{name:/Valor líquido/}));
  const modal=screen.getByRole('dialog',{name:'Valor líquido'});
  expect(within(modal).getByText(/2 pedidos sem líquido informado · total incompleto/)).toBeInTheDocument();
  expect(within(modal).getAllByText('Não informado')).toHaveLength(2);
  expect(within(modal).queryByText(/R\$\s*0,00/)).not.toBeInTheDocument();
 });
 it('shows platform net on overview and recalculates it for the selected period',()=>{
  render(<MemoryRouter><EcommerceWorkspaceView kind="overview" data={{...workspace,orders:[order('recent',{netReceivedAmount:70}),order('older',{createdAt:'2026-09-01T15:00:00Z',netReceivedAmount:150}),order('cancelled',{status:'cancelled',netReceivedAmount:500})]}}/></MemoryRouter>);
  expect(screen.getByText('Valor líquido')).toBeInTheDocument();
  expect(screen.getByText(/R\$\s*220,00/)).toBeInTheDocument();
  setOverviewPeriod('7');
  expect(screen.getByText(/R\$\s*70,00/)).toBeInTheDocument();
  expect(screen.queryByText(/R\$\s*220,00/)).not.toBeInTheDocument();
 });
 it('discloses incomplete net data instead of presenting a misleading total',()=>{
  setup('overview');
  expect(screen.getByText('Valor líquido')).toBeInTheDocument();
  expect(screen.getByText(/Líquido indisponível em 2 de 2 pedidos/)).toBeInTheDocument();
 });
 it('opens approved sales in a modal with only the orders composing the card and keeps page filters',()=>{
  setup('orders');
  fireEvent.click(screen.getByRole('button',{name:/Vendas aprovadas/}));
  const modal=screen.getByRole('dialog',{name:'Vendas aprovadas'});
  expect(within(modal).getByText('#1')).toBeInTheDocument();
  expect(within(modal).getByText('#2')).toBeInTheDocument();
  expect(within(modal).queryByText('#3')).not.toBeInTheDocument();
  expect(within(modal).getByText(/R\$\s*300,00/)).toBeInTheDocument();
  expect(screen.getByLabelText('Status dos pedidos')).toHaveValue('all');
  fireEvent.click(within(modal).getByRole('button',{name:'Fechar detalhamento'}));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('button',{name:'Detalhes do pedido 3'})).toBeInTheDocument();
 });
 it('shows all currently filtered orders in the period modal without resetting status or search',()=>{
  setup('orders');
  fireEvent.change(screen.getByLabelText('Status dos pedidos'),{target:{value:'cancelled'}});
  fireEvent.change(screen.getByLabelText('Buscar pedidos'),{target:{value:'Cliente 3'}});
  fireEvent.click(screen.getByRole('button',{name:/Pedidos no período/}));
  const modal=screen.getByRole('dialog',{name:'Pedidos no período'});
  expect(within(modal).getByText('#3')).toBeInTheDocument();
  expect(within(modal).queryByText('#1')).not.toBeInTheDocument();
  expect(within(modal).getByText('Reembolsado')).toBeInTheDocument();
  expect(screen.getByLabelText('Status dos pedidos')).toHaveValue('cancelled');
  expect(screen.getByLabelText('Buscar pedidos')).toHaveValue('Cliente 3');
 });
 it('keeps the other two order metrics informational',()=>{
  const view=setup('orders');
  expect(view.container.querySelectorAll('.ec-metrics button')).toHaveLength(3);
  expect(screen.queryByRole('button',{name:/Ticket médio aprovado|Taxa de cancelamento/})).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Taxa de cancelamento'));
  expect(screen.getByLabelText('Status dos pedidos')).toHaveValue('all');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
 });
 it('filters orders and opens details without including cancellations in approved sales',()=>{
  setup('orders');expect(screen.getAllByText(/R\$\s*300,00/).length).toBeGreaterThan(0);
  fireEvent.change(screen.getByLabelText('Status dos pedidos'),{target:{value:'cancelled'}});
  expect(screen.getByRole('button',{name:'Detalhes do pedido 3'})).toBeInTheDocument();expect(screen.queryByRole('button',{name:'Detalhes do pedido 1'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Detalhes do pedido 3'}));expect(within(screen.getByRole('dialog')).getByText('Reembolsado')).toBeInTheDocument();
 });
 it('filters the entire catalog by SKU and by low stock',()=>{
  setup('listings');fireEvent.change(screen.getByLabelText('Buscar anúncios'),{target:{value:'SKU-2'}});
  expect(screen.getByRole('button',{name:'Detalhes de Pastilha'})).toBeInTheDocument();expect(screen.queryByRole('button',{name:'Detalhes de Filtro original'})).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Buscar anúncios'),{target:{value:''}});fireEvent.click(screen.getByRole('button',{name:/Estoque baixo/}));
  expect(screen.getByRole('button',{name:'Detalhes de Filtro original'})).toBeInTheDocument();expect(screen.queryByRole('button',{name:'Detalhes de Pastilha'})).not.toBeInTheDocument();
 });
 it('opens actionable filtered orders from overview and preserves selected period',()=>{
  setup('overview');setOverviewPeriod('7');fireEvent.click(screen.getByRole('button',{name:/Ver pedidos cancelados/}));
  expect(screen.getByLabelText('Destino')).toHaveTextContent('days=7');expect(screen.getByLabelText('Destino')).toHaveTextContent('status=cancelled');
 });
});

it('opens approved sales on overview in a modal preserving the route, period and currency',()=>{
 render(<MemoryRouter initialEntries={['/ecommerce']}><EcommerceWorkspaceView kind="overview" data={{...workspace,orders:[...workspace.orders,order('usd',{currencyId:'USD'}),order('old-usd',{currencyId:'USD',createdAt:'2026-09-01T15:00:00Z'})]}}/><Location/></MemoryRouter>);
 setOverviewPeriod('7');
 fireEvent.change(screen.getByLabelText('Moeda dos indicadores'),{target:{value:'USD'}});
 fireEvent.click(screen.getByRole('button',{name:/Vendas aprovadas/}));
 const modal=screen.getByRole('dialog',{name:'Vendas aprovadas'});
 expect(within(modal).getByText('#usd')).toBeInTheDocument();
 for(const id of ['1','2','3','old-usd'])expect(within(modal).queryByText('#'+id)).not.toBeInTheDocument();
 expect(screen.getByLabelText('Destino')).toHaveTextContent(/^\/ecommerce$/);
 fireEvent.click(within(modal).getByRole('button',{name:'Fechar detalhamento'}));
 expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
 expect(screen.getByLabelText('Período dos pedidos')).toHaveValue('7');
 expect(screen.getByLabelText('Moeda dos indicadores')).toHaveValue('USD');
});
