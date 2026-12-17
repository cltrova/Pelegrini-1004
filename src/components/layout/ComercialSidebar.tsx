import { useState } from 'react';
import {
  BadgeDollarSign,
  ClipboardList,
  Clock,
  LayoutDashboard,
  MonitorPlay,
  Network,
  Package,
  Users,
  XCircle,
} from 'lucide-react';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { resolvePelegriniTheme } from '@/config/pelegriniTheme';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { useAuth } from '@/contexts/AuthContext';
import { filialPermiteRelatoriosVisitas } from '@/utils/acessoRelatoriosVisitas';
import { empresaExpedicao } from '@/lib/empresaExpedicao';
import { resolveCotacoesFilial } from '@/utils/cotacoesFilial';
import {
  PelegriniModuleSidebar,
  type PelegriniSidebarItem,
} from '@/components/pelegrini';

function hasCotacoesComerciais(codEmpresa: string) {
  return codEmpresa === '1004' || codEmpresa === '10041';
}

// eslint-disable-next-line react-refresh/only-export-components
export function getComercialMenuItems(codEmpresa: string): PelegriniSidebarItem[] {
  const items: PelegriniSidebarItem[] = [
    { label: 'Dashboard', icon: LayoutDashboard, path: '/comercial/dashboard' },
    { label: 'Produtos', icon: Package, path: '/comercial/produtos' },
    { label: 'Clientes', icon: Users, path: '/comercial/clientes' },
    { label: 'Comissão', icon: BadgeDollarSign, path: '/comercial/comissao' },
  ];

  if (hasCotacoesComerciais(codEmpresa)) {
    items.push({ label: 'Cotações Abertas', icon: Clock, path: '/comercial/cotacoes' });
    items.push({ label: 'Vendas Perdidas', icon: XCircle, path: '/comercial/perdidas' });
  }

  return items;
}

const futureMenuItems: PelegriniSidebarItem[] = [
  { label: 'Cotações Abertas', icon: Clock, path: '/comercial/cotacoes', disabled: true, badge: 'BREVE' },
  { label: 'Vendas Perdidas', icon: XCircle, path: '/comercial/perdidas', disabled: true, badge: 'BREVE' },
];

export function ComercialSidebar() {
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const { codEmpresaAtiva } = useEmpresaAtiva();
  const { filialAtiva, carregandoFilial } = useFilialSelecionada();
  const { isMaster, isGerencial } = useAuth();
  const theme = resolvePelegriniTheme(filialAtiva || codEmpresaAtiva);
  const comercialMenuItems = getComercialMenuItems(codEmpresaAtiva || '');
  const showFutureItems = !hasCotacoesComerciais(codEmpresaAtiva || '');
  if (!carregandoFilial && (isMaster || isGerencial) && resolveCotacoesFilial(codEmpresaAtiva, filialAtiva)) {
    comercialMenuItems.push({ label: 'Grafo mapa da carteira', icon: Network, path: '/comercial/grafo-carteira' });
  }
  if (!carregandoFilial && (isMaster || isGerencial) && filialPermiteRelatoriosVisitas(codEmpresaAtiva, filialAtiva)) {
    comercialMenuItems.push({ label: 'Relatórios de visitas', icon: ClipboardList, path: '/comercial/visitas' });
  }

  if (!carregandoFilial && (isMaster || isGerencial) && empresaExpedicao(codEmpresaAtiva, filialAtiva)) {
    comercialMenuItems.push({ label: 'TV Display', icon: MonitorPlay, path: '/comercial/tv-display' });
  }

  return (
    <PelegriniModuleSidebar
      theme={theme}
      items={comercialMenuItems}
      futureItems={showFutureItems ? futureMenuItems : undefined}
      mobileOpen={isMobileOpen}
      onMobileOpenChange={setIsMobileOpen}
    />
  );
}
