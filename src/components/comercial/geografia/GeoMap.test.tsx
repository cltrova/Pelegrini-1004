import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GeoMap, fetchMunicipalityCatalog } from './GeoMap';
import type { BrazilMesh } from './geoMapData';

const requests: string[] = [];
const currency = (value: number) => `R$ ${value}`;
const readBrazil = async (): Promise<BrazilMesh> => JSON.parse(await readFile(resolve('public/geografia/brasil.json'), 'utf8'));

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
  it('mostra os municípios positivos sem seleção e todos os visíveis no zoom 8', async () => {
    const onDetails = vi.fn();
    const onSelect = vi.fn();
    const items = [
      { key: '3106200', label: 'Belo Horizonte', value: 200 },
      { key: '3170206', label: 'Uberlândia', value: -20 },
      { key: '3154606', label: 'Ribeirão das Neves', value: 0 },
      { key: '3162922', label: 'São Joaquim de Bicas', value: null },
    ];
    const props = { level: 'cidade' as const, state: 'MG', metricLabel: 'Faturamento', formatValue: currency, items, onDetails, onSelect };
    const { rerender } = render(<GeoMap {...props} />);

    expect(await screen.findByRole('button', { name: 'Belo Horizonte' }, { timeout: 5000 })).toHaveAttribute('data-tone', 'positive');
    expect(screen.queryByRole('button', { name: 'Uberlândia' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ribeirão das Neves' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'São Joaquim de Bicas' })).toBeNull();
    expect(screen.getByRole('link', { name: /IBGE.*simplificada/ })).toHaveAttribute('href', '/geografia/PROVENIENCIA.md');
    expect(requests).toEqual(['/geografia/brasil.json', '/geografia/municipios/MG.json']);

    rerender(<GeoMap {...props} selected={['3170206']} />);
    expect(screen.getByRole('button', { name: 'Uberlândia' })).toHaveAttribute('data-tone', 'negative');
    expect(screen.getByRole('button', { name: 'Uberlândia' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Belo Horizonte' })).toBeNull();
    rerender(<GeoMap {...props} />);

    fireEvent.doubleClick(screen.getByRole('button', { name: 'Belo Horizonte' }));
    expect(screen.getByText('8×')).toBeInTheDocument();
    const nearbyCity = await screen.findByRole('button', { name: 'Ribeirão das Neves' });
    expect(nearbyCity).toHaveAttribute('data-tone', 'zero');
    expect(screen.getByRole('button', { name: 'São Joaquim de Bicas' })).toHaveAttribute('data-tone', 'missing');
    expect(screen.getByRole('button', { name: 'Contagem' })).toHaveAttribute('data-tone', 'missing');
    expect(screen.queryByRole('button', { name: 'Uberlândia' })).toBeNull();
    expect(onDetails).not.toHaveBeenCalled();
    fireEvent.click(nearbyCity, { detail: 1 });
    fireEvent.click(nearbyCity, { detail: 2 });
    fireEvent.doubleClick(nearbyCity);
    expect(onDetails).toHaveBeenCalledExactlyOnceWith(items[2]);
    expect(nearbyCity).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();
    rerender(<GeoMap level="cidade" state="MG" metricLabel="Faturamento" coveredKeys={['3118601']}
      items={[{ key: '3162922', label: 'São Joaquim de Bicas', value: null }]} />);
    expect(screen.getByRole('button', { name: 'Contagem' })).toHaveAttribute('data-tone', 'zero');
    expect(screen.getByRole('button', { name: 'São Joaquim de Bicas' })).toHaveAttribute('data-tone', 'missing');
    expect(requests.filter((url) => url.includes('/municipios/'))).toEqual(['/geografia/municipios/MG.json']);
  }, 12000);

  it('sobrepõe as 27 divisas do IBGE aos cinco preenchimentos regionais sem capturar o clique', async () => {
    const { states } = await readBrazil();
    render(<GeoMap level="regiao" items={[]} metricLabel="Receita" />);
    await screen.findByRole('button', { name: 'Norte' });
    const map = screen.getByRole('group', { name: 'Áreas geográficas' });
    const regions = within(map).getAllByRole('button');
    expect(regions).toHaveLength(5);
    expect(regions.every((region) => region.getAttribute('fill')?.startsWith('url(#'))).toBe(true);
    const boundaries = map.querySelector('.pgeo-map__boundaries');
    expect(boundaries).toHaveAttribute('pointer-events', 'none');
    expect(boundaries).toHaveAttribute('aria-hidden', 'true');
    expect(boundaries?.previousElementSibling).toBe(regions[regions.length - 1]);
    const boundaryPath = map.querySelector('defs .pgeo-map__boundary-path');
    expect(boundaryPath?.getAttribute('d')).toBe(states.map(({ path }) => path).join(''));
    const strokes = [...(boundaries?.querySelectorAll('use') ?? [])];
    expect(strokes.map((stroke) => stroke.getAttribute('href')))
      .toEqual(Array(2).fill(`#${boundaryPath?.id}`));
  });

  it('renderiza todas as siglas de UF com tamanho adaptado ao espaço e ao zoom', async () => {
    const { states } = await readBrazil();
    render(<GeoMap level="uf" items={[]} metricLabel="Receita" />);
    const district = await screen.findByRole('button', { name: 'Distrito Federal' });
    expect(district).toHaveAttribute('data-tone', 'missing');
    const map = screen.getByRole('group', { name: 'Áreas geográficas' });
    expect(within(map).getAllByRole('button')).toHaveLength(27);
    expect(map.querySelector('.pgeo-map__boundaries')).toHaveAttribute('pointer-events', 'none');
    const labels = map.querySelector('.pgeo-map__state-labels');
    expect(labels).toHaveAttribute('aria-hidden', 'true');
    expect(labels).toHaveAttribute('pointer-events', 'none');
    const siglas = [...(labels?.querySelectorAll('text') ?? [])];
    expect(siglas.map((label) => label.textContent)).toEqual(states.map(({ key }) => key));
    for (const [index, sigla] of siglas.entries()) {
      const { bounds: [left, top, right, bottom] } = states[index];
      const x = Number(sigla.getAttribute('x'));
      const y = Number(sigla.getAttribute('y'));
      expect(x).toBeGreaterThan(left);
      expect(x).toBeLessThan(right);
      expect(y).toBeGreaterThan(top);
      expect(y).toBeLessThan(bottom);
    }
    const amazonas = within(map).getByText('AM');
    const [x, y] = states.find(({ key }) => key === 'AM')!.anchor;
    expect(amazonas).toHaveAttribute('x', String(x));
    expect(amazonas).toHaveAttribute('y', String(y));
    const df = within(map).getByText('DF');
    const sp = within(map).getByText('SP');
    const relativeSize = (label: HTMLElement) => Number(label.getAttribute('font-size'))
      / Number(map.getAttribute('viewBox')?.split(' ')[2]);
    const initialDfSize = relativeSize(df);
    expect(initialDfSize).toBeGreaterThan(0);
    expect(initialDfSize).toBeLessThan(relativeSize(sp));

    fireEvent.keyDown(map.parentElement!, { key: '+' });
    expect(relativeSize(df)).toBeGreaterThan(initialDfSize);
  });

  it('sincroniza hover e foco, anuncia a seleção e oferece detalhes pelo teclado', async () => {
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
    expect(northeast).toHaveAttribute('tabindex', '0');
    expect(northeast).toHaveAttribute('aria-keyshortcuts', 'Shift+Enter');
    const map = screen.getByRole('group', { name: 'Áreas geográficas' });
    expect(map.querySelector('.pgeo-map__outline[data-selected][data-highlighted]')).toBeInTheDocument();

    act(() => northeast.focus());
    fireEvent.keyDown(northeast, { key: 'ArrowRight' });
    const southeast = screen.getByRole('button', { name: 'Sudeste' });
    expect(southeast).toHaveFocus();
    expect(southeast).toHaveAttribute('tabindex', '0');
    expect(northeast).toHaveAttribute('tabindex', '-1');
    expect(map.querySelector('.pgeo-map__outline[data-focused] path')).toHaveAttribute('d', southeast.getAttribute('d'));
    fireEvent.keyDown(southeast, { key: 'Enter', shiftKey: true });
    expect(onDetails).toHaveBeenCalledExactlyOnceWith({ key: 'Sudeste', label: 'Sudeste', value: null });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('permite arrastar a partir de uma área e suprime o clique do arraste', async () => {
    const onSelect = vi.fn();
    render(<GeoMap level="uf" items={[]} onSelect={onSelect} metricLabel="Receita" />);
    const area = await screen.findByRole('button', { name: 'São Paulo' });
    const map = screen.getByRole('group', { name: 'Áreas geográficas' });
    const viewport = screen.getByRole('group', { name: 'Quadro do mapa' });
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 400));
    const start = map.getAttribute('viewBox');
    const pointer = (type: string, x: number, y: number, buttons: number) =>
      Object.assign(new MouseEvent(type, { bubbles: true, button: 0, buttons, clientX: x, clientY: y }), { pointerId: 1 });

    fireEvent(area, pointer('pointerdown', 360, 250, 1));
    fireEvent(viewport, pointer('pointermove', 400, 275, 1));
    expect(viewport).toHaveAttribute('data-dragging', 'true');
    expect(map.getAttribute('viewBox')).not.toBe(start);
    fireEvent(viewport, pointer('pointerup', 400, 275, 0));
    expect(viewport).not.toHaveAttribute('data-dragging');
    vi.useFakeTimers();
    fireEvent.click(area, { detail: 1 });
    act(() => vi.runOnlyPendingTimers());
    expect(onSelect).not.toHaveBeenCalled();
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
    expect(onDetails).toHaveBeenCalledExactlyOnceWith(item);
    expect(onSelect).not.toHaveBeenCalled();

    onDetails.mockClear();
    fireEvent.click(city, { detail: 1 });
    fireEvent.click(city, { detail: 2 });
    fireEvent.doubleClick(city);
    expect(onDetails).toHaveBeenCalledExactlyOnceWith(item);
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

  it.each([
    ['regiao', 'Nordeste', 'Nordeste'],
    ['uf', 'PR', 'Paraná'],
    ['pais', 'BR', 'Brasil'],
  ] as const)('seleciona em %s com clique e Ctrl/Cmd e abre detalhe sem seleção no duplo clique', async (level, key, label) => {
    const item = { key, label, value: 8 };
    const onSelect = vi.fn();
    const onDetails = vi.fn();
    render(<GeoMap level={level} items={[item]} onSelect={onSelect} onDetails={onDetails} metricLabel="Receita" />);
    const shape = await screen.findByRole('button', { name: label });
    vi.useFakeTimers();
    for (const modifiers of [{}, { ctrlKey: true }, { metaKey: true }]) {
      fireEvent.click(shape, { detail: 1, ...modifiers });
      act(() => vi.runOnlyPendingTimers());
    }
    expect(onSelect.mock.calls).toEqual([[item, false], [item, true], [item, true]]);

    onSelect.mockClear();
    fireEvent.click(shape, { detail: 1 });
    fireEvent.doubleClick(shape, { detail: 2 });
    act(() => vi.runOnlyPendingTimers());
    expect(onSelect).not.toHaveBeenCalled();
    expect(onDetails).toHaveBeenCalledExactlyOnceWith(item);
    expect(shape).toHaveFocus();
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
