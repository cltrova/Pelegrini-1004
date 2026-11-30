import { Navigate } from 'react-router-dom';
import { LoadingState } from '@/components/common/LoadingState';
import { useAuth } from '@/contexts/AuthContext';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { AreaVisitas } from './VisitasPage';
import { listarOficinas, listarVisitas } from './visitasApi';
import { tokenPortal } from './portalSession';

export default function VisitasGerenciaPage() {
  const { user } = useAuth();
  const { filialAtiva } = useFilialSelecionada();
  const filialComVisitas = filialAtiva === 'chevrolet' || filialAtiva === 'transmissao';
  if (!filialComVisitas) return <Navigate to="/comercial/dashboard" replace />;
  if (!user) return <LoadingState message="Carregando sessão" />;

  const filial = { cod_empresa_bi: filialAtiva === 'chevrolet' ? '10041' : '1004', filial_id: filialAtiva };
  return (
    <section aria-label="Conteúdo dos relatórios de visitas" className="flex h-[calc(100dvh-5rem)] min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background md:h-auto md:flex-1">
      <AreaVisitas key={`${user.id}:${filialAtiva}`} usuario={user.id} filial={filial} gerencial
        carregarOficinas={async (params, signal) => listarOficinas(params, signal, await tokenPortal(user.id))}
        carregar={async (params, signal) => listarVisitas(params, signal, await tokenPortal(user.id))} />
    </section>
  );
}
