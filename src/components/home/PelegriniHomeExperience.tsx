import { useEffect, useMemo, useRef, useState, type CSSProperties, type ComponentType } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeftRight,
  ArrowRight,
  LogOut,
  MessageSquare,
  Pause,
  Play,
  Settings,
  ShoppingCart,
  Store,
  TrendingUp,
  UserRound,
  Warehouse,
} from 'lucide-react';
import { ThemeToggle } from '@/components/common/ThemeToggle';
import { ModuleDetailsDialog } from '@/components/common/ModuleDetailsDialog';
import { Button } from '@/components/ui/button';
import { getPelegriniVisibleModules, pelegriniAdminEntry, type PelegriniHomeModule } from '@/config/pelegriniHome';
import { PELEGRINI_THEMES } from '@/config/pelegriniTheme';
import { getFilialAccessState } from '@/utils/filialAccess';
import { useAuth } from '@/contexts/AuthContext';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { useEmpresaSelecionada } from '@/contexts/EmpresaSelecionadaContext';
import { useEmpresaConfig } from '@/hooks/useEmpresaConfig';
import { useUserModulePermissions } from '@/hooks/useUserModulePermissions';
import { TransmissionFullLogo, transmissionFullLogoSrc } from '@/components/pelegrini/TransmissionFullLogo';
import { ModuleWordmarkReveal } from './ModuleWordmarkReveal';
import './PelegriniModules.css';

type HomeBranch = 'transmissao' | 'chevrolet';

interface ModuleItem extends PelegriniHomeModule {
  icon: ComponentType<{ className?: string }>;
  disabled: boolean;
}

interface PelegriniHomeExperienceProps {
  mobile?: boolean;
}

const moduleIcons: Record<PelegriniHomeModule['accent'], ModuleItem['icon']> = {
  emerald: MessageSquare,
  purple: ShoppingCart,
  orange: Warehouse,
  blue: TrendingUp,
  cyan: Store,
};

const branchPresentation: Record<HomeBranch, {
  name: string;
  logo: string;
  blueprint: string;
}> = {
  chevrolet: {
    name: 'Casa do Chevrolet',
    logo: '/brand/casa-chevrolet-wordmark.png',
    blueprint: '/brand/home/blueprint-chevrolet.png',
  },
  transmissao: {
    name: 'Casa da Transmissão',
    logo: '/brand/home/transmissao-transparent.png',
    blueprint: '/brand/home/blueprint-transmissao.png',
  },
};

function LayeredBrandLogo({ branch, className = '', fullWhite = false, reveal = false }: {
  branch: HomeBranch;
  className?: string;
  fullWhite?: boolean;
  reveal?: boolean;
}) {
  const presentation = branchPresentation[branch];
  const useFullTransmissionLogo = branch === 'transmissao' && fullWhite;
  return (
    <span className={`pelegrini-home-logo-stack ${branch} ${fullWhite ? 'full-white' : ''} ${className}`}>
      {useFullTransmissionLogo
        ? <TransmissionFullLogo />
        : (
          <img
            src={presentation.logo}
            alt={presentation.name}
            className={branch === 'chevrolet' ? 'pelegrini-chevrolet-logo' : undefined}
          />
        )}
      {reveal && <ModuleWordmarkReveal branch={branch} image={useFullTransmissionLogo ? transmissionFullLogoSrc : presentation.logo} />}
    </span>
  );
}

function TechnicalBackdrop({ focusedBranch }: { focusedBranch: HomeBranch | null }) {
  return (
    <div className="pelegrini-home-backdrop" data-focus={focusedBranch ?? undefined} aria-hidden="true">
      {(Object.keys(branchPresentation) as HomeBranch[]).map((branch) => (
        <div className={`pelegrini-home-blueprint ${branch}`} key={branch}>
          <img src={branchPresentation[branch].blueprint} alt="" />
        </div>
      ))}
      <svg className="pelegrini-home-links" viewBox="0 0 1000 620" preserveAspectRatio="none">
        <g className="link-left"><path d="M92 180 L210 180 L300 270 L438 270" /><path d="M115 432 L248 432 L330 355 L462 355" /><circle cx="92" cy="180" r="3" /><circle cx="438" cy="270" r="3" /></g>
        <g className="link-right"><path d="M908 165 L790 165 L710 255 L570 255" /><path d="M890 448 L760 448 L682 370 L545 370" /><circle cx="908" cy="165" r="3" /><circle cx="570" cy="255" r="3" /></g>
      </svg>
      <span className="pelegrini-home-cursor-glow" />
      <span className="pelegrini-home-grain" />
    </div>
  );
}

export function PelegriniHomeExperience({ mobile = false }: PelegriniHomeExperienceProps) {
  const navigate = useNavigate();
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusNextView = useRef(false);
  const { isAuthenticated, user, logout, isVendedor, isGerencial, canAccessSettings, codEmpresa: codEmpresaUsuario, profile } = useAuth();
  const { hasModulo, isMaster, isLoading: empresaLoading } = useEmpresaConfig();
  const { permissions, hasUserModuleAccess, isLoading: permissionsLoading } = useUserModulePermissions();
  const { filialAtiva, setFilialAtivaForEmpresa } = useFilialSelecionada();
  const { setEmpresaSelecionada } = useEmpresaSelecionada();
  const [selectedBranch, setSelectedBranch] = useState<HomeBranch | null>(() => (
    filialAtiva === 'transmissao' || filialAtiva === 'chevrolet' ? filialAtiva : null
  ));
  const [focusedBranch, setFocusedBranch] = useState<HomeBranch | null>(null);
  const [wordmarkPaused, setWordmarkPaused] = useState(false);
  const [detailsDialogOpen, setDetailsDialogOpen] = useState(false);
  const [selectedModuleForDetails, setSelectedModuleForDetails] = useState<ModuleItem | null>(null);
  const codEmpresaParaFilial = isMaster ? '1004' : codEmpresaUsuario;
  const theme = selectedBranch ? PELEGRINI_THEMES[selectedBranch] : PELEGRINI_THEMES.pelegrini;

  const filialAccess = useMemo(() => getFilialAccessState({
    codEmpresa: codEmpresaParaFilial,
    isMaster,
    filiaisPermitidas: profile?.filiais_permitidas,
    filialPadrao: profile?.filial_id,
  }), [codEmpresaParaFilial, isMaster, profile?.filial_id, profile?.filiais_permitidas]);

  const visibleModules = getPelegriniVisibleModules(selectedBranch ?? undefined)
    .map((module) => ({ ...module, icon: moduleIcons[module.accent], disabled: false }))
    .filter((module) => {
      const permissionKey = module.permissionKey ?? module.moduloKey;
      return !isAuthenticated || isMaster || module.disabled || (
        (permissionKey === 'ecommerce' || hasModulo(permissionKey)) && hasUserModuleAccess(permissionKey)
      );
    });

  const sellerHasMarketplaceAccess = hasUserModuleAccess('ecommerce');
  const sellerGeographyOnly = hasModulo('comercial') && hasUserModuleAccess('comercial')
    && !(hasModulo('whatsapp') && hasUserModuleAccess('whatsapp'));
  useEffect(() => {
    if (isAuthenticated && isVendedor && !isMaster && !isGerencial && !empresaLoading && !permissionsLoading && !sellerHasMarketplaceAccess) {
      navigate(sellerGeographyOnly ? '/meus-clientes/geografia' : '/whatsapp', { replace: true });
    }
  }, [empresaLoading, isAuthenticated, isGerencial, isMaster, isVendedor, navigate, permissionsLoading, sellerGeographyOnly, sellerHasMarketplaceAccess]);

  useEffect(() => {
    if (!focusNextView.current) return;
    focusNextView.current = false;
    headingRef.current?.focus();
  }, [selectedBranch]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || selectedBranch || !window.matchMedia?.('(hover: hover) and (pointer: fine)').matches
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    let frame = 0;
    const trackPointer = ({ clientX, clientY }: PointerEvent) => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const x = (clientX / window.innerWidth - 0.5) * 10;
        const y = (clientY / window.innerHeight - 0.5) * 8;
        root.style.setProperty('--home-glow-x', `${clientX}px`);
        root.style.setProperty('--home-glow-y', `${clientY}px`);
        root.style.setProperty('--home-ambient-x', `${x}px`);
        root.style.setProperty('--home-ambient-y', `${y}px`);
        root.style.setProperty('--home-ambient-x-reverse', `${-x / 2}px`);
        root.style.setProperty('--home-ambient-y-reverse', `${-y / 2}px`);
        frame = 0;
      });
    };

    window.addEventListener('pointermove', trackPointer, { passive: true });
    return () => {
      window.removeEventListener('pointermove', trackPointer);
      window.cancelAnimationFrame(frame);
    };
  }, [selectedBranch]);

  const getFinanceiroEntryPath = () => {
    if ((permissions?.modulo_resumo || isMaster) && hasModulo('resumo')) return '/financeiro/resumo';
    if ((permissions?.modulo_dre || isMaster) && hasModulo('dre')) return '/financeiro/dre';
    if ((permissions?.modulo_variacao || isMaster) && hasModulo('variacao')) return '/financeiro/variacao';
    return '/financeiro/resumo';
  };

  const chooseBranch = (branch: HomeBranch) => {
    if (!filialAccess.available.some((filial) => filial.id === branch)) return;
    if (isMaster) setEmpresaSelecionada('1004');
    setFilialAtivaForEmpresa(codEmpresaParaFilial, branch);
    focusNextView.current = true;
    setFocusedBranch(null);
    setSelectedBranch(branch);
  };

  const handleModuleClick = (module: ModuleItem) => {
    const permissionKey = module.permissionKey ?? module.moduloKey;
    const hasEmpresaAccess = permissionKey === 'ecommerce' || hasModulo(permissionKey);
    const hasUserAccess = hasUserModuleAccess(permissionKey);
    const hasFullAccess = isMaster || (hasEmpresaAccess && hasUserAccess);
    if (!isAuthenticated || !hasFullAccess) {
      setSelectedModuleForDetails(module);
      setDetailsDialogOpen(true);
      return;
    }
    if (module.disabled) return;
    navigate(module.moduloKey === 'financeiro' ? getFinanceiroEntryPath() : module.path);
  };

  const rootStyle = {
    '--pelegrini-primary': theme.primary,
    '--pelegrini-secondary': theme.secondary,
    '--pelegrini-accent': theme.accent,
  } as CSSProperties;

  function changeBranch() {
    focusNextView.current = true;
    setSelectedBranch(null);
  }

  const accountActions = (
    <div className="pelegrini-home-account-actions">
      {canAccessSettings && (
        <button type="button" className={selectedBranch ? 'pelegrini-modules-control pelegrini-glass' : 'pelegrini-home-icon-button'}
          aria-label="Configurações" title="Configurações" onClick={() => navigate(pelegriniAdminEntry.path)}>
          <Settings aria-hidden="true" />
          {selectedBranch && <span className="pelegrini-modules-control-label">Configurações</span>}
        </button>
      )}
      <ThemeToggle className={selectedBranch ? 'pelegrini-modules-control pelegrini-modules-theme pelegrini-glass' : undefined} />
      {isAuthenticated && (
        <div className="pelegrini-home-account">
          {user?.email && (
            <span title={user.email}>
              {selectedBranch && <UserRound aria-hidden="true" />}
              {user.email}
            </span>
          )}
          <Button variant="outline" size={mobile ? 'icon' : 'sm'} onClick={logout} aria-label="Sair"
            className={selectedBranch ? 'pelegrini-modules-control pelegrini-glass' : 'gap-2'}>
            <LogOut aria-hidden="true" className="size-4" />
            {(selectedBranch || !mobile) && <span className={selectedBranch ? 'pelegrini-modules-control-label' : undefined}>Sair</span>}
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <div
      ref={rootRef}
      className="pelegrini-home min-h-screen overflow-x-clip bg-background"
      data-branch={selectedBranch ?? 'group'}
      data-mobile={mobile ? 'true' : 'false'}
      data-pelegrini-theme={theme.key}
      data-view={selectedBranch ? 'modules' : 'selection'}
      style={rootStyle}
    >
      {selectedBranch ? (
        <img className="pelegrini-modules-ambient" src={branchPresentation[selectedBranch].blueprint} alt="" decoding="async" />
      ) : (
        <TechnicalBackdrop focusedBranch={focusedBranch} />
      )}

      {!selectedBranch ? (
        <main className="pelegrini-home-selection">
          {accountActions}
          <h1 ref={headingRef} tabIndex={-1}>Escolha a filial</h1>
          <section className="pelegrini-home-branch-grid" aria-label="Filiais disponíveis">
            {(filialAccess.items.filter((item) => item.id === 'chevrolet' || item.id === 'transmissao') as Array<typeof filialAccess.items[number] & { id: HomeBranch }>).map((filial) => (
              <button
                key={filial.id}
                type="button"
                className="pelegrini-home-branch-card"
                data-branch={filial.id}
                disabled={filial.blocked}
                onClick={() => chooseBranch(filial.id)}
                onPointerEnter={() => setFocusedBranch(filial.id)}
                onPointerLeave={() => setFocusedBranch(null)}
                onFocus={() => setFocusedBranch(filial.id)}
                onBlur={() => setFocusedBranch(null)}
              >
                <span className="pelegrini-home-branch-logo-stage"><LayeredBrandLogo branch={filial.id} fullWhite /></span>
                <span className="pelegrini-home-branch-name">{branchPresentation[filial.id].name}<ArrowRight /></span>
                {filial.blocked && <span className="sr-only">Acesso não liberado</span>}
              </button>
            ))}
          </section>
        </main>
      ) : (
        <main className="pelegrini-home-modules-shell" key={selectedBranch}>
          <header className="pelegrini-home-modules-toolbar" role="group" aria-label="Ações da filial">
            <button type="button" className="pelegrini-modules-control pelegrini-modules-branch pelegrini-glass" onClick={changeBranch}>
              <ArrowLeftRight aria-hidden="true" />
              <span>Trocar filial</span>
            </button>
            {accountActions}
          </header>

          <div className="pelegrini-modules-content">
            <section className="pelegrini-modules-hero" aria-labelledby="home-modules-title">
              <h1 id="home-modules-title" className="sr-only" ref={headingRef} tabIndex={-1}>Módulos</h1>
              <div className="pelegrini-modules-art" data-wordmark-motion={wordmarkPaused ? 'paused' : 'playing'}>
                <div className="pelegrini-modules-drawing" aria-hidden="true">
                  <span className="pelegrini-modules-axis" />
                  <span className="pelegrini-modules-rotor-motion"><span className="pelegrini-modules-rotor" /></span>
                  <span className="pelegrini-modules-orbit" />
                </div>
                <LayeredBrandLogo branch={selectedBranch} fullWhite reveal className="pelegrini-modules-signature" />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="pelegrini-wordmark-toggle pelegrini-glass"
                  aria-label={wordmarkPaused ? 'Retomar animação da logo' : 'Pausar animação da logo'}
                  title={wordmarkPaused ? 'Retomar animação da logo' : 'Pausar animação da logo'}
                  onClick={() => setWordmarkPaused((paused) => !paused)}
                >
                  {wordmarkPaused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
                </Button>
              </div>
            </section>

            <section className="pelegrini-home-modules" aria-label="Módulos disponíveis">
              {visibleModules.length > 0 ? (
                <div className="pelegrini-home-module-grid" data-home-modules>
                  {visibleModules.map((module, index) => {
                    const Icon = module.icon;
                    return (
                      <div className="pelegrini-modules-card-entry" key={module.moduloKey}
                        style={{ '--module-order': index } as CSSProperties}>
                        <button type="button" className="pelegrini-home-module-card pelegrini-glass" onClick={() => handleModuleClick(module)}
                          disabled={module.disabled}>
                          <span className="pelegrini-home-module-icon"><Icon aria-hidden="true" /></span>
                          <ArrowRight className="pelegrini-home-module-arrow" aria-hidden="true" />
                          <span className="pelegrini-home-module-title">{module.title}</span>
                          <span className="pelegrini-home-module-description">{module.description}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="pelegrini-modules-status" role="status">
                  {empresaLoading || permissionsLoading ? 'Carregando módulos…' : 'Nenhum módulo disponível para este perfil.'}
                </p>
              )}
            </section>
          </div>
        </main>
      )}

      <ModuleDetailsDialog open={detailsDialogOpen} onOpenChange={setDetailsDialogOpen} module={selectedModuleForDetails} />
    </div>
  );
}
