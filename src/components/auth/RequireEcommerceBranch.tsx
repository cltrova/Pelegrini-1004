import { useUserModulePermissions } from '@/hooks/useUserModulePermissions';
import { ecommercePages } from '@/modules/ecommerce/ecommerceAccess';
import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { LoadingState } from '@/components/common/LoadingState';
import { useAuth } from '@/contexts/AuthContext';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';

const PELEGRINI_COMPANIES = new Set(['1004', '10041']);

interface RequireEcommerceBranchProps {
  children: ReactNode;
  redirectTo?: string;
}

/** Restricts the frontend E-Commerce shell to an authenticated Chevrolet branch. */
export function RequireEcommerceBranch({
  children,
  redirectTo = '/',
}: RequireEcommerceBranchProps) {
  const location = useLocation();
  const { isAuthenticated, isMaster, isLoading: authLoading } = useAuth();
  const { codEmpresaAtiva, isLoading: empresaLoading } = useEmpresaAtiva();
  const { filialAtiva } = useFilialSelecionada();
  const access = useUserModulePermissions();

  if (authLoading || empresaLoading || access.isLoading || !codEmpresaAtiva) {
    return <LoadingState message="Carregando aplicacao" variant="screen" />;
  }

  if (!isAuthenticated) {
    return <Navigate to={redirectTo} state={{ from: location }} replace />;
  }

  if (!PELEGRINI_COMPANIES.has(codEmpresaAtiva) || filialAtiva !== 'chevrolet') {
    return <Navigate to={redirectTo} replace />;
  }

  if (!isMaster) {
    const allowed = ecommercePages.filter(page => access.canAccessEcommercePage(page.key));
    const currentPath = location.pathname.replace(/\/$/, '');
    if (!allowed.some(page => page.path === currentPath)) {
      return <Navigate to={allowed[0]?.path ?? redirectTo} replace />;
    }
  }
  return <>{children}</>;
}

export default RequireEcommerceBranch;
