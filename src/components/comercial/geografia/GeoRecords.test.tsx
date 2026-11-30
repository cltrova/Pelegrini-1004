import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { saveAs } from 'file-saver';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { read, utils } from 'xlsx';
import { GeoRecords } from './GeoRecords';
import { defaultGeoFilters, geoManagerApi, type GeoPage, type GeoRecord } from './geografiaApi';

vi.mock('@/pages/visitas/portalSession', () => ({ tokenPortal: vi.fn() }));
vi.mock('file-saver', () => ({ saveAs: vi.fn() }));

const records = vi.spyOn(geoManagerApi, 'records');
const exportRecords = vi.spyOn(geoManagerApi, 'export');
const common = {
  empresa: '1004',
  userId: 'gestora-1',
  filters: defaultGeoFilters(new Date('2026-04-20T13:00:00Z')),
  kind: 'clientes',
  onKindChange: vi.fn(),
} as const;

function setup(overrides: Partial<React.ComponentProps<typeof GeoRecords>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function view(props: typeof overrides) {
    return <QueryClientProvider client={client}><GeoRecords {...common} {...props} /></QueryClientProvider>;
  }
  return { ...render(view(overrides)), view };
}

function fileAsBuffer(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

function selectExport(format: 'CSV' | 'XLSX') {
  fireEvent.keyDown(screen.getByRole('button', { name: 'Exportar' }), { key: 'Enter' });
  fireEvent.click(screen.getByRole('menuitem', { name: format }));
}

describe('GeoRecords', () => {
  beforeEach(() => {
    records.mockReset().mockResolvedValue({ items: [], total: 0 });
    exportRecords.mockReset().mockResolvedValue({ items: [], total: 0 });
    vi.mocked(saveAs).mockClear();
    common.onKindChange.mockClear();
  });

  it('carrega lotes do endpoint e reinicia da página 1 ao pesquisar e ordenar todo o recorte', async () => {
    const firstPage: GeoRecord[] = Array.from({ length: 50 }, (_, index) => ({
      id: String(index), nome: `Cliente ${index + 1}`,
    }));
    const nextRow = { id: '60', nome: 'Cliente 60', clienteRef: 'referência' };
    records.mockImplementation(async (_company, _filters, request) => {
      if (request.search) return { items: [nextRow], total: 1 };
      return { items: request.page === 1 ? firstPage : [{ id: '50', nome: 'Cliente 51' }], total: 51 };
    });
    const onOpenClient = vi.fn();
    setup({ locality: '3550308', opportunity: 'inativos90', onOpenClient });
    await screen.findByText('50 de 51 registros');
    expect(screen.queryByRole('button', { name: 'Abrir cliente Cliente 1' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Carregar mais' }));
    await screen.findByText('51 de 51 registros');
    expect(records).toHaveBeenLastCalledWith('1004', common.filters, expect.objectContaining({
      kind: 'clientes', locality: '3550308', opportunity: 'inativos90', page: 2,
    }), 'gestora-1', expect.any(AbortSignal));

    const search = screen.getByRole('searchbox', { name: 'Buscar registros' });
    fireEvent.change(search, { target: { value: 'Cli' } });
    fireEvent.change(search, { target: { value: 'Cliente 60' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir cliente Cliente 60' }));
    expect(onOpenClient).toHaveBeenCalledWith(nextRow);
    expect(records).toHaveBeenCalledTimes(3);
    const sortButton = within(screen.getByRole('columnheader', { name: 'Cliente' })).getByRole('button');
    sortButton.focus();
    fireEvent.click(sortButton);
    await waitFor(() => expect(records).toHaveBeenLastCalledWith('1004', common.filters, expect.objectContaining({
      sort: 'nome', descending: false, page: 1, search: 'Cliente 60',
    }), 'gestora-1', expect.any(AbortSignal)));
    expect(screen.getByRole('columnheader', { name: 'Cliente' })).toHaveAttribute('aria-sort', 'ascending');
    expect(sortButton).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Oportunidades' }));
    expect(common.onKindChange).toHaveBeenCalledWith('oportunidades');
  });

  it('exibe País no nível país, oculta a abertura sem callback e isola a consulta por usuário e empresa', async () => {
    records.mockImplementation(async (company, _filters, _request, userId) => ({
      items: [
        { id: '1', nome: `${company} ${userId}`, pais: 'BR', clienteRef: 'X' },
        { id: '2', nome: 'Cliente internacional', pais: ' us ' },
        { id: '3', nome: 'Cliente sem código ISO', pais: 'Região comercial' },
        { id: '4', nome: 'Cliente com código desconhecido', pais: 'ZZ' },
      ],
      total: 4,
    }));
    const filters = { ...common.filters, level: 'pais' } as const;
    const { rerender, view } = setup({ filters });
    expect(await screen.findByRole('cell', { name: 'Brasil' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'País' })).toBeInTheDocument();
    for (const country of ['Estados Unidos', 'Região comercial', 'ZZ']) {
      expect(screen.getByRole('cell', { name: country })).toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: /Abrir cliente/ })).not.toBeInTheDocument();

    rerender(view({ filters, userId: 'gestora-2' }));
    expect(await screen.findByText('1004 gestora-2')).toBeInTheDocument();
    expect(screen.queryByText('1004 gestora-1')).not.toBeInTheDocument();
    rerender(view({ filters, empresa: '10041', userId: 'gestora-2' }));
    expect(await screen.findByText('10041 gestora-2')).toBeInTheDocument();
    expect(records).toHaveBeenCalledTimes(3);
  });

  it('distingue erro, carregamento e recorte vazio e permite tentar de novo', async () => {
    records.mockRejectedValueOnce(new Error('RSYS temporariamente indisponível'));
    setup();
    expect(screen.getByText('Carregando registros…')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('RSYS temporariamente indisponível');
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByText('Nenhum registro neste recorte.')).toBeInTheDocument();
    expect(screen.getByText('0 registros')).toBeInTheDocument();
  });

  it('exporta pelo endpoint o mesmo recorte, protege textos e mantém moeda numérica no XLSX', async () => {
    exportRecords.mockResolvedValue({
      total: 1,
      items: [{ id: 'full', nome: '=1+1', pais: 'BR', tipo: '   +1', cidade: '\tRio', documento: '@A";B', venda: -12.5 }],
    });
    const filters = { ...common.filters, level: 'pais' as const, clients: ['-001'], states: ['RJ', 'SP'] };
    setup({ kind: 'vendas', filters, locality: '3304557' });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar registros' }), { target: { value: ' =1' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Exportar' })).toBeEnabled());

    selectExport('CSV');
    await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));
    const csvFile = vi.mocked(saveAs).mock.calls[0][0] as Blob;
    const csv = new TextDecoder().decode(await fileAsBuffer(csvFile));
    expect(csv).toContain('"Busca";"\'=1"');
    expect(csv).toContain('"Clientes";"\'-001"');
    expect(csv).toContain('"\'=1+1"');
    expect(csv).toContain('"\'@A"";B"');
    expect(csv).toContain('"\'\tRio"');
    expect(csv).toContain('"\'=1+1";"Brasil"');

    selectExport('XLSX');
    await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(2));
    const workbookFile = vi.mocked(saveAs).mock.calls[1][0] as Blob;
    const workbook = read(await fileAsBuffer(workbookFile), { type: 'array', cellNF: true });
    const sheet = workbook.Sheets.Registros;
    const data = utils.sheet_to_json<(string | number)[]>(sheet, { header: 1 });
    const criteria = utils.sheet_to_json<string[]>(workbook.Sheets['Critérios'], { header: 1 });
    expect(data[1]).toContain("'=1+1");
    expect(data[1][data[0].indexOf('País')]).toBe('Brasil');
    expect(data[1]).toContain(-12.5);
    for (const cell of Object.keys(sheet).filter((key) => !key.startsWith('!'))) expect(sheet[cell].f).toBeUndefined();
    expect(criteria).toEqual(expect.arrayContaining([
      ['Busca', "'=1"], ['Clientes', "'-001"], ['UFs', 'RJ'], ['UFs', 'SP'], ['Localidade', '3304557'],
      ['Período', '01/04/2026 a 20/04/2026'],
    ]));
    for (const args of exportRecords.mock.calls) {
      expect(args).toEqual(['1004', filters, expect.objectContaining({
        kind: 'vendas', search: '=1', locality: '3304557',
      }), 'gestora-1', expect.any(AbortSignal)]);
      expect(args[2].page).toBeUndefined();
    }
  });

  it('descarta uma exportação em andamento ao trocar de usuário e sinaliza um retorno parcial', async () => {
    let finish: (page: GeoPage) => void;
    exportRecords.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { rerender, view } = setup();
    selectExport('CSV');
    const signal = exportRecords.mock.calls[0][4];
    expect(signal?.aborted).toBe(false);
    rerender(view({ userId: 'gestora-2' }));
    expect(signal?.aborted).toBe(true);
    await act(async () => finish({ items: [{ id: '1', nome: 'Cliente da primeira sessão' }], total: 1 }));
    expect(saveAs).not.toHaveBeenCalled();

    exportRecords.mockResolvedValueOnce({ items: [], total: 1 });
    selectExport('CSV');
    expect(await screen.findByRole('alert')).toHaveTextContent('A fonte retornou apenas parte do recorte');
    expect(saveAs).not.toHaveBeenCalled();
  });
});
