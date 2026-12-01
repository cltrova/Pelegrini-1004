import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GeoFiltersPopover } from './GeoFilters';
import { defaultGeoFilters, geoManagerApi, type GeoOptions } from './geografiaApi';

vi.mock('@/pages/visitas/portalSession', () => ({ tokenPortal: vi.fn() }));

const options = vi.spyOn(geoManagerApi, 'options');
const baseOptions: GeoOptions = {
  countries: [{ key: 'BR', label: 'Brasil' }],
  regions: [],
  states: [{ key: 'SP', label: 'São Paulo' }, { key: 'ES', label: 'Espírito Santo' }],
  cities: [],
  clients: [],
  salespeople: [],
  owners: [],
};

function setup(value = defaultGeoFilters(), userId = 'gestora-1') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onApply = vi.fn();
  const view = render(
    <QueryClientProvider client={client}>
      <GeoFiltersPopover empresa="1004" userId={userId} value={value} onApply={onApply} />
    </QueryClientProvider>,
  );
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Filtros de geografia' }));
  return { ...view, client, onApply, open };
}

describe('GeoFiltersPopover', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-01T01:25:00Z'));
    options.mockReset().mockResolvedValue(baseOptions);
  });

  afterEach(() => vi.useRealTimers());

  it('consulta as sete dimensões no mesmo recorte e edita uma multiseleção com busca sem acentos', async () => {
    options.mockImplementation(async (_company, filters) => ({
      ...baseOptions,
      cities: filters.states.includes('SP') ? [{ key: 'SAO', label: 'São Carlos' }] : [],
    }));
    const { onApply, open } = setup();
    expect(options).not.toHaveBeenCalled();
    open();
    expect(screen.getByRole('dialog', { name: 'Filtros de geografia' })).toBeInTheDocument();
    for (const label of ['País', 'Região', 'UF', 'Cidade', 'Cliente', 'Vendedor da venda', 'Responsável pela carteira']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole('button', { name: 'UF' }));
    await screen.findByRole('checkbox', { name: 'São Paulo' });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar UF' }), { target: { value: 'sao' } });
    expect(screen.queryByRole('checkbox', { name: 'Espírito Santo' })).not.toBeInTheDocument();
    expect(options).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('checkbox', { name: 'São Paulo' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar UF' }), { target: { value: 'espirito' } });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Espírito Santo' }));

    fireEvent.click(screen.getByRole('button', { name: 'Cidade' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'São Carlos' }));
    fireEvent.change(screen.getByLabelText('Tipo de vendedor'), { target: { value: 'internal' } });
    fireEvent.change(screen.getByLabelText('Situação de vendedor'), { target: { value: 'inactive' } });
    fireEvent.change(screen.getByLabelText('Tipo de responsável'), { target: { value: 'external' } });
    fireEvent.change(screen.getByLabelText('Situação de responsável'), { target: { value: 'active' } });

    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({
      states: ['ES', 'SP'], cities: ['SAO'],
      sellerType: 'internal', sellerStatus: 'inactive', ownerType: 'external', ownerStatus: 'active',
    }));
  });

  it('usa o dia de Brasília e restaura o mês inicial, mantendo nível e métrica ao limpar', () => {
    const { open, onApply } = setup({ ...defaultGeoFilters(), countries: ['BR'], level: 'pais', metric: 'carteira' });
    open();
    expect(screen.getByLabelText('De')).toHaveValue('2026-02-01');
    expect(screen.getByLabelText('Até')).toHaveValue('2026-02-28');

    fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'year' } });
    expect(screen.getByLabelText('De')).toHaveValue('2026-01-01');
    expect(screen.getByLabelText('Até')).toHaveValue('2026-02-28');
    fireEvent.change(screen.getByLabelText('Ano'), { target: { value: '2024' } });
    expect(screen.getByLabelText('Até')).toHaveValue('2024-12-31');

    fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'month' } });
    fireEvent.change(screen.getByLabelText('Mês'), { target: { value: '2' } });
    expect(screen.getByLabelText('Até')).toHaveValue('2024-02-29');

    fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'manual' } });
    fireEvent.change(screen.getByLabelText('De'), { target: { value: '2024-03-01' } });
    expect(screen.getByRole('button', { name: 'Aplicar filtros' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'history' } });
    expect(screen.getByLabelText('De')).toHaveValue('');
    expect(screen.getByLabelText('Até')).toHaveValue('2026-02-28');

    fireEvent.click(screen.getByRole('button', { name: 'Limpar' }));
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByLabelText('De')).toHaveValue('2026-02-01');
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));
    expect(onApply).toHaveBeenCalledWith({ ...defaultGeoFilters(), level: 'pais', metric: 'carteira' });
  });

  it('descarta o rascunho no Escape e isola opções em cache por usuário e empresa', async () => {
    const value = defaultGeoFilters();
    const { open, client, rerender, onApply } = setup(value);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'País' }));
    await screen.findByRole('checkbox', { name: 'Brasil' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Brasil' }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    const trigger = screen.getByRole('button', { name: 'Filtros de geografia' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(onApply).not.toHaveBeenCalled();

    options.mockClear();
    open();
    fireEvent.click(screen.getByRole('button', { name: 'País' }));
    expect(await screen.findByRole('checkbox', { name: 'Brasil' })).not.toBeChecked();
    expect(options).not.toHaveBeenCalled();

    rerender(
      <QueryClientProvider client={client}>
        <GeoFiltersPopover empresa="10041" userId="gestora-2" value={value} onApply={onApply} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(options).toHaveBeenCalledWith('10041', value, 'gestora-2', expect.any(AbortSignal)));
  });

  it('permite recuperar as opções e aplica o histórico sem data inicial', async () => {
    options.mockRejectedValueOnce(new Error('Opções indisponíveis'));
    const { open, onApply } = setup();
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Opções indisponíveis');
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    fireEvent.click(screen.getByRole('button', { name: 'País' }));
    expect(await screen.findByRole('checkbox', { name: 'Brasil' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'history' } });
    fireEvent.change(screen.getByLabelText('Até'), { target: { value: '2026-01-20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ start: null, end: '2026-01-20' }));
  });
});
