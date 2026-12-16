import { useState } from 'react';
import { BarChart3, GitCompareArrows, TrendingUp, LayoutDashboard } from 'lucide-react';
import { PelegriniModuleSidebar } from '@/components/pelegrini';
import { resolvePelegriniTheme } from '@/config/pelegriniTheme';
import { useAuth } from '@/contexts/AuthContext';
import { canOpenRevenueScenario, REVENUE_SCENARIO_PATH } from '@/lib/commercial-revenue-scenario';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';

const financeiroMenuItems = [
  {
    label: 'Resumo',
    path: '/financeiro/resumo',
    icon: LayoutDashboard,
  },
  {
    label: 'DRE',
    path: '/financeiro/dre',
    icon: BarChart3,
  },
  {
    label: 'Variação',
    path: '/financeiro/variacao',
    icon: GitCompareArrows,
  },
];

export function FinanceiroSidebar() {
  const { filialAtiva } = useFilialSelecionada();
  const { isMaster, user } = useAuth();
  const showSimulator = (filialAtiva === 'transmissao' || filialAtiva === 'chevrolet') &&
    canOpenRevenueScenario(isMaster, user?.email);
  const theme = resolvePelegriniTheme(filialAtiva);
  const [isMobileOpen, setIsMobileOpen] = useState(false);

  return (
    <PelegriniModuleSidebar
      theme={theme}
      items={showSimulator ? [...financeiroMenuItems, {
        label: 'Simulador de Receita', path: REVENUE_SCENARIO_PATH, icon: TrendingUp,
      }] : financeiroMenuItems}
      mobileOpen={isMobileOpen}
      onMobileOpenChange={setIsMobileOpen}
    />
  );
}

export default FinanceiroSidebar;