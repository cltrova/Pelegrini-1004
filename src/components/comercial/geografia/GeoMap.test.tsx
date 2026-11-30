import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GeoMap, fetchMunicipalityCatalog } from './GeoMap';

const requests: string[] = [];
const currency = (value: number) => `R$ ${value}`;

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input, 'http://pelegrini.test');
    if (url.origin !== 'http://pelegrini.test' || !url.pathname.startsWith('/geografia/')) {
      throw new Error(`Requisição externa no mapa: ${input}`);
    }
    requests.push(url.pathname);
    const content = await readFile(resolve('public', `.${url.pathname}`), 'utf8');
    return new Response(content, { headers: { 'Content-Type': 'application/json' } });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('GeoMap com malhas locais', () => {
  it('carrega por UF, colore valores com sinal e revela cidades sem valor no zoom 8', async () => {
    const onDetails = vi.fn();
    const { rerender } = render(
      <GeoMap
        level="cidade"
        state="MG"
        metricLabel="Faturamento"
        formatValue={currency}
        onDetails={onDetails}
        items={[
          { key: '3106200', label: 'Belo Horizonte', value: 200 },
          { key: '3170206', label: 'Uberlândia', value: -20 },
          { key: '3154606', label: 'Ribeirão das Neves', value: 0 },
          { key: '3162922', label: 'São Joaquim de Bicas', value: null },
        ]}
      />,
    );

    expect(await screen.findByRole('button', { name: 'Belo Horizonte' }, { timeout: 5000 })).toHaveAttribute('data-tone', 'positive');
    expect(screen.getByRole('button', { name: 'Uberlândia' })).toHaveAttribute('data-tone', 'negative');
    expect(screen.queryByRole('button', { name: 'Ribeirão das Neves' })).toBeNull();
    expect(screen.getByRole('link', { name: /IBGE.*simplificada/ })).toHaveAttribute('href', '/geografia/PROVENIENCIA.md');
    expect(requests).toEqual(['/geografia/brasil.json', '/geografia/municipios/MG.json']);

    fireEvent.doubleClick(screen.getByRole('button', { name: 'Belo Horizonte' }));
    expect(await screen.findByRole('button', { name: 'Ribeirão das Neves' })).toHaveAttribute('data-tone', 'zero');
    expect(screen.getByRole('button', { name: 'São Joaquim de Bicas' })).toHaveAttribute('data-tone', 'missing');
    expect(screen.getByRole('button', { name: 'Contagem' })).toHaveAttribute('data-tone', 'missing');
    fireEvent.click(screen.getByRole('button', { name: 'Ribeirão das Neves' }), { detail: 1 });
    expect(onDetails).toHaveBeenCalledWith({ key: '3154606', label: 'Ribeirão das Neves', value: 0 });
    rerender(<GeoMap level="cidade" state="MG" metricLabel="Faturamento" coveredKeys={['3118601']}
      items={[{ key: '3162922', label: 'São Joaquim de Bicas', value: null }]} />);
    expect(screen.getByRole('button', { name: 'Contagem' })).toHaveAttribute('data-tone', 'zero');
    expect(screen.getByRole('button', { name: 'São Joaquim de Bicas' })).toHaveAttribute('data-tone', 'missing');
    expect(requests.filter((url) => url.includes('/municipios/'))).toEqual(['/geografia/municipios/MG.json']);
  }, 12000);

  it('sincroniza destaque, encaminha Ctrl/Cmd e descarta o clique pendente no duplo clique', async () => {
    const onHighlight = vi.fn();
    const onSelect = vi.fn();
    const onDetails = vi.fn();
    const items = [{ key: 'Nordeste', label: 'Nordeste', value: 25 }];
    const props = { level: 'regiao' as const, items, onSelect, onDetails, onHighlight, metricLabel: 'Receita', formatValue: currency };
    const { rerender } = render(<GeoMap {...props} />);
    const northeast = await screen.findByRole('button', { name: 'Nordeste' });

    fireEvent.pointerEnter(northeast, { pointerType: 'mouse' });
    expect(onHighlight).toHaveBeenLastCalledWith('Nordeste');
    expect(screen.getByRole('tooltip')).toHaveTextContent('R$ 25');
    fireEvent.pointerLeave(northeast, { pointerType: 'mouse' });
    await waitFor(() => expect(onHighlight).toHaveBeenLastCalledWith(null));
    rerender(<GeoMap {...props} highlighted="Nordeste" selected={['Nordeste']} />);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Nordeste');
    expect(northeast).toHaveAttribute('aria-pressed', 'true');

    vi.useFakeTimers();
    fireEvent.click(northeast, { detail: 1, ctrlKey: true });
    fireEvent.click(northeast, { detail: 2, ctrlKey: true });
    fireEvent.doubleClick(northeast, { ctrlKey: true });
    act(() => vi.runOnlyPendingTimers());
    expect(onSelect).not.toHaveBeenCalled();
    expect(onDetails).toHaveBeenCalledWith(items[0]);

    fireEvent.click(northeast, { detail: 1, metaKey: true });
    act(() => vi.runOnlyPendingTimers());
    expect(onSelect).toHaveBeenCalledWith(items[0], true);
  });

  it('abre detalhes da cidade com o teclado na visão de vendedor e devolve o foco ao fechar o mapa ampliado', async () => {
    const item = { key: '5300108', label: 'Brasília', value: 25 };
    const onDetails = vi.fn();
    const onSelect = vi.fn();
    render(
      <GeoMap level="cidade" state="DF" items={[item]} seller onDetails={onDetails} onSelect={onSelect} metricLabel="Clientes" />,
    );
    const city = await screen.findByRole('button', { name: 'Brasília' });
    act(() => city.focus());
    expect(screen.getByRole('tooltip')).toHaveTextContent('Clientes 25');
    expect(screen.getByRole('tooltip')).not.toHaveTextContent('Brasília');
    fireEvent.keyDown(city, { key: 'Enter' });
    expect(onDetails).toHaveBeenCalledWith(item);
    expect(onSelect).not.toHaveBeenCalled();

    const expand = screen.getByRole('button', { name: 'Ampliar mapa' });
    fireEvent.click(expand);
    const dialog = await screen.findByRole('dialog', { name: 'Clientes por cidade · DF' });
    expect(within(dialog).getByRole('button', { name: 'Restaurar vista' })).toBeInTheDocument();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(expand).toHaveFocus();
  });

  it('preserva códigos ISO no mapa mundial e ignora itens sem uma geometria associada', async () => {
    const onSelect = vi.fn();
    const brazil = { key: 'BR', label: 'Brasil', value: 8 };
    render(
      <GeoMap
        level="pais"
        items={[brazil, { key: 'XX', label: 'País sem geometria', value: 200 }]}
        onSelect={onSelect}
        metricLabel="Receita"
      />,
    );
    const shape = await screen.findByRole('button', { name: 'Brasil' });
    fireEvent.keyDown(shape, { key: ' ' });
    expect(onSelect).toHaveBeenCalledWith(brazil, false);
    expect(screen.queryByRole('button', { name: 'País sem geometria' })).toBeNull();
    expect(requests).toEqual(['/geografia/paises.json']);
  });

  it('reutiliza os geocódigos oficiais do catálogo sem áreas estaduais operacionais', async () => {
    const catalog = await fetchMunicipalityCatalog(' rs ');
    expect(catalog).toHaveLength(497);
    expect(catalog).toContainEqual({ key: '4314902', label: 'Porto Alegre' });
    expect(catalog.every(({ key }) => /^43\d{5}$/.test(key))).toBe(true);
    expect(await fetchMunicipalityCatalog('UF inválida')).toEqual([]);
    expect(requests).toEqual(['/geografia/municipios/RS.json']);
  });
});
