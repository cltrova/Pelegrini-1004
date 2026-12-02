import { describe, expect, it } from 'vitest';
import { assertProductionEcommerceConfig } from '../../scripts/validateEcommerceConfig';

describe('production e-commerce configuration', () => {
  it('accepts the existing authenticated API origin', () => {
    expect(() => assertProductionEcommerceConfig({ VITE_MERCADOLIVRE_API_URL: 'https://ml-api-pelegrini.t2a.ia.br' })).not.toThrow();
  });
  it.each([undefined, '', 'http://ml-api-pelegrini.t2a.ia.br', 'https://example.com', 'https://ml-api-pelegrini.t2a.ia.br/api'])('blocks a production build without the real API origin (%s)', (value) => {
    expect(() => assertProductionEcommerceConfig({ VITE_MERCADOLIVRE_API_URL: value })).toThrow('VITE_MERCADOLIVRE_API_URL');
  });
});
