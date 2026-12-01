import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import GeografiaVendedorPage from './GeografiaVendedorPage';

type GeoItem = { key: string; label: string; value: number };
type SellerInput = { uf?: string; cidade?: string; page?: number; search?: string };

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  userId: 'vendedor-a' as string | null,
  mapFails: false,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: mocks.userId ? { id: mocks.userId } : null, isLoading: false }),
}));

vi.mock('@/components/comercial/geografia/geografiaApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/comercial/geografia/geografiaApi')>(),
  fetchSellerGeo: mocks.fetch,
}));

vi.mock('@/components/comercial/geografia/GeoMap', () => ({
  GeoMap: ({ level, state, items, selected, highlighted, onHighlight, onSelect }: {
    level: string;
    state?: string;
    items: readonly GeoItem[];
    selected?: readonly string[];
    highlighted?: string | null;
    onHighlight: (key: string | null) => void;
    onSelect: (item: GeoItem, multi: boolean) => void;
  }) => {
    if (mocks.mapFails) throw new Error('Falha ao carregar a geometria');
    return (
      <div role="group" aria-label={level === 'uf' ? 'Mapa de UFs' : `Mapa de ${state}`}>
        {items.map((item) => (
          <button
            key={item.key}
            type="button"
            aria-label={`Mapa: ${item.label}`}
            aria-pressed={selected?.includes(item.key) ?? false}
            data-highlighted={highlighted === item.key}
            onFocus={() => onHighlight(item.key)}
            onBlur={() => onHighlight(null)}
            onClick={() => onSelect(item, false)}
          >
            {item.label}
          </button>
        ))}
      </div>
    );
  },
}));

const minas = { key: 'MG', label: 'Minas Gerais', value: 80 };
const beloHorizonte = { key: '3106200', label: 'Belo Horizonte', value: 22 };
const saoJoao = { key: '3162500', label: 'São João del Rei', value: 7 };
const overview = {
  total: 1500,
  states: [minas],
  cities: [beloHorizonte, saoJoao],
  cityMap: [beloHorizonte, saoJoao],
  cityTotal: 2,
  items: [],
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const app = () => (
    <QueryClientProvider client={client}>
      <GeografiaVendedorPage />
    </QueryClientProvider>
  );
  const view = render(app());
  return { refreshAuth: () => view.rerender(app()) };
}

function citiesPanel() {
  return within(screen.getByRole('region', { name: 'Cidades' }));
}

describe('GeografiaVendedorPage', () => {
  beforeEach(() => {
    mocks.fetch.mockReset().mockResolvedValue(overview);
    mocks.userId = 'vendedor-a';
    mocks.mapFails = false;
  });

  it('sincroniza UF, mapa e lista e volta à primeira página com uma busca sem acentos', async () => {
    const firstPage = [beloHorizonte, ...Array.from({ length: 19 }, (_, index) => ({
      key: `31000${String(index).padStart(2, '0')}`,
      label: `Município ${index + 1}`,
      value: 1,
    }))];
    const allCities = [...firstPage, saoJoao];
    mocks.fetch.mockImplementation(async ({ uf, page, search }: SellerInput) => {
      if (!uf) return overview;
      const cities = search === 'sao joao' || page === 2 ? [saoJoao] : firstPage;
      return { ...overview, total: 80, cities, cityMap: allCities, cityTotal: search ? 1 : 21 };
    });
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Filtros' }));
    expect(screen.getByRole('combobox', { name: 'UF' })).toHaveDisplayValue('Todas');
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Filtros de geografia' }), { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: 'Mapa: Minas Gerais' }));
    fireEvent.click(screen.getByRole('button', { name: 'Filtros' }));
    expect(screen.getByRole('combobox', { name: 'UF' })).toHaveValue('MG');
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Filtros de geografia' }), { key: 'Escape' });

    const cities = citiesPanel();
    const city = await cities.findByRole('button', { name: /Belo Horizonte/ });
    expect(cities.getAllByRole('listitem')).toHaveLength(20);
    expect(screen.getByText('1.500')).toBeVisible();
    const map = within(await screen.findByRole('group', { name: 'Mapa de MG' }));
    const saoJoaoOnMap = map.getByRole('button', { name: 'Mapa: São João del Rei' });
    fireEvent.focus(saoJoaoOnMap);
    fireEvent.focus(city);
    fireEvent.blur(saoJoaoOnMap);
    expect(map.getByRole('button', { name: 'Mapa: Belo Horizonte' })).toHaveAttribute('data-highlighted', 'true');

    fireEvent.click(cities.getByRole('button', { name: 'Próxima' }));
    expect(await cities.findByRole('button', { name: /São João del Rei/ })).toBeVisible();
    expect(await cities.findByText('Página 2 de 2')).toBeVisible();
    expect(cities.getAllByRole('listitem')).toHaveLength(1);

    fireEvent.change(cities.getByRole('searchbox', { name: 'Buscar cidade' }), { target: { value: ' São João ' } });
    await waitFor(() => expect(mocks.fetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ uf: 'MG', page: 1, search: 'sao joao' }), 'vendedor-a', expect.any(AbortSignal),
    ));
    expect(await cities.findByRole('button', { name: /São João del Rei/ })).toBeVisible();
    expect(cities.queryByRole('button', { name: /Belo Horizonte/ })).not.toBeInTheDocument();
    expect(map.getByRole('button', { name: 'Mapa: Belo Horizonte' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Filtros' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'UF' }), { target: { value: '' } });
    expect(await screen.findByRole('group', { name: 'Mapa de UFs' })).toBeVisible();
  });

  it('abre a cidade com o total e pagina uma tabela com apenas nomes em ordem alfabética', async () => {
    const items = [
      { id: '22', nome: 'Zilda' },
      ...Array.from({ length: 18 }, (_, index) => ({ id: String(index), nome: `Cliente ${index + 1}` })),
      { id: '23', nome: 'Álvaro' },
    ];
    mocks.fetch.mockImplementation(async ({ cidade, page, uf }: SellerInput) => {
      if (!cidade) return overview;
      if (uf !== 'MG') throw new Error('A consulta da cidade exige sua UF');
      return {
        ...overview,
        cityTotal: 22,
        items: page === 2 ? [{ id: '24', nome: 'Zoraide' }, { id: '25', nome: 'Zuleica' }] : items,
      };
    });
    renderPage();

    const city = await citiesPanel().findByRole('button', { name: /Belo Horizonte/ });
    fireEvent.click(city);
    const dialog = await screen.findByRole('dialog', { name: 'Belo Horizonte' });
    const clients = within(dialog);
    expect(await clients.findByText('22 clientes')).toBeVisible();
    expect(clients.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Cliente']);
    const names = clients.getAllByRole('cell');
    expect(names).toHaveLength(20);
    expect(names[0]).toHaveTextContent('Álvaro');
    expect(names[19]).toHaveTextContent('Zilda');
    expect(screen.getByRole('button', { name: 'Mapa: Minas Gerais', hidden: true })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(clients.getByRole('button', { name: 'Próxima' }));
    expect(await clients.findByRole('cell', { name: 'Zoraide' })).toBeVisible();
    expect(await clients.findByText('Página 2 de 2')).toBeVisible();
    expect(clients.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['Zoraide', 'Zuleica']);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(city).toHaveFocus());
  });

  it('permite consultar a cidade pela lista quando o mapa falha', async () => {
    mocks.mapFails = true;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.fetch.mockImplementation(async ({ cidade }: SellerInput) => cidade
      ? { ...overview, cityTotal: 1, items: [{ id: '1', nome: 'Ana' }] }
      : overview);

    try {
      renderPage();
      expect(await screen.findByText(/mapa indisponível/i)).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Filtros' }));
      fireEvent.change(screen.getByRole('combobox', { name: 'UF' }), { target: { value: 'MG' } });
      fireEvent.keyDown(screen.getByRole('dialog', { name: 'Filtros de geografia' }), { key: 'Escape' });
      fireEvent.click(await citiesPanel().findByRole('button', { name: /Belo Horizonte/ }));
      expect(await within(screen.getByRole('dialog')).findByRole('cell', { name: 'Ana' })).toBeVisible();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('usa a lista de cidades no mapa quando cityMap ainda não vem na resposta', async () => {
    mocks.fetch.mockResolvedValue({ ...overview, cityMap: undefined });
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Filtros' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'UF' }), { target: { value: 'MG' } });
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Filtros de geografia' }), { key: 'Escape' });
    const map = within(await screen.findByRole('group', { name: 'Mapa de MG' }));
    fireEvent.click(map.getByRole('button', { name: 'Mapa: São João del Rei' }));
    expect(await screen.findByRole('dialog', { name: 'São João del Rei' })).toBeVisible();
    expect(mocks.fetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ uf: 'MG', cidade: '3162500', page: 1 }), 'vendedor-a', expect.any(AbortSignal),
    );
  });

  it('fecha os detalhes e consulta uma carteira independente ao trocar de usuário', async () => {
    mocks.fetch.mockImplementation(async ({ cidade }: SellerInput, userId: string) => {
      if (userId === 'vendedor-b') return { ...overview, total: 3, cities: [], cityTotal: 0 };
      return cidade ? { ...overview, cityTotal: 1, items: [{ id: '1', nome: 'Ana' }] } : overview;
    });
    const { refreshAuth } = renderPage();

    fireEvent.click(await citiesPanel().findByRole('button', { name: /Belo Horizonte/ }));
    expect(await within(screen.getByRole('dialog')).findByRole('cell', { name: 'Ana' })).toBeVisible();
    mocks.userId = 'vendedor-b';
    refreshAuth();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('1.500')).not.toBeInTheDocument();
    expect(await screen.findByText('3')).toBeVisible();
    expect(citiesPanel().queryByRole('button', { name: /Belo Horizonte/ })).not.toBeInTheDocument();
    expect(mocks.fetch).toHaveBeenLastCalledWith({ page: 1 }, 'vendedor-b', expect.any(AbortSignal));
  });

  it('anuncia falha na consulta de clientes e permite tentar novamente', async () => {
    let available = false;
    mocks.fetch.mockImplementation(async ({ cidade }: SellerInput) => {
      if (!cidade) return overview;
      if (!available) throw new Error('Consulta indisponível');
      return { ...overview, cityTotal: 1, items: [{ id: '1', nome: 'Ana' }] };
    });
    renderPage();

    fireEvent.click(await citiesPanel().findByRole('button', { name: /Belo Horizonte/ }));
    const clients = within(screen.getByRole('dialog'));
    expect(await clients.findByRole('alert')).toHaveTextContent(/carregar os clientes/i);
    available = true;
    fireEvent.click(clients.getByRole('button', { name: 'Tentar novamente' }));
    expect(await clients.findByRole('cell', { name: 'Ana' })).toBeVisible();
  });
});
