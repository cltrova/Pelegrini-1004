import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ResumoDetalhesPreparados, useFilaCobrancaPreparada, useResumoPerfilPreparado } from './ResumoDetalhesPreparados';
import { AnaliseClienteTab } from './AnaliseClienteTab';
import type { ResumoFilters } from '@/types/resumo';

vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: { getSession: async () => ({
  data: { session: { user: { id: 'usuario' }, access_token: 'sessao' } },
}) } } }));

const filtros: ResumoFilters = { search: 'Metal', status: 'vencida', empresa: 'Chevrolet — filial 2',
  anos: ['2026'], meses: ['11'], dataInicio: '2026-11-01', dataFim: '2026-11-30' };

afterEach(() => vi.unstubAllGlobals());

it('pede somente os gatilhos ativos e conserva o total da fila entre páginas', async () => {
  const resposta = (codigo: string) => Response.json({ cod_empresa_bi: '10041', filiais: [2, 3], hoje: '2026-12-02',
    gatilhos: { atrasado: 70, d0: 0, d1: 1, d3: 0 }, itens: [{ filial: 2, codigo, cliente: '001',
      nome_cliente: 'Cliente de Cobrança', vencimento: '2026-11-30', saldo: 12500, situacao: 'vencida',
      pagamento: null, gatilho: 'atrasado' }],
  }, { headers: { 'X-Data-As-Of': new Date().toISOString(), 'X-Data-Version': 'c1' } });
  const fetcher = vi.fn().mockResolvedValueOnce(resposta('001')).mockResolvedValueOnce(resposta('051'));
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient();
  const { result, rerender, unmount } = renderHook(({ pagina, versao }: { pagina: number; versao?: string }) =>
    useFilaCobrancaPreparada({ empresa: '10041', usuario: 'usuario' }, ['atrasado', 'd1'], pagina, versao, 0), {
    initialProps: { pagina: 0 },
    wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(result.current.data?.itens[0].d.valor).toBe(125));
  expect(result.current.data?.counts.atrasado).toBe(70);
  rerender({ pagina: 1, versao: 'c1' });
  await waitFor(() => expect(result.current.data?.itens[0].d.id).toBe('051'));
  expect(result.current.data?.counts.atrasado).toBe(70);
  const params = new URL(String(fetcher.mock.calls[1][0]), 'https://portal.test').searchParams;
  expect([params.get('visao'), params.get('gatilhos'), params.get('offset'), params.get('versao')])
    .toEqual(['cobranca', 'atrasado,d1', '50', 'c1']);
  unmount();
  client.clear();
});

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

it('consulta e pagina somente os títulos do cliente selecionado', async () => {
  const resposta = (codigo: string, cliente: string) => Response.json({
    cod_empresa_bi: '10041', filiais: [2, 3], hoje: '2026-12-02',
    perfil: { codCliente: '001', cliente: 'Metal Peças', qtdDuplicatas: 26, pontualidadeScore: 90 },
    itens: [{ filial: 2, codigo, cliente, documento: '2020-02-01', original: 1200, saldo: 0 }],
    totais: { titulos: 26, saldo_aberto_centavos: 0, recebido_centavos: 1200, pedidos_abertos: 0, pedidos_centavos: 0 },
  }, { headers: { 'X-Data-As-Of': new Date().toISOString(), 'X-Data-Version': 'p1' } });
  const fetcher = vi.fn().mockResolvedValueOnce(resposta('A', '001')).mockResolvedValueOnce(resposta('B', '002'));
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { result, rerender, unmount } = renderHook(({ pagina, versao }: { pagina: number; versao?: string }) =>
    useResumoPerfilPreparado({ empresa: '10041', usuario: 'usuario' }, '001', pagina, versao), {
    initialProps: { pagina: 0 },
    wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(result.current.data?.titulos[0]?.valor).toBe(12));
  expect(result.current.data?.perfil.qtdDuplicatas).toBe(26);
  rerender({ pagina: 1, versao: 'p1' });
  await waitFor(() => expect(result.current.error?.message).toContain('cliente'));
  expect(result.current.data).toBeUndefined();
  expect(fetcher.mock.calls[0][0]).toContain('visao=perfil-cliente&cliente=001');
  expect(fetcher.mock.calls[1][0]).toContain('offset=25');
  expect(fetcher.mock.calls[1][0]).toContain('versao=p1');
  unmount();
  client.clear();
});

it('filtra a carteira histórica na VPS e retorna à primeira página ao mudar o vencimento', async () => {
  const resposta = (cliente: string, correspondentes = 60) => Response.json({
    cod_empresa_bi: '10041', filiais: [2, 3], hoje: '2026-12-02', total: 60, correspondentes,
    classes: { EXCELENTE: 59, BOM: 1, ATENCAO: 0, CRITICO: 0 }, concentracao_top_10: 50,
    itens: [{ codCliente: '001', cliente, classificacao: 'BOM', pontualidadeScore: 81, percentualNoPrazo: 100,
      atrasoMedioHistorico: 0, fEmAberto: 20, fAVencer: 35, fVencido: 0, fRecebido: 8, fQtdDuplicatas: 2,
      fQtdPagas: 1, fQtdVencidas: 0, fQtdPedidos: 1 }],
  }, { headers: { 'X-Data-As-Of': new Date().toISOString(), 'X-Data-Version': 'carteira-1' } });
  const fetcher = vi.fn().mockResolvedValueOnce(resposta('Cliente inicial'))
    .mockResolvedValueOnce(resposta('Cliente seguinte')).mockResolvedValueOnce(resposta('Cliente filtrado', 1));
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tela = render(<QueryClientProvider client={client}><AnaliseClienteTab clientes={[]} duplicatas={[]}
    carteiraPreparada fontePerfil={{ empresa: '10041', usuario: 'usuario' }} />
  </QueryClientProvider>);
  expect(await screen.findByText('Cliente inicial')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Próxima' }));
  expect(await screen.findByText('Cliente seguinte')).toBeInTheDocument();
  fireEvent.change(screen.getByTitle('Vencimento de'), { target: { value: '2025-01-01' } });
  expect(await screen.findByText('Cliente filtrado')).toBeInTheDocument();
  expect(screen.getByText(/1 de 60 clientes/)).toBeInTheDocument();
  const segunda = new URL(String(fetcher.mock.calls[1][0]), 'https://portal.test').searchParams;
  const filtrada = new URL(String(fetcher.mock.calls[2][0]), 'https://portal.test').searchParams;
  expect([segunda.get('visao'), segunda.get('offset'), segunda.get('versao')]).toEqual(['clientes', '50', 'carteira-1']);
  expect([filtrada.get('offset'), filtrada.get('venc_inicio'), filtrada.get('versao')]).toEqual(['0', '2025-01-01', null]);
  tela.unmount();
  client.clear();
});
