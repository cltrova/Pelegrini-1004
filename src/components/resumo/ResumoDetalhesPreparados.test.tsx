import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ResumoDetalhesPreparados } from './ResumoDetalhesPreparados';
import type { ResumoFilters } from '@/types/resumo';

vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: { getSession: async () => ({
  data: { session: { user: { id: 'usuario' }, access_token: 'sessao' } },
}) } } }));

const filtros: ResumoFilters = { search: 'Metal', status: 'vencida', empresa: 'Chevrolet — filial 2',
  anos: ['2026'], meses: ['11'], dataInicio: '2026-11-01', dataFim: '2026-11-30' };

afterEach(() => vi.unstubAllGlobals());

it('consulta filtros na VPS e mantém o total do recorte ao trocar de página', async () => {
  const resposta = (codigo: string, versao: string) => Response.json({
    cod_empresa_bi: '10041', filiais: [2], hoje: '2026-12-02',
    itens: [{ filial: 2, codigo, cliente: '001', nome_cliente: 'Metal Peças', documento: '2026-11-01',
      vencimento: '2026-11-30', saldo: 1200, recebido: 0, pagamento: null, situacao: 'vencida' }],
    totais: { titulos: 26, saldo_aberto_centavos: 38_450, recebido_centavos: 0, pedidos_abertos: 0, pedidos_centavos: 0 },
  }, { headers: { 'X-Data-As-Of': new Date().toISOString(), 'X-Data-Version': versao } });
  const fetcher = vi.fn().mockResolvedValueOnce(resposta('Fatura 01', 'v1'))
    .mockResolvedValueOnce(new Response(null, { status: 409 })).mockResolvedValueOnce(resposta('Fatura 26', 'v2'));
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tela = render(<QueryClientProvider client={client}><ResumoDetalhesPreparados
    visao="duplicatas" empresa="10041" usuario="usuario" filtros={filtros} />
  </QueryClientProvider>);
  expect(await screen.findByText('Fatura 01')).toBeInTheDocument();
  expect(screen.getByText(/26 duplicatas/)).toHaveTextContent('384,50');
  const [url, opcoes] = fetcher.mock.calls[0];
  const params = new URL(String(url), 'https://portal.test').searchParams;
  expect(Object.fromEntries(params)).toEqual({ cod_empresa_bi: '10041', cod_empresa: '2', visao: 'duplicatas',
    offset: '0', limit: '25', ordem: 'vencimento', direcao: 'asc', busca: 'Metal', status: 'vencida',
    venc_inicio: '2026-11-01', venc_fim: '2026-11-30', anos: '2026', meses: '11' });
  expect(opcoes.headers.Authorization).toBe('Bearer sessao');
  fireEvent.click(screen.getByRole('button', { name: 'Próxima página' }));
  expect(await screen.findByText('Fatura 26')).toBeInTheDocument();
  expect(String(fetcher.mock.calls[1][0])).toContain('offset=25');
  expect(String(fetcher.mock.calls[1][0])).toContain('versao=v1');
  expect(String(fetcher.mock.calls[2][0])).not.toContain('versao=');
  expect(screen.getByText('Página 2 de 2')).toBeInTheDocument();
  tela.unmount();
  client.clear();
});
