import { useUserModulePermissions } from '@/hooks/useUserModulePermissions';
import { ecommercePages } from '@/modules/ecommerce/ecommerceAccess';
import { useAuth } from '@/contexts/AuthContext';
import { useState } from 'react';
import { ChartNoAxesCombined, Megaphone, Settings, ShoppingCart } from 'lucide-react';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { resolvePelegriniTheme } from '@/config/pelegriniTheme';
import {
  PelegriniModuleSidebar,
  type PelegriniSidebarItem,
} from '@/components/pelegrini';

const ecommerceMenuItems: PelegriniSidebarItem[] = [
  { label: 'Visão geral', path: '/ecommerce', icon: ChartNoAxesCombined },
  { label: 'Anúncios', path: '/ecommerce/anuncios', icon: Megaphone },
  { label: 'Pedidos', path: '/ecommerce/pedidos', icon: ShoppingCart },
  { label: 'Configurações', path: '/ecommerce/configuracoes', icon: Settings },
];

export function EcommerceSidebar() {
  const {isMaster,isLoading}=useAuth();
  const access = useUserModulePermissions();
  const [mobileOpen, setMobileOpen] = useState(false);
  const { filialAtiva } = useFilialSelecionada();
  const theme = resolvePelegriniTheme(filialAtiva);

  return (
    <PelegriniModuleSidebar
      theme={theme}
      items={ecommerceMenuItems.filter(item => {
        if (item.path === '/ecommerce/configuracoes') return isMaster && !isLoading;
        const page = ecommercePages.find(page => page.path === item.path);
        return !access.isLoading && !!page && access.canAccessEcommercePage(page.key);
      })}
      mobileOpen={mobileOpen}
      onMobileOpenChange={setMobileOpen}
    />
  );
}

export default EcommerceSidebar;
