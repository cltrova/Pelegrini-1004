import {render,screen} from '@testing-library/react';
import {it,expect,vi} from 'vitest';
import {EcommerceMasterOnly} from './EcommerceMasterOnly';
const auth=vi.hoisted(()=>({isMaster:false,isLoading:false}));vi.mock('@/contexts/AuthContext',()=>({useAuth:()=>auth}));
it('denies non-master and renders nothing sensitive while permissions load',()=>{const {rerender}=render(<EcommerceMasterOnly><button>Conectar conta</button></EcommerceMasterOnly>);expect(screen.queryByRole('button')).not.toBeInTheDocument();auth.isLoading=true;auth.isMaster=true;rerender(<EcommerceMasterOnly><button>Conectar conta</button></EcommerceMasterOnly>);expect(screen.queryByRole('button')).not.toBeInTheDocument();auth.isLoading=false;rerender(<EcommerceMasterOnly><button>Conectar conta</button></EcommerceMasterOnly>);expect(screen.getByRole('button')).toBeInTheDocument();});
