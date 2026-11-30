import { useState } from 'react';
import { MapPinned, MessageSquare } from 'lucide-react';
import { Outlet } from 'react-router-dom';
import { PelegriniModuleShell, PelegriniModuleSidebar } from '@/components/pelegrini';
import { resolvePelegriniTheme } from '@/config/pelegriniTheme';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { useEmpresaConfig } from '@/hooks/useEmpresaConfig';
import { useUserModulePermissions } from '@/hooks/useUserModulePermissions';

const geography = { label: 'Geografia', sectionLabel: 'Meus clientes', icon: MapPinned, path: '/meus-clientes/geografia' };
const conversations = { label: 'Conversas', icon: MessageSquare, path: '/whatsapp' };

export function GeografiaVendedorLayout() {
  const { filialAtiva } = useFilialSelecionada();
  const { canAccessWhatsApp } = useUserModulePermissions();
  const { hasModulo } = useEmpresaConfig();
  const items = canAccessWhatsApp && hasModulo('whatsapp') ? [geography, conversations] : [geography];
  const [open, setOpen] = useState(false);
  return (
    <PelegriniModuleShell
      moduleKey="comercial"
      sidebar={<PelegriniModuleSidebar items={items} theme={resolvePelegriniTheme(filialAtiva ?? 'pelegrini')} mobileOpen={open} onMobileOpenChange={setOpen} homeLabel="Voltar ao início" />}
    >
      <Outlet />
    </PelegriniModuleShell>
  );
}
