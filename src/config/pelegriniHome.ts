import type { UserModuleKey } from '@/hooks/useUserModulePermissions';
import { getFilialAccessState, type FilialAccessInput } from '@/utils/filialAccess';

export type PelegriniHomeBranch = 'transmissao' | 'chevrolet';

export interface PelegriniHomeModule {
  title: 'WhatsApp' | 'Comercial' | 'Operacional' | 'Financeiro' | 'E-Commerce';
  description: string;
  path: string;
  features: string[];
  moduloKey: UserModuleKey | 'ecommerce';
  accent: 'emerald' | 'purple' | 'orange' | 'blue' | 'cyan';
  branchOnly?: PelegriniHomeBranch;
  permissionKey?: UserModuleKey;
  hidden?: boolean;
}

export const pelegriniBrand = {
  name: 'Operação CT/CCH',
  subtitle: 'Gestao automotiva por filial',
  eyebrow: 'Casa da Transmissao | Casa do Chevrolet',
  headline: 'Casa da Transmissão e Casa do Chevrolet em tempo real',
  footer: 'Casa da Transmissao · Casa do Chevrolet',
  version: 'v1.0.0',
} as const;

export const pelegriniModules: PelegriniHomeModule[] = [
  {
    title: 'WhatsApp',
    description: 'Conversas, agentes e fila de atendimento para manter o ritmo do balcao.',
    path: '/whatsapp',
    features: ['Chat', 'Agentes', 'Relatorios'],
    moduloKey: 'whatsapp',
    accent: 'emerald',
    hidden: true,
  },
  {
    title: 'Comercial',
    description: 'Vendas, metas, clientes e cotações.',
    path: '/comercial/dashboard',
    features: ['Metas', 'Clientes', 'Produtos'],
    moduloKey: 'comercial',
    accent: 'purple',
  },
  {
    title: 'Operacional',
    description: 'Estoque, disponibilidade e giro de peças.',
    path: '/operacional/estoque',
    features: ['Estoque', 'Giro', 'Alertas'],
    moduloKey: 'operacional',
    accent: 'orange',
  },
  {
    title: 'Financeiro',
    description: 'DRE, resultados e contas a receber.',
    path: '/financeiro',
    features: ['Resumo', 'DRE', 'Cobranca'],
    moduloKey: 'financeiro',
    accent: 'blue',
  },
  {
    title: 'E-Commerce',
    description: 'Anúncios e pedidos do Mercado Livre.',
    path: '/ecommerce',
    features: ['Anuncios', 'Pedidos', 'Integracao'],
    moduloKey: 'ecommerce',
    permissionKey: 'ecommerce',
    accent: 'cyan',
    branchOnly: 'chevrolet',
  },
];

export function getPelegriniVisibleModules(branch?: PelegriniHomeBranch): PelegriniHomeModule[] {
  return pelegriniModules.filter((module) => (
    !module.hidden && (!module.branchOnly || module.branchOnly === branch)
  ));
}

export const pelegriniAdminEntry = {
  title: 'Configuracoes',
  description: 'Empresas, modulos, endpoints e parametros locais do painel.',
  path: '/configuracoes',
  features: ['Endpoints', 'Empresas', 'Modulos'],
} as const;

export function getPelegriniBranchAvailability(input: FilialAccessInput): Record<string, boolean> {
  return Object.fromEntries(
    getFilialAccessState(input).items.map((filial) => [filial.id, !filial.blocked]),
  );
}
