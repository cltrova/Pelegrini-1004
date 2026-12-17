import { BarChart3, History, Package, TrendingUp, Truck } from 'lucide-react';

import { empresaExpedicao } from '@/lib/empresaExpedicao';
import type { PelegriniSidebarItem } from '@/components/pelegrini';

const baseMenuItems: PelegriniSidebarItem[] = [
  { label: 'Estoque', icon: Package, path: '/operacional/estoque' },
];

export function buildOperacionalMenuItems(
  companyCode: string | null | undefined,
  branchId: string | null | undefined,
): PelegriniSidebarItem[] {
  return [
    ...baseMenuItems,
    ...((companyCode === '10041' || (companyCode === '1004' && branchId === 'chevrolet'))
      ? [{ label: 'Produtividade diária', icon: BarChart3, path: '/operacional/produtividade' }] : []),
    ...(companyCode === '1004' || companyCode === '10041'
      ? [{ label: 'Estoque Retroativo', icon: History, path: '/operacional/estoque/retroativo' }]
      : []),
    ...(companyCode === '1004' && branchId === 'transmissao'
      ? [{ label: 'Distribuidores', icon: TrendingUp, path: '/operacional/distribuidores' }] : []),
    ...(empresaExpedicao(companyCode, branchId)
      ? [{ label: 'Expedição', icon: Truck, path: '/operacional/expedicao' }] : []),
  ];
}
