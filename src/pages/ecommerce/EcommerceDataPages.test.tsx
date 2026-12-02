import {fireEvent,render,screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {it,expect,vi} from 'vitest';
import Listings from './EcommerceListingsPage';
import Orders from './EcommerceOrdersPage';
const mocks=vi.hoisted(()=>({data:{} as any}));
vi.mock('@/hooks/useEcommerceWorkspace',()=>({useEcommerceWorkspace:()=>mocks.data}));
const base={connection:{data:{connection:{status:'connected'}}},sync:{data:{status:'idle'}},startSync:vi.fn()};
it('paginates the complete filtered catalog and preserves foreign currency',()=>{
 mocks.data={base,state:'ready',lastSyncAt:'2026-10-08T13:00:00Z',orders:[],listings:Array.from({length:51},(_,i)=>({id:'MLB'+i,title:'Peça '+String(i).padStart(2,'0'),sku:'SKU'+i,price:25,currencyId:'USD',status:'active',stock:2,updatedAt:null}))};
 render(<MemoryRouter><Listings/></MemoryRouter>);expect(screen.getAllByText(/US\$/)).toHaveLength(25);fireEvent.click(screen.getByRole('button',{name:'Próxima página'}));expect(screen.getByRole('button',{name:'Detalhes de Peça 25'})).toBeInTheDocument();expect(screen.queryByRole('button',{name:'Detalhes de Peça 00'})).not.toBeInTheDocument();
});
it('does not count partial refunds as approved gross sales',()=>{
 mocks.data={base,state:'ready',lastSyncAt:'2026-10-08T13:00:00Z',listings:[],orders:[{id:'123',buyerName:null,status:'paid',paymentStatus:'partial_refund',total:25,currencyId:'USD',createdAt:'2026-10-07T12:00:00Z'}]};
 render(<MemoryRouter><Orders/></MemoryRouter>);expect(screen.getByText('Reembolso parcial')).toBeInTheDocument();expect(screen.getByRole('button',{name:/Vendas aprovadas/})).toHaveTextContent(/US\$\s*0,00/);
});

vi.mock('recharts',async original=>{const actual=await original<typeof import('recharts')>();return {...actual,ResponsiveContainer:({children}:any)=><div>{children}</div>};});
