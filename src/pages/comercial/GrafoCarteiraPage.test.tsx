import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {} from '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { desenharMapa, desenharRealce, enquadrar } from '@/components/comercial/grafo-carteira/desenho';
import { montarLayout, type DadosGrafo } from '@/components/comercial/grafo-carteira/modelo';
import GrafoCarteiraPage from './GrafoCarteiraPage';

const contexto = vi.hoisted(() => ({ filial: 'chevrolet' }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'gestor' } }) }));
vi.mock('@/hooks/useEmpresaAtiva', () => ({ useEmpresaAtiva: () => ({ codEmpresaAtiva: '1004', isLoading: false }) }));
vi.mock('@/contexts/FilialSelecionadaContext', () => ({
  useFilialSelecionada: () => ({ filialAtiva: contexto.filial, carregandoFilial: false }),
}));
vi.mock('@/pages/visitas/portalSession', () => ({ tokenPortal: async () => 'sessao-teste' }));
vi.mock('@/components/comercial/grafo-carteira/desenho', async importOriginal => ({
  ...await importOriginal<typeof import('@/components/comercial/grafo-carteira/desenho')>(),
  desenharMapa: vi.fn(),
  desenharRealce: vi.fn(),
}));

const dados = (empresa: DadosGrafo['empresa'], nome = 'Oficina São João'): DadosGrafo => ({
  empresa,
  periodo: { inicio: '2025-12-16', fim: '2026-12-15' },
  clientes: [{ id: 'cliente:77', codigo: '77', nome, ultimaCompra: '2026-12-14', faturamentoCentavos: 95000 }],
  grupos: [
    { id: 'segmento:oficina', nome: 'Oficina', tipo: 'segmento', quantidadeClientes: 1, faturamentoCentavos: 95000 },
    { id: 'cidade:uberlandia', nome: 'Uberlândia · MG', tipo: 'cidade', quantidadeClientes: 1, faturamentoCentavos: 95000 },
    { id: 'marca:skf', nome: 'SKF', tipo: 'marca', quantidadeClientes: 1, faturamentoCentavos: 95000 },
  ],
  conexoes: ['segmento:oficina', 'cidade:uberlandia', 'marca:skf'].map(grupoId => ({
    grupoId, clienteId: 'cliente:77', faturamentoCentavos: 95000,
  })),
});

const quadro = { largura: 900, altura: 600, densidade: 1, escura: true };

function renderizar() {
  const cache = new QueryClient();
  const fetcher = vi.fn(async (url: string) => {
    const empresa = url.endsWith('10041') ? '10041' : '1004';
    return Response.json(dados(empresa, empresa === '10041' ? undefined : 'Oficina Transmissão'), {
      headers: { 'X-Data-As-Of': new Date().toISOString() },
    });
  });
  vi.stubGlobal('fetch', fetcher);
  const componente = <QueryClientProvider client={cache}><GrafoCarteiraPage /></QueryClientProvider>;
  return { ...render(componente), cache, fetcher };
}

beforeEach(() => {
  contexto.filial = 'chevrolet';
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId = 1;
    pointerType = 'mouse';
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(() => new DOMRect(0, 0, quadro.largura, quadro.altura));
  Object.defineProperty(HTMLCanvasElement.prototype, 'setPointerCapture', { value: vi.fn(), configurable: true });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('mantém a busca no mapa sem cabeçalho e isola a troca de empresa', async () => {
  const { fetcher, rerender, cache, container } = renderizar();
  const busca = await screen.findByRole('searchbox');
  expect(container.querySelector('header')).toBeNull();
  expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('cod_empresa_bi=10041'),
    expect.objectContaining({ headers: { Authorization: 'Bearer sessao-teste' } }));
  fireEvent.change(busca, { target: { value: '77' } });
  fireEvent.click(screen.getByRole('button', { name: '77 Oficina São João' }));
  fireEvent.click(screen.getByRole('button', { name: 'Abrir detalhes de Oficina São João' }));
  const detalhes = await screen.findByRole('dialog');
  expect(within(detalhes).getByText('14/12/2026')).toBeVisible();
  expect(within(detalhes).getByText(/950,00/)).toBeVisible();
  expect(within(detalhes).getByText('Uberlândia · MG')).toBeVisible();
  expect(within(detalhes).getByText('SKF')).toBeVisible();
  fireEvent.keyDown(detalhes, { key: 'Escape' });
  expect(screen.queryByRole('button', { name: 'Abrir detalhes de Oficina São João' })).not.toBeInTheDocument();
  contexto.filial = 'transmissao';
  rerender(<QueryClientProvider client={cache}><GrafoCarteiraPage /></QueryClientProvider>);
  await screen.findByText(/Casa da Transmissão/);
  expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining('cod_empresa_bi=1004'), expect.anything());
  expect(screen.getByRole('searchbox')).toHaveValue('');
});

it('redesenha somente o realce no hover e abre detalhes do grupo com dois cliques', async () => {
  renderizar();
  const canvas = await screen.findByLabelText(/Mapa interativo da carteira/);
  await waitFor(() => expect(desenharMapa).toHaveBeenCalled());
  const layout = montarLayout(dados('10041'));
  const camera = enquadrar(layout, quadro);
  const segmento = layout.nos.get('segmento:oficina')!;
  const coordenadas = { clientX: segmento.x * camera.zoom + camera.x, clientY: segmento.y * camera.zoom + camera.y };
  const total = vi.mocked(desenharMapa).mock.calls.length;
  fireEvent.pointerMove(canvas, coordenadas);
  await waitFor(() => expect(desenharRealce).toHaveBeenLastCalledWith(expect.anything(), expect.anything(),
    expect.anything(), expect.anything(), 'segmento:oficina'));
  expect(desenharMapa).toHaveBeenCalledTimes(total);
  const conexoes = screen.getByRole('button', { name: 'Mostrar conexões gerais' });
  expect(conexoes).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(conexoes);
  expect(conexoes).toHaveAttribute('aria-pressed', 'true');
  await waitFor(() => expect(desenharMapa).toHaveBeenLastCalledWith(expect.anything(), expect.anything(),
    expect.anything(), expect.anything(), null, true));
  fireEvent.pointerDown(canvas, coordenadas);
  fireEvent.pointerUp(canvas, coordenadas);
  expect(screen.getByRole('button', { name: 'Abrir detalhes de Oficina' })).toBeVisible();
  fireEvent.doubleClick(canvas, coordenadas);
  const detalhes = await screen.findByRole('dialog');
  expect(within(detalhes).getByText('Clientes conectados')).toBeVisible();
  expect(within(detalhes).getByText('Oficina São João')).toBeVisible();
});
