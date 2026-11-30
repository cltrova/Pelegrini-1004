import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeoRanking } from './GeoRanking';

const arquivo = vi.hoisted(() => ({ rows: vi.fn(), write: vi.fn() }));
vi.mock('xlsx', () => ({
  utils: { json_to_sheet: arquivo.rows, book_new: vi.fn(), book_append_sheet: vi.fn() },
  writeFile: arquivo.write,
}));

const locais = [
  { key: '3170206', label: 'Uberlândia', value: 200, uf: 'MG', ibge: '3170206' },
  { key: '3548906', label: 'São Carlos', value: 100, uf: 'SP', ibge: '3548906' },
];

function show(available = false) {
  const onActive = vi.fn();
  const onSelect = vi.fn();
  const onDetails = vi.fn();
  render(<GeoRanking level="cidade" locations={locais} monetary active={null} selected={['3170206']}
    canConfirmZeroBuyers={available}
    neverBilled={available ? [{ key: '3106200', label: 'Belo Horizonte', uf: 'MG', ibge: '3106200', value: 0 }] : []}
    onActive={onActive} onSelect={onSelect} onDetails={onDetails} />);
  return { onActive, onSelect, onDetails };
}

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe('Ranking da Geografia', () => {
  it('busca cidades sem acento e sincroniza o destaque com o mapa', () => {
    const { onActive } = show();
    expect(screen.getByRole('button', { name: /^1 Uberlândia/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'sao carlos' } });
    const list = screen.getByRole('region', { name: 'Localidades do ranking' });
    expect(within(list).queryByText('Uberlândia')).not.toBeInTheDocument();
    const row = within(list).getByRole('button', { name: /^2 São Carlos/ });
    fireEvent.mouseEnter(row);
    expect(onActive).toHaveBeenCalledWith('3548906');
  });

  it('combina Ctrl e cancela a seleção pendente ao abrir detalhes por duplo clique', () => {
    vi.useFakeTimers();
    const { onSelect, onDetails } = show();
    const row = screen.getByRole('button', { name: /^2 São Carlos/ });
    fireEvent.click(row, { detail: 1, ctrlKey: true });
    act(() => vi.runAllTimers());
    expect(onSelect).toHaveBeenCalledWith(locais[1], true);
    onSelect.mockClear();
    fireEvent.click(row, { detail: 1 });
    fireEvent.click(row, { detail: 2 });
    fireEvent.doubleClick(row);
    act(() => vi.runAllTimers());
    expect(onDetails).toHaveBeenCalledWith(locais[1]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('permite alternar e combinar a seleção por teclado e abrir detalhes', () => {
    const { onSelect, onDetails } = show();
    const row = screen.getByRole('button', { name: /^2 São Carlos/ });
    fireEvent.keyDown(row, { key: 'Enter' });
    fireEvent.keyDown(row, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(row, { key: 'Enter', shiftKey: true });
    expect(onSelect.mock.calls).toEqual([[locais[1], false], [locais[1], true]]);
    expect(onDetails).toHaveBeenCalledWith(locais[1]);
  });

  it('só habilita o XLSX de municípios com cobertura fiscal', async () => {
    const semCobertura = show();
    fireEvent.click(screen.getByRole('button', { name: 'Nunca faturaram' }));
    expect(screen.getByText('O RSYS ainda não confirmou a cobertura fiscal deste recorte.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Baixar municípios em XLSX' })).toBeDisabled();
    expect(semCobertura.onSelect).not.toHaveBeenCalled();
  });

  it('gera XLSX a partir dos municípios confirmados com cidade, UF e código do IBGE', async () => {
    show(true);
    fireEvent.click(screen.getByRole('button', { name: 'Nunca faturaram' }));
    fireEvent.click(screen.getByRole('button', { name: 'Baixar municípios em XLSX' }));
    await waitFor(() => expect(arquivo.write).toHaveBeenCalled());
    expect(arquivo.rows).toHaveBeenCalledWith([{ Cidade: 'Belo Horizonte', UF: 'MG', 'Código IBGE': '3106200' }]);
  });
});
