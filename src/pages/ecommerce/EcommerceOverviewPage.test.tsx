import {render,screen,fireEvent} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {beforeEach,describe,it,expect,vi} from 'vitest';
import Page from './EcommerceOverviewPage';
const mocks=vi.hoisted(()=>({data:{} as any}));
vi.mock('@/hooks/useEcommerceWorkspace',()=>({useEcommerceWorkspace:()=>mocks.data}));
function show(){return render(<MemoryRouter><Page/></MemoryRouter>);}
beforeEach(()=>{mocks.data={canManageIntegration:true,state:'ready',orders:[],listings:[],lastSyncAt:'2026-10-08T13:00:00Z',refresh:vi.fn(),base:{connection:{data:{connection:{accountName:'CASADOCHEVROLET'}}},sync:{data:{status:'idle'},refetch:vi.fn()},startSync:vi.fn()}};});
describe('Overview route states',()=>{
 it('waits for complete data before showing totals',()=>{mocks.data.state='loading';show();expect(screen.getByRole('status')).toHaveTextContent('Preparando seu painel');expect(screen.queryByText('Vendas aprovadas')).not.toBeInTheDocument();});
 it('explains connection and provides a real configuration link',()=>{mocks.data.state='disconnected';show();expect(screen.getByRole('link',{name:/Abrir configurações/})).toHaveAttribute('href','/ecommerce/configuracoes');});
 it('distinguishes not imported from a complete empty snapshot',()=>{mocks.data.state='not_synced';const view=show();expect(screen.getByText('Sua conta está pronta para sincronizar')).toBeInTheDocument();mocks.data.state='ready';view.rerender(<MemoryRouter><Page/></MemoryRouter>);expect(screen.queryByText('Sua conta está pronta para sincronizar')).not.toBeInTheDocument();expect(screen.getByRole('region',{name:'Visão geral'})).toBeInTheDocument();});
 it('shows a retryable failure without invented metrics',()=>{mocks.data.state='error';mocks.data.error='Falha de consulta';show();expect(screen.getByRole('alert')).toHaveTextContent('Falha de consulta');fireEvent.click(screen.getByRole('button',{name:'Tentar novamente'}));expect(mocks.data.refresh).toHaveBeenCalledOnce();});
});

vi.mock('recharts',async original=>{const actual=await original<typeof import('recharts')>();return {...actual,ResponsiveContainer:({children}:any)=><div>{children}</div>};});
