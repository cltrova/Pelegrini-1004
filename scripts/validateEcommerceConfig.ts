/** Prevent publication of an interface-only e-commerce module. Never include credentials in errors. */
export function assertProductionEcommerceConfig(env: Record<string, string | undefined>): void {
  const value = env.VITE_MERCADOLIVRE_API_URL;
  if (value !== 'https://ml-api-pelegrini.t2a.ia.br' && value !== 'https://ml-api-pelegrini.t2a.ia.br/') {
    throw new Error('Build interrompido: configure VITE_MERCADOLIVRE_API_URL com a origem HTTPS da API Mercado Livre da Pelegrini.');
  }
}
