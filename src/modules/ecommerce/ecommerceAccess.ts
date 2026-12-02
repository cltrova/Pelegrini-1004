export const ecommercePages = [
  { key: 'ecommerce_overview', label: 'Visão geral', path: '/ecommerce' },
  { key: 'ecommerce_orders', label: 'Pedidos', path: '/ecommerce/pedidos' },
  { key: 'ecommerce_listings', label: 'Anúncios', path: '/ecommerce/anuncios' },
] as const;
export type EcommercePageKey = typeof ecommercePages[number]['key'];
export function hasEcommercePage(permissions: Record<string, unknown> | null | undefined, page: EcommercePageKey) {
  return permissions?.ecommerce_enabled === true && permissions[page] === true;
}
export function hasEcommerceAccess(permissions: Record<string, unknown> | null | undefined) {
  return ecommercePages.some(page => hasEcommercePage(permissions, page.key));
}
