const dashboard = () => import('./pages/comercial/MetasVendedoresPage');
const clientes = () => import('./pages/comercial/ClientesAnalysePage');
const produtos = () => import('./pages/comercial/ProdutosPage');
const estoque = () => Promise.all([
  import('./pages/operacional/EstoquePage'),
  import('./components/operacional/estoque/EstoqueOverview'),
]);

const routes: Record<string, () => Promise<unknown>> = {
  '/mobile': dashboard,
  '/comercial': dashboard,
  '/comercial/dashboard': dashboard,
  '/comercial/progresso-vendedor': dashboard,
  '/comercial/metas-diarias': dashboard,
  '/comercial/autenticacao': dashboard,
  '/comercial/clientes': clientes,
  '/comercial/grafo-carteira': () => import('./pages/comercial/GrafoCarteiraPage'),
  '/comercial/queda-clientes': clientes,
  '/comercial/produtos': produtos,
  '/comercial/marcas': produtos,
  '/comercial/comissao': () => import('./pages/comercial/ComissaoPage'),
  '/comercial/cotacoes': () => import('./pages/comercial/CotacoesAbertasPage'),
  '/comercial/perdidas': () => import('./pages/comercial/VendasPerdidasPage'),
  '/comercial/visitas': () => import('./pages/visitas/VisitasGerenciaPage'),
  '/operacional': estoque,
  '/operacional/estoque': estoque,
  '/operacional/estoque/retroativo': () => import('./pages/operacional/EstoqueRetroativoPage'),
  '/operacional/produtividade': () => import('./pages/operacional/ProdutividadePage'),
  '/operacional/distribuidores': () => Promise.all([
    import('./pages/operacional/DistribuidoresPage'),
    import('./components/operacional/estoque/DistributorEvolutionTab'),
  ]),
  '/financeiro/dre': () => import('./pages/financeiro/DrePage'),
  '/financeiro/variacao': () => import('./pages/financeiro/VariacaoPage'),
  '/financeiro/resumo': () => import('./pages/financeiro/ResumoPage'),
  '/financeiro/saldo-a-vencer': () => import('./pages/financeiro/SaldoAVencerPage'),
  '/whatsapp': () => import('./pages/whatsapp/ChatPage'),
  '/whatsapp/relatorio': () => import('./pages/whatsapp/RelatorioPage'),
  '/whatsapp/agentes': () => import('./pages/whatsapp/AgentesPage'),
  '/whatsapp/settings': () => import('./pages/whatsapp/SettingsPage'),
  '/ecommerce': () => import('./pages/ecommerce/EcommerceOverviewPage'),
  '/ecommerce/anuncios': () => import('./pages/ecommerce/EcommerceListingsPage'),
  '/ecommerce/pedidos': () => import('./pages/ecommerce/EcommerceOrdersPage'),
  '/ecommerce/configuracoes': () => import('./pages/ecommerce/EcommerceIntegrationPage'),
  '/configuracoes': () => import('./pages/ConfiguracoesPage'),
  '/configuracoes/usuarios': () => import('./pages/configuracoes/UsuariosPage'),
  '/configuracoes/empresas': () => import('./pages/configuracoes/EmpresasPage'),
  '/configuracoes/assistente-estoque': () => import('./pages/configuracoes/EstoqueAssistantSettingsPage'),
};

export function preloadRoute(pathname: string) {
  void routes[pathname]?.().catch(() => {});
}
