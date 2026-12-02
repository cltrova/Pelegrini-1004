import type {ReactNode} from 'react';
import {useAuth} from '@/contexts/AuthContext';
export function EcommerceMasterOnly({children}:{children:ReactNode}) {
 const {isMaster,isLoading}=useAuth();
 if(isLoading)return <div className="ec-page" role="status">Verificando acesso…</div>;
 if(!isMaster)return <div className="ec-page"><section className="ec-panel ec-empty" role="alert"><h1>Acesso restrito</h1><p>A configuração da conexão está disponível somente para usuários master.</p></section></div>;
 return <>{children}</>;
}
