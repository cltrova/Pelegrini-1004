import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ComponentType, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CotacoesFilters, type CotacoesFilterOption } from '@/components/comercial/cotacoes/CotacoesFilters';
import { CotacaoDetailDrawer } from '@/components/comercial/cotacoes/CotacaoDetailDrawer';
import { CotacoesGestorPanel } from '@/components/comercial/cotacoes/CotacoesGestorPanel';
import { CotacoesKpis } from '@/components/comercial/cotacoes/CotacoesKpis';
import { CotacoesTable } from '@/components/comercial/cotacoes/CotacoesTable';
import { MotivoPerdaDialog } from '@/components/comercial/cotacoes/MotivoPerdaDialog';
import { useCotacoesAbertas, useVendasPerdidas } from '@/hooks/useCotacoesComerciais';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { supabase } from '@/integrations/supabase/client';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import {
  useMotivosPerda10041,
  useSalvarMotivoPerda10041,
  type MotivoPerda,
  type MotivoPerdaRegistro,
} from '@/hooks/useMotivosPerda';
import type { CotacaoComercial, CotacoesFiltros } from '@/types/cotacoesComerciais';
import { exportCotacoesExcel } from '@/utils/cotacoesExcel';

vi.mock('@/hooks/useCotacoesComerciais', () => ({
  useCotacoesAbertas: vi.fn(),
  useVendasPerdidas: vi.fn(),
}));

vi.mock('@/hooks/useEmpresaAtiva', () => ({ useEmpresaAtiva: vi.fn() }));
vi.mock('@/contexts/FilialSelecionadaContext', () => ({ useFilialSelecionada: vi.fn() }));

vi.mock('@/hooks/useMotivosPerda', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/hooks/useMotivosPerda')>();
  return {
    ...original,
    useMotivosPerda10041: vi.fn(),
    useSalvarMotivoPerda10041: vi.fn(),
  };
});

vi.mock('@/utils/cotacoesExcel', () => ({
  exportCotacoesExcel: vi.fn(),
}));

const emptyFilters: CotacoesFiltros = {
  busca: '',
  vendedores: [],
  clientes: [],
  status: [],
  motivos: [],
  diasMin: null,
  diasMax: null,
};

const vendedores: CotacoesFilterOption[] = [{ value: '59', label: 'ERLAN C.CH' }];
const clientes: CotacoesFilterOption[] = [{ value: '88', label: 'OFICINA CENTRAL' }];
const motivos: CotacoesFilterOption<MotivoPerda>[] = [{ value: 'preco', label: 'Preço' }];

const rows: CotacaoComercial[] = [
  {
    idCotacao: '9012',
    numeroCotacao: '9012',
    dataCotacao: '2026-08-01',
    dataValidade: '2026-08-15',
    codCliente: '88',
    nomeCliente: 'OFICINA CENTRAL',
    codVendedor: '59',
    nomeVendedor: 'ERLAN C.CH',
    valor: 12_345.67,
    status: 'aberta',
    motivoErp: null,
    diasEmAberto: 19,
    raw: { segredo: 'nao mostrar' },
  },
  {
    idCotacao: '9013',
    numeroCotacao: '9013',
    dataCotacao: '2026-08-02',
    dataValidade: null,
    codCliente: '89',
    nomeCliente: 'MECANICA NORTE',
    codVendedor: '60',
    nomeVendedor: 'ANA SILVA',
    valor: 3_000,
    status: 'recusada',
    motivoErp: 'Preco',
    diasEmAberto: 18,
    raw: { segredo: 'tambem nao mostrar' },
  },
];

const savedReason: MotivoPerdaRegistro = {
  id: 'reason-9013',
  cod_empresa_bi: '10041',
  id_cotacao: '9013',
  motivo: 'concorrencia',
  observacao: 'Fechou com concorrente local.',
  created_by: 'user-1',
  created_at: '2026-08-20T10:00:00Z',
  updated_at: '2026-08-20T10:00:00Z',
};

function mockSaveReason(overrides: Record<string, unknown> = {}) {
  vi.mocked(useSalvarMotivoPerda10041).mockReturnValue({
    mutateAsync: vi.fn().mockResolvedValue(savedReason),
    isPending: false,
    ...overrides,
  } as never);
}

describe('lost quote reason dialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSaveReason();
  });

  it('offers the fixed reason set and saves the selected reason for the canonical quote id', async () => {
    const mutateAsync = vi.fn().mockResolvedValue(savedReason);
    const onOpenChange = vi.fn();
    mockSaveReason({ mutateAsync });

    const { rerender } = render(<MotivoPerdaDialog open onOpenChange={onOpenChange} cotacao={rows[1]} registro={null} />);

    expect(screen.getByRole('dialog')).toHaveClass('commercial-overlay');
    fireEvent.click(screen.getByRole('combobox', { name: 'Motivo da perda' }));
    expect(screen.getByRole('listbox')).toHaveClass('commercial-overlay');
    expect(screen.getByText(/Cotação 9013/)).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Preço' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Prazo de entrega' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Condição de pagamento' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Concorrência' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Indisponibilidade de produto' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Cliente desistiu' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Cotação vencida' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'Preço' }));
    fireEvent.change(screen.getByLabelText('Observação'), { target: { value: '  Cliente escolheu menor preço.  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar motivo' }));

    expect(mutateAsync).toHaveBeenCalledWith({
      idCotacao: '9013',
      motivo: 'preco',
      observacao: '  Cliente escolheu menor preço.  ',
    });
    await Promise.resolve();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    rerender(<MotivoPerdaDialog open={false} onOpenChange={onOpenChange} cotacao={rows[1]} registro={null} />);
  });

  it('preloads an existing reason for editing', () => {
    render(<MotivoPerdaDialog open onOpenChange={vi.fn()} cotacao={rows[1]} registro={savedReason} />);

    expect(screen.getByRole('combobox', { name: 'Motivo da perda' })).toHaveTextContent('Concorrência');
    expect(screen.getByLabelText('Observação')).toHaveValue('Fechou com concorrente local.');
  });

  it('requires an observation for Outro without calling the mutation', () => {
    const mutateAsync = vi.fn();
    mockSaveReason({ mutateAsync });
    render(<MotivoPerdaDialog open onOpenChange={vi.fn()} cotacao={rows[1]} registro={null} />);

    fireEvent.click(screen.getByRole('combobox', { name: 'Motivo da perda' }));
    fireEvent.click(screen.getByRole('option', { name: 'Outro' }));
    fireEvent.click(screen.getByRole('button', { name: 'Salvar motivo' }));

    expect(screen.getByText('Informe a observação para o motivo Outro.')).toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('keeps the dialog and user input after a save error and surfaces it inline', async () => {
    const mutateAsync = vi.fn().mockRejectedValue(new Error('Permissão negada.'));
    const onOpenChange = vi.fn();
    mockSaveReason({ mutateAsync });
    render(<MotivoPerdaDialog open onOpenChange={onOpenChange} cotacao={rows[1]} registro={null} />);

    fireEvent.click(screen.getByRole('combobox', { name: 'Motivo da perda' }));
    fireEvent.click(screen.getByRole('option', { name: 'Outro' }));
    fireEvent.change(screen.getByLabelText('Observação'), { target: { value: 'Cliente encerrou o projeto.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar motivo' }));

    await act(async () => {
      await mutateAsync.mock.results[0].value.catch(() => undefined);
    });
    expect(screen.getByText('Permissão negada.')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Motivo da perda' })).toHaveTextContent('Outro');
    expect(screen.getByLabelText('Observação')).toHaveValue('Cliente encerrou o projeto.');
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('disables dialog controls while a save is pending', () => {
    mockSaveReason({ isPending: true });
    render(<MotivoPerdaDialog open onOpenChange={vi.fn()} cotacao={rows[1]} registro={null} />);

    expect(screen.getByRole('combobox', { name: 'Motivo da perda' })).toBeDisabled();
    expect(screen.getByLabelText('Observação')).toBeDisabled();
    const saveButton = screen.getByRole('button', { name: 'Salvando motivo' });
    expect(saveButton).toBeDisabled();
    expect(within(saveButton).getByTestId('loading-indicator')).toHaveClass('h-4', 'w-4');
  });
});

function FiltersHarness({
  mode,
  onApply,
  isApplying = false,
}: {
  mode: 'abertas' | 'perdidas';
  onApply: (filters: CotacoesFiltros) => void;
  isApplying?: boolean;
}) {
  const [pendingFilters, setPendingFilters] = useState(emptyFilters);

  return (
    <CotacoesFilters
      mode={mode}
      pendingFilters={pendingFilters}
      onPendingFiltersChange={setPendingFilters}
      vendedores={vendedores}
      clientes={clientes}
      motivos={motivos}
      onApply={onApply}
      onClear={vi.fn()}
      isApplying={isApplying}
    />
  );
}

describe('shared commercial quote components', () => {
  it('renders dense quote columns and canonical customer data without exposing raw records', () => {
    render(<CotacoesTable mode="abertas" rows={rows} motivos={new Map()} />);

    const table = screen.getByRole('table');

    expect(screen.getByRole('columnheader', { name: 'Cotacao' })).toBeInTheDocument();
    expect(table).toHaveClass('min-w-[67rem]');
    expect(table.parentElement).not.toHaveClass('overflow-x-auto');
    expect(screen.getAllByText('OFICINA CENTRAL')).toHaveLength(2);
    expect(screen.queryByText(/raw/i)).not.toBeInTheDocument();
    expect(screen.queryByText('nao mostrar')).not.toBeInTheDocument();
  });

  it('includes validity in each mobile open-quote card', () => {
    render(<CotacoesTable mode="abertas" rows={rows.slice(0, 1)} motivos={new Map()} />);

    const mobileCard = screen.getByRole('article');
    expect(within(mobileCard).getByText('Validade')).toBeInTheDocument();
    expect(within(mobileCard).getByText('15/08/2026')).toBeInTheDocument();
  });

  it('mounts one page of quotes at a time and opens details from the next page', () => {
    const list = Array.from({ length: 51 }, (_, index) => ({
      ...rows[0], idCotacao: String(9100 + index), numeroCotacao: String(9100 + index),
    }));
    const select = vi.fn();
    render(<CotacoesTable mode="abertas" rows={list} motivos={new Map()} onSelectCotacao={select} />);
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(51);
    expect(screen.getByText('1–50 de 51')).toBeVisible();
    expect(screen.queryByText('9150')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Próxima página' }));
    expect(screen.getByText('51–51 de 51')).toBeVisible();
    const last = within(table).getByRole('row', { name: /9150/ });
    fireEvent.click(within(last).getByRole('button', { name: 'Ver detalhes da cotação' }));
    expect(select).toHaveBeenCalledWith(list[50]);

    fireEvent.click(screen.getByRole('button', { name: 'Página anterior' }));
    expect(screen.getByText('1–50 de 51')).toBeVisible();
  });

  it('offers an accessible action to register a lost quote reason', () => {
    const onEditMotivo = vi.fn();

    render(<CotacoesTable mode="perdidas" rows={rows.slice(1)} motivos={new Map()} onEditMotivo={onEditMotivo} />);

    fireEvent.click(screen.getAllByRole('button', { name: /registrar motivo/i })[0]);

    expect(onEditMotivo).toHaveBeenCalledWith(rows[1]);
  });

  it('keeps pending filter changes local until the operator applies them', () => {
    const onApply = vi.fn();

    render(<FiltersHarness mode="abertas" onApply={onApply} />);

    fireEvent.change(screen.getByLabelText('Buscar cotacoes'), { target: { value: 'oficina' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    expect(screen.getByLabelText('Filtros avancados de cotacoes')).toHaveClass('commercial-overlay');
    fireEvent.change(screen.getByLabelText('Dias minimos em aberto'), { target: { value: '-4' } });

    expect(onApply).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));

    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ busca: 'oficina', diasMin: 0 }));
  });

  it('keeps the Apply width contract stable from idle to busy', () => {
    const view = render(<FiltersHarness mode="abertas" onApply={vi.fn()} />);
    const idleButton = screen.getByRole('button', { name: 'Aplicar' });
    const idleWidthClasses = Array.from(idleButton.classList).filter((className) => className.includes('w-'));

    view.rerender(<FiltersHarness mode="abertas" onApply={vi.fn()} isApplying />);
    const busyButton = screen.getByRole('button', { name: 'Aplicar' });
    const busyWidthClasses = Array.from(busyButton.classList).filter((className) => className.includes('w-'));

    expect(idleWidthClasses).toEqual(['min-w-24']);
    expect(busyWidthClasses).toEqual(idleWidthClasses);
    expect(within(busyButton).getByTestId('loading-indicator')).toBeInTheDocument();
  });

  it('renders only controls that apply to the selected quote mode', () => {
    const { rerender } = render(<FiltersHarness mode="abertas" onApply={vi.fn()} />);

    expect(screen.getByPlaceholderText('Buscar cotacao, cliente ou vendedor')).toBeInTheDocument();
    expect(screen.getByLabelText('Filtros de cotacoes')).toHaveAttribute('data-mode', 'abertas');
    expect(screen.getByRole('button', { name: 'Mais filtros' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Dias minimos em aberto')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Status' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Motivos' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    expect(screen.getByRole('group', { name: 'Vendedores' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Clientes' })).toBeInTheDocument();
    expect(screen.getByLabelText('Dias minimos em aberto')).toBeInTheDocument();
    expect(screen.getByLabelText('Filtros avancados de cotacoes')).toHaveClass('max-h-[calc(100dvh-2rem)]', 'overflow-y-auto');

    fireEvent.keyDown(document, { key: 'Escape' });
    rerender(<FiltersHarness mode="perdidas" onApply={vi.fn()} />);
    expect(screen.getByPlaceholderText('Buscar venda, cliente ou vendedor')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Buscar cotacao, cliente ou vendedor')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Filtros de cotacoes')).toHaveAttribute('data-mode', 'perdidas');
    expect(screen.queryByLabelText('Dias minimos em aberto')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    expect(screen.getByRole('group', { name: 'Status' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Motivos' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Cancelada' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Aberta' })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
  });

  it('keeps four stable KPI cells for the current quote mode', () => {
    render(
      <CotacoesKpis
        mode="abertas"
        kpis={{
          quantidade: 2,
          valorTotal: 15_345.67,
          ticketMedio: 7_672.835,
          tempoMedioEmAberto: 18.5,
          cotacoesVencidas: 1,
        }}
      />,
    );

    expect(screen.getByText('Cotacoes abertas')).toBeInTheDocument();
    expect(screen.getByText('Valor em aberto')).toBeInTheDocument();
    expect(screen.getByText('Tempo medio em aberto')).toBeInTheDocument();
    expect(screen.getByText('Cotacoes vencidas')).toBeInTheDocument();
  });

  it('renders compact mode-specific KPI metrics with complete values', () => {
    render(
      <CotacoesKpis
        mode="perdidas"
        kpis={{
          quantidade: 2,
          valorTotal: 15_345.67,
          ticketMedio: 7_672.835,
          motivoMaisFrequente: 'Preco muito longo para nao truncar',
        }}
      />,
    );

    const metrics = screen.getByLabelText('Indicadores comerciais');
    expect(metrics).toHaveAttribute('data-mode', 'perdidas');
    expect(screen.getByText('Valor perdido')).toBeInTheDocument();
    const lostValue = screen.getByText('Valor perdido').parentElement?.querySelector('.comercial-metric-value');
    expect(lostValue).toHaveAttribute('title', expect.stringContaining('15.345,67'));
    expect(lostValue).toHaveTextContent('15.345,67');
    expect(screen.getByText('Preco muito longo para nao truncar')).not.toHaveClass('truncate');
  });

  it('renders the open-quote priority strip and keeps its suggested actions', () => {
    render(<CotacoesGestorPanel mode="abertas" rows={openRows} motivos={new Map()} onSelectCotacao={vi.fn()} />);

    const priorityGrid = screen.getByText('Vencidas').parentElement?.parentElement;

    expect(screen.getByLabelText('Prioridades de cotacoes abertas')).toBeInTheDocument();
    expect(priorityGrid).toHaveClass('md:grid-cols-2', 'lg:grid-cols-[10rem_minmax(14rem,1fr)_12rem_minmax(18rem,1.25fr)]');
    expect(screen.getByText('Vencidas')).toBeInTheDocument();
    expect(screen.getByText('Maior tempo em aberto')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Priorizar OFICINA CENTRAL/i })).toBeInTheDocument();
    expect(screen.getByText(/19 dias/)).toBeInTheDocument();
  });

  it('uses the same registered-reason rule in the lost-sales KPI and concentration panel', () => {
    const rowsWithMissingReasons = [
      rows[1],
      { ...rows[1], idCotacao: '9016', numeroCotacao: '9016', motivoErp: 'Preço' },
      { ...rows[1], idCotacao: '9014', numeroCotacao: '9014', motivoErp: null },
      { ...rows[1], idCotacao: '9015', numeroCotacao: '9015', motivoErp: null },
    ];

    render(<CotacoesGestorPanel mode="perdidas" rows={rowsWithMissingReasons} motivos={new Map()} />);

    expect(screen.getByText('Preco')).toBeInTheDocument();
    expect(screen.getByText('2 perda(s)')).toBeInTheDocument();
    expect(screen.queryByText('Não informado')).not.toBeInTheDocument();
  });

  it('opens a focused side drawer with score, quote summary and reason context', () => {
    render(
      <CotacaoDetailDrawer
        open
        onOpenChange={vi.fn()}
        mode="perdidas"
        cotacao={lostRows[0]}
        motivos={new Map([['9201', lostReasons[0]]])}
      />,
    );

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveClass('commercial-overlay');
    expect(screen.getByRole('heading', { name: 'Cotação 9201' })).toBeInTheDocument();
    expect(screen.getByText('Score gestor')).toBeInTheDocument();
    expect(screen.getByText('Motivo consolidado')).toBeInTheDocument();
    expect(screen.getByText('Preço')).toBeInTheDocument();
    expect(screen.getByText('Concorrente ofereceu desconto.')).toBeInTheDocument();
  });

  it('opens the numbered quote and shows the RSYS items and total for its branch', async () => {
    const client = new QueryClient();
    const session = vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: { access_token: 'quote-session' } },
      error: null,
    } as Awaited<ReturnType<typeof supabase.auth.getSession>>);
    const fetchQuote = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      numero_cotacao: '9012',
      cod_empresa_bi: '10041',
      valor_total: '19.90',
      itens: [{
        id: 19, codigo: '214', descricao: 'Filtro de óleo',
        quantidade: '1.500', valor_unitario: '10.0000', valor_total: '15.00',
      }],
    }));

    function QuoteHarness() {
      const [cotacao, setCotacao] = useState<CotacaoComercial | null>(null);
      return (
        <>
          <CotacoesTable mode="abertas" rows={[rows[0]]} motivos={new Map()} onSelectCotacao={setCotacao} />
          <CotacaoDetailDrawer open={!!cotacao} onOpenChange={() => setCotacao(null)} mode="abertas"
            cotacao={cotacao} motivos={new Map()} empresaCotacao="10041" />
        </>
      );
    }

    try {
      render(<QueryClientProvider client={client}><QuoteHarness /></QueryClientProvider>);
      expect(fetchQuote).not.toHaveBeenCalled();
      fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Abrir cotação 9012' }));
      const drawer = screen.getByRole('dialog', { name: 'Cotação 9012' });
      expect(await within(drawer).findByText('Filtro de óleo')).toBeInTheDocument();
      expect(within(drawer).getByText('1,5')).toBeInTheDocument();
      expect(within(drawer).getByText(/19,90/)).toBeInTheDocument();
      expect(within(drawer).getByText(/15,00/)).toBeInTheDocument();
      const validade = within(drawer).getByText('Validade', { exact: true }).parentElement;
      const vendedor = within(drawer).getByText('Vendedor', { exact: true }).parentElement;
      expect(validade?.parentElement).toHaveClass('grid-cols-2');
      expect(validade?.nextElementSibling).toBe(vendedor);
      expect(fetchQuote).toHaveBeenCalledWith(
        '/api/comercial/preparado/cotacoes-abertas?cod_empresa_bi=10041&cotacao=9012',
        expect.objectContaining({ headers: { Authorization: 'Bearer quote-session' } }),
      );
    } finally {
      client.clear();
      session.mockRestore();
      fetchQuote.mockRestore();
    }
  });
});

const openRows: CotacaoComercial[] = [
  {
    idCotacao: '9101',
    numeroCotacao: '9101',
    dataCotacao: '2026-08-01',
    dataValidade: '2026-08-15',
    codCliente: '88',
    nomeCliente: 'OFICINA CENTRAL',
    codVendedor: '59',
    nomeVendedor: 'ERLAN C.CH',
    valor: 12_345.67,
    status: 'aberta',
    motivoErp: null,
    diasEmAberto: 19,
    raw: {},
  },
  {
    idCotacao: '9102',
    numeroCotacao: '9102',
    dataCotacao: '2026-08-13',
    dataValidade: '2026-08-30',
    codCliente: '89',
    nomeCliente: 'MECANICA NORTE',
    codVendedor: '60',
    nomeVendedor: 'ANA SILVA',
    valor: 3_000,
    status: 'aberta',
    motivoErp: null,
    diasEmAberto: 7,
    raw: {},
  },
  {
    idCotacao: '9103',
    numeroCotacao: '9103',
    dataCotacao: '2026-08-03',
    dataValidade: '2026-08-25',
    codCliente: '90',
    nomeCliente: 'AUTO PECAS SUL',
    codVendedor: '61',
    nomeVendedor: 'CARLA LIMA',
    valor: 2_500,
    status: 'aberta',
    motivoErp: null,
    diasEmAberto: 19,
    raw: {},
  },
];

type CotacoesAbertasPageModule = { default: ComponentType };

async function renderCotacoesAbertasPage() {
  const pageModule = await import(/* @vite-ignore */ './CotacoesAbertasPage') as CotacoesAbertasPageModule;
  const client = new QueryClient();
  return render(<pageModule.default />, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

function mockOpenQuotesQuery(overrides: Record<string, unknown> = {}) {
  vi.mocked(useCotacoesAbertas).mockReturnValue({
    data: openRows,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    ...overrides,
  } as never);
}

describe('open quotes page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-25T15:00:00Z'));
    vi.clearAllMocks();
    vi.mocked(useEmpresaAtiva).mockReturnValue({ codEmpresaAtiva: '1004', isLoading: false } as never);
    vi.mocked(useFilialSelecionada).mockReturnValue({ filialAtiva: 'transmissao' } as never);
    mockOpenQuotesQuery();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['transmissao', 'Casa da Transmissão', '1004'],
    ['chevrolet', 'Casa do Chevrolet', '10041'],
  ])('shows the %s branch identity in the compact toolbar', async (filial, name, code) => {
    vi.mocked(useFilialSelecionada).mockReturnValue({ filialAtiva: filial } as never);

    await renderCotacoesAbertasPage();

    const toolbar = screen.getByRole('button', { name: 'Mais filtros' }).closest('.workspace-toolbar') as HTMLElement;
    expect(within(toolbar).getByText(name)).toBeInTheDocument();
    expect(within(toolbar).getByText(`BI ${code}`)).toBeInTheDocument();
    expect(within(toolbar).getByRole('img')).toHaveAttribute('src', expect.stringContaining(filial));
  });

  it('shows selection needed without stale quotes when company 1004 has no filial', async () => {
    const view = await renderCotacoesAbertasPage();
    expect(screen.getByRole('table')).toHaveTextContent('9101');

    vi.mocked(useFilialSelecionada).mockReturnValue({ filialAtiva: null } as never);
    const { default: Page } = await import('./CotacoesAbertasPage');
    view.rerender(<Page />);

    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(within(screen.getByTestId('comercial-data-viewport')).getByRole('heading', { name: 'Selecione uma filial' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Indicadores comerciais')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /exportar/i })).toBeDisabled();
  });

  it('clears resolved rows during a filial switch and fills the retained viewport with loading', async () => {
    const view = await renderCotacoesAbertasPage();
    expect(screen.getByRole('table')).toHaveTextContent('9101');

    vi.mocked(useFilialSelecionada).mockReturnValue({ filialAtiva: 'chevrolet' } as never);
    mockOpenQuotesQuery({ data: openRows, isLoading: true, isFetching: true, isPlaceholderData: true });
    const { default: Page } = await import('./CotacoesAbertasPage');
    view.rerender(<Page />);

    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByLabelText('Filtros de cotacoes')).toBeInTheDocument();
    const viewport = screen.getByTestId('comercial-data-viewport');
    const loading = within(viewport).getByLabelText('Carregando cotacoes abertas');
    expect(viewport).toHaveClass('flex', 'flex-col');
    expect(loading).toHaveClass('flex-1', 'items-center', 'justify-center');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Indicadores comerciais')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /exportar/i })).toBeDisabled();
  });

  it('keeps a selected quote closed after switching branches away and back', async () => {
    const view = await renderCotacoesAbertasPage();
    fireEvent.click(within(screen.getByRole('table')).getAllByRole('button', { name: 'Ver detalhes da cotação' })[0]);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    const { default: Page } = await import('./CotacoesAbertasPage');
    vi.mocked(useFilialSelecionada).mockReturnValue({ filialAtiva: 'chevrolet' } as never);
    view.rerender(<Page />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    vi.mocked(useFilialSelecionada).mockReturnValue({ filialAtiva: 'transmissao' } as never);
    view.rerender(<Page />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('passes the Chevrolet BI code when exporting its quotes', async () => {
    vi.mocked(useFilialSelecionada).mockReturnValue({ filialAtiva: 'chevrolet' } as never);
    await renderCotacoesAbertasPage();

    fireEvent.click(screen.getByRole('button', { name: /exportar/i }));
    expect(vi.mocked(exportCotacoesExcel).mock.calls.at(-1)?.[0]).toMatchObject({
      mode: 'abertas',
      codigoEmpresaBi: '10041',
    });
  });

  it('exports all filtered quotes from the second page', async () => {
    const list = Array.from({ length: 51 }, (_, index) => ({
      ...openRows[0], idCotacao: String(9300 + index), numeroCotacao: String(9300 + index),
    }));
    mockOpenQuotesQuery({ data: list });
    await renderCotacoesAbertasPage();
    fireEvent.click(screen.getByRole('button', { name: 'Próxima página' }));
    expect(screen.getByText('51–51 de 51')).toBeVisible();
    const exportButton = screen.getByRole('button', { name: 'Exportar lista para Excel' });
    expect(exportButton.closest('.workspace-toolbar')).toContainElement(screen.getByRole('button', { name: 'Mais filtros' }));
    fireEvent.click(exportButton);
    expect(vi.mocked(exportCotacoesExcel).mock.calls.at(-1)?.[0]).toMatchObject({
      mode: 'abertas',
      codigoEmpresaBi: '1004',
      rows: expect.arrayContaining(list),
    });
  });

  it('refreshes the current branch without resetting the applied period or filters', async () => {
    const refetch = vi.fn();
    mockOpenQuotesQuery({ refetch });
    await renderCotacoesAbertasPage();
    fireEvent.change(screen.getByLabelText('Buscar cotacoes'), { target: { value: 'oficina' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    fireEvent.change(screen.getByLabelText('Data inicial'), { target: { value: '2026-08-10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));

    fireEvent.click(screen.getByRole('button', { name: 'Atualizar dados da filial' }));

    expect(refetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    expect(screen.getByLabelText('Data inicial')).toHaveValue('2026-08-10');
    expect(screen.getByLabelText('Buscar cotacoes')).toHaveValue('oficina');
    expect(screen.getByRole('table')).toHaveTextContent('9101');
  });

  it('uses the compact operational desk after the operator applies the search', async () => {
    await renderCotacoesAbertasPage();

    expect(screen.getByRole('main')).toHaveClass('comercial-compact-page', 'commercial-quotes');
    expect(screen.getByLabelText('Prioridades de cotacoes abertas')).toBeInTheDocument();
    expect(screen.getByTestId('comercial-data-viewport')).toContainElement(screen.getByRole('table'));
    expect(screen.getByTestId('comercial-data-viewport')).toHaveClass('commercial-table-frame');
    expect(screen.getByRole('main').querySelectorAll('.commercial-table-frame')).toHaveLength(1);
    expect(screen.queryByText('Acompanhe as cotacoes pendentes no periodo selecionado.')).not.toBeInTheDocument();
  });

  it('consulta automaticamente o mês atual e exibe o período somente no filtro', async () => {
    mockOpenQuotesQuery({ data: [], isPending: true });
    await renderCotacoesAbertasPage();

    expect(screen.queryByLabelText('Data inicial')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Data final')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    const filtros = within(screen.getByRole('dialog', { name: 'Filtros avancados de cotacoes' }));
    expect(filtros.getByLabelText('Data inicial')).toHaveValue('2026-08-01');
    expect(filtros.getByLabelText('Data final')).toHaveValue('2026-08-25');
    expect(screen.getByLabelText('Carregando cotacoes abertas')).toBeInTheDocument();
    expect(screen.queryByLabelText('Prioridades de cotacoes abertas')).not.toBeInTheDocument();
    expect(screen.queryByText('Maior tempo em aberto')).not.toBeInTheDocument();
    expect(screen.queryByText('Nenhuma cotacao aberta encontrada.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /exportar/i })).toBeDisabled();

    expect(vi.mocked(useCotacoesAbertas)).toHaveBeenLastCalledWith({
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
      codVendedor: null,
      codCliente: null,
    });
  });

  it('loads the current month, displays quote KPIs, and keeps local search and aging out of the ERP query', async () => {
    await renderCotacoesAbertasPage();

    expect(screen.getByRole('heading', { name: /cotacoes abertas/i })).toBeInTheDocument();
    expect(screen.getByText('Valor em aberto')).toBeInTheDocument();
    expect(screen.getByText('Cotacoes vencidas')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /exportar/i })).toBeEnabled();
    expect(vi.mocked(useCotacoesAbertas)).toHaveBeenLastCalledWith({
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
      codVendedor: null,
      codCliente: null,
    });

    fireEvent.change(screen.getByLabelText('Buscar cotacoes'), { target: { value: 'oficina' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    fireEvent.change(screen.getByLabelText('Dias minimos em aberto'), { target: { value: '18' } });

    expect(vi.mocked(useCotacoesAbertas)).toHaveBeenLastCalledWith({
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
      codVendedor: null,
      codCliente: null,
    });

    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));
    fireEvent.click(screen.getByRole('button', { name: /exportar/i }));

    expect(exportCotacoesExcel).toHaveBeenCalledWith({
      mode: 'abertas',
      codigoEmpresaBi: '1004',
      rows: [openRows[0]],
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
    });
  });

  it('waits for Apply before sending period, seller, and customer controls to the ERP hook', async () => {
    await renderCotacoesAbertasPage();

    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    fireEvent.change(screen.getByLabelText('Data inicial'), { target: { value: '2026-08-10' } });
    fireEvent.change(screen.getByLabelText('Data final'), { target: { value: '2026-08-20' } });
    fireEvent.click(screen.getByLabelText('ERLAN C.CH'));
    fireEvent.click(screen.getByLabelText('OFICINA CENTRAL'));

    expect(vi.mocked(useCotacoesAbertas)).toHaveBeenLastCalledWith({
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
      codVendedor: null,
      codCliente: null,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));
    expect(screen.queryByLabelText('Data inicial')).not.toBeInTheDocument();

    expect(vi.mocked(useCotacoesAbertas)).toHaveBeenLastCalledWith({
      dataIni: '2026-08-10',
      dataFim: '2026-08-20',
      codVendedor: '59',
      codCliente: '88',
    });
  });

  it('keeps multi-selected sellers local while omitting the single-value ERP dimension', async () => {
    await renderCotacoesAbertasPage();

    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    fireEvent.click(screen.getByLabelText('ERLAN C.CH'));
    fireEvent.click(screen.getByLabelText('ANA SILVA'));
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));

    expect(vi.mocked(useCotacoesAbertas)).toHaveBeenLastCalledWith({
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
      codVendedor: null,
      codCliente: null,
    });
    expect(screen.getByRole('table')).toHaveTextContent('9101');
    expect(screen.getByRole('table')).toHaveTextContent('9102');
    expect(screen.getByRole('table')).not.toHaveTextContent('9103');
  });

  it('clears pending and applied filters and returns to pre-search', async () => {
    await renderCotacoesAbertasPage();

    fireEvent.change(screen.getByLabelText('Buscar cotacoes'), { target: { value: 'oficina' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    fireEvent.change(screen.getByLabelText('Data inicial'), { target: { value: '2026-08-10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));
    expect(screen.getByRole('table')).not.toHaveTextContent('9103');

    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }));

    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    expect(screen.getByLabelText('Data inicial')).toHaveValue('2026-08-01');
    expect(screen.getByLabelText('Buscar cotacoes')).toHaveValue('');
    expect(vi.mocked(useCotacoesAbertas)).toHaveBeenLastCalledWith({
      dataIni: '2026-08-01', dataFim: '2026-08-25', codVendedor: null, codCliente: null,
    });
    expect(screen.getByRole('table')).toHaveTextContent('9103');
  });

  it('sorts filtered quotes by open days descending and then oldest quote date without mutating hook rows', async () => {
    await renderCotacoesAbertasPage();

    const quoteNumbers = within(screen.getByRole('table'))
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[0].textContent);

    expect(quoteNumbers).toEqual(['9101', '9103', '9102']);
    expect(openRows.map((row) => row.numeroCotacao)).toEqual(['9101', '9102', '9103']);
  });

  it('disables export and explains when the applied filters have no matches', async () => {
    mockOpenQuotesQuery({ data: [] });

    await renderCotacoesAbertasPage();

    expect(screen.getAllByText('Nenhuma cotacao aberta encontrada.')).toHaveLength(2);
    expect(screen.getByRole('button', { name: /exportar/i })).toBeDisabled();
  });

  it('shows the standard content loader while the initial query is pending', async () => {
    mockOpenQuotesQuery({ data: undefined, isLoading: true, isFetching: true });

    await renderCotacoesAbertasPage();

    const status = screen.getByRole('status', { name: 'Carregando cotações abertas' });
    expect(status).toBeInTheDocument();
    expect(screen.queryByText('Carregando cotações abertas')).not.toBeInTheDocument();
    expect(within(status).getByTestId('loading-indicator')).toBeInTheDocument();
    expect(screen.queryByLabelText('Indicadores comerciais')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Prioridades de cotacoes abertas')).not.toBeInTheDocument();
  });

  it('preserves the resolved quote view during refetch and disables only Apply', async () => {
    mockOpenQuotesQuery({ isFetching: true });

    await renderCotacoesAbertasPage();

    expect(screen.getByRole('table')).toHaveTextContent('9101');
    expect(screen.getByLabelText('Indicadores comerciais')).toHaveTextContent('Valor em aberto');
    const applyButton = screen.getByRole('button', { name: 'Aplicar' });
    expect(applyButton).toBeDisabled();
    expect(applyButton).toHaveClass('h-9', 'min-w-24');
    expect(within(applyButton).getByTestId('loading-indicator')).toHaveClass('h-4', 'w-4');
    expect(screen.getByRole('button', { name: /exportar/i })).toBeEnabled();
    expect(screen.queryByLabelText('Carregando cotacoes abertas')).not.toBeInTheDocument();
  });

  it('advances rows, KPIs, and export filters only after changed criteria resolve successfully', async () => {
    const refetch = vi.fn();
    const nextRows: CotacaoComercial[] = [{
      ...openRows[0],
      idCotacao: '9199',
      numeroCotacao: '9199',
      valor: 25_000,
    }];
    let changedQueryState = {
      data: openRows as CotacaoComercial[] | undefined,
      isLoading: false,
      isFetching: true,
      isPlaceholderData: true,
      isError: false,
      error: null as Error | null,
      refetch,
    };
    vi.mocked(useCotacoesAbertas).mockImplementation((consulta) => (
      consulta?.dataIni === '2026-08-10'
        && consulta.codVendedor === '59'
        && consulta.codCliente === '88'
        ? changedQueryState as never
        : {
        data: openRows,
        isLoading: false,
        isFetching: false,
        isPlaceholderData: false,
        isError: false,
        error: null,
        refetch,
      } as never));

    const view = await renderCotacoesAbertasPage();

    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    fireEvent.change(screen.getByLabelText('Data inicial'), { target: { value: '2026-08-10' } });
    fireEvent.change(screen.getByLabelText('Data final'), { target: { value: '2026-08-20' } });
    fireEvent.click(screen.getByLabelText('ERLAN C.CH'));
    fireEvent.click(screen.getByLabelText('OFICINA CENTRAL'));
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));

    expect(vi.mocked(useCotacoesAbertas)).toHaveBeenLastCalledWith({
      dataIni: '2026-08-10',
      dataFim: '2026-08-20',
      codVendedor: '59',
      codCliente: '88',
    });
    expect(screen.getByRole('table')).toHaveTextContent('9101');
    expect(screen.getByRole('table')).toHaveTextContent('9102');
    expect(screen.getByRole('table')).toHaveTextContent('9103');
    fireEvent.click(screen.getByRole('button', { name: /exportar/i }));
    expect(vi.mocked(exportCotacoesExcel).mock.calls.at(-1)?.[0]).toMatchObject({
      rows: [openRows[0], openRows[2], openRows[1]],
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
    });
    expect(screen.getByRole('button', { name: 'Aplicar' })).toBeDisabled();

    changedQueryState = {
      ...changedQueryState,
      data: undefined,
      isFetching: false,
      isPlaceholderData: false,
      isError: true,
      error: new Error('ERP indisponivel'),
    };
    const { default: Page } = await import('./CotacoesAbertasPage');
    view.rerender(<Page />);

    expect(screen.getByRole('table')).toHaveTextContent('9102');
    expect(screen.getByRole('alert')).toHaveTextContent('ERP indisponivel');
    fireEvent.click(screen.getByRole('button', { name: /exportar/i }));
    expect(vi.mocked(exportCotacoesExcel).mock.calls.at(-1)?.[0]).toMatchObject({
      rows: [openRows[0], openRows[2], openRows[1]],
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
    });

    changedQueryState = {
      ...changedQueryState,
      data: nextRows,
      isError: false,
      error: null,
    };
    view.rerender(<Page />);

    expect(screen.getByRole('table')).toHaveTextContent('9199');
    expect(screen.getByRole('table')).not.toHaveTextContent('9102');
    expect(screen.getByLabelText('Indicadores comerciais')).toHaveTextContent('R$ 25.000,00');
    fireEvent.click(screen.getByRole('button', { name: /exportar/i }));
    expect(vi.mocked(exportCotacoesExcel).mock.calls.at(-1)?.[0]).toMatchObject({
      rows: nextRows,
      dataIni: '2026-08-10',
      dataFim: '2026-08-20',
    });
  }, 30_000);

  it('surfaces endpoint failures with a retry instead of rendering the empty success state', async () => {
    const refetch = vi.fn();
    mockOpenQuotesQuery({ data: [], isError: true, error: new Error('ERP indisponivel'), refetch });

    await renderCotacoesAbertasPage();

    expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeInTheDocument();
    expect(screen.queryByText('Nenhuma cotacao aberta encontrada.')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Indicadores comerciais')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Prioridades de cotacoes abertas')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('identifies a missing 10041 integration configuration and keeps retry available', async () => {
    const refetch = vi.fn();
    mockOpenQuotesQuery({
      data: undefined,
      isError: true,
      error: Object.assign(new Error('Configure o endpoint ou a rota VPS para cotacoes.'), { kind: 'configuration' }),
      refetch,
    });

    await renderCotacoesAbertasPage();

    expect(screen.getByRole('heading', { name: 'Configuracao da integracao necessaria' })).toBeInTheDocument();
    expect(screen.getByText(/configure o endpoint ou a rota vps/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

const lostRows: CotacaoComercial[] = [
  {
    idCotacao: '9201',
    numeroCotacao: '9201',
    dataCotacao: '2026-08-02',
    dataValidade: '2026-08-16',
    codCliente: '88',
    nomeCliente: 'OFICINA CENTRAL',
    codVendedor: '59',
    nomeVendedor: 'ERLAN C.CH',
    valor: 12_000,
    status: 'recusada',
    motivoErp: null,
    diasEmAberto: 23,
    raw: {},
  },
  {
    idCotacao: '9202',
    numeroCotacao: '9202',
    dataCotacao: '2026-08-08',
    dataValidade: '2026-08-18',
    codCliente: '89',
    nomeCliente: 'MECANICA NORTE',
    codVendedor: '60',
    nomeVendedor: 'ANA SILVA',
    valor: 3_000,
    status: 'cancelada',
    motivoErp: 'Prazo de entrega',
    diasEmAberto: 17,
    raw: {},
  },
  {
    idCotacao: '9203',
    numeroCotacao: '9203',
    dataCotacao: '2026-08-15',
    dataValidade: '2026-08-20',
    codCliente: '90',
    nomeCliente: 'AUTO PECAS SUL',
    codVendedor: '61',
    nomeVendedor: 'CARLA LIMA',
    valor: 5_000,
    status: 'vencida',
    motivoErp: 'Prazo de entrega',
    diasEmAberto: 10,
    raw: {},
  },
];

const lostReasons: MotivoPerdaRegistro[] = [
  {
    ...savedReason,
    id: 'reason-9201',
    id_cotacao: ' 9201 ',
    motivo: 'preco',
    observacao: 'Concorrente ofereceu desconto.',
  },
  {
    ...savedReason,
    id: 'reason-9202',
    id_cotacao: '9202',
    motivo: 'concorrencia',
    observacao: 'Contrato mantido com fornecedor atual.',
  },
  {
    ...savedReason,
    id: 'reason-unrelated',
    id_cotacao: '9999',
    motivo: 'outro',
    observacao: 'Nao pertence ao resultado atual.',
  },
];

type VendasPerdidasPageModule = { default: ComponentType };

async function renderVendasPerdidasPage() {
  const pageModule = await import(/* @vite-ignore */ './VendasPerdidasPage') as VendasPerdidasPageModule;
  return render(<pageModule.default />);
}

function mockLostQuotesQuery(overrides: Record<string, unknown> = {}) {
  vi.mocked(useVendasPerdidas).mockReturnValue({
    data: lostRows,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    ...overrides,
  } as never);
}

function mockLostReasonsQuery(overrides: Record<string, unknown> = {}) {
  vi.mocked(useMotivosPerda10041).mockReturnValue({
    data: lostReasons,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    ...overrides,
  } as never);
}

describe('lost sales page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-25T15:00:00Z'));
    vi.clearAllMocks();
    mockLostQuotesQuery();
    mockLostReasonsQuery();
    mockSaveReason();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('composes the dedicated compact lost-sales analysis after the query', async () => {
    await renderVendasPerdidasPage();

    expect(screen.getByRole('main')).toHaveClass('comercial-compact-page', 'commercial-lost-sales');
    expect(screen.getByTestId('comercial-data-viewport')).toHaveClass('commercial-table-frame');
    expect(screen.getByRole('main').querySelectorAll('.commercial-table-frame')).toHaveLength(1);
    expect(screen.getByLabelText('Concentracao de vendas perdidas')).toBeInTheDocument();
    expect(screen.queryByText('Análise das perdas e registro dos motivos no período selecionado.')).not.toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('Motivo da perda')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Aplicar' })).toHaveClass('h-9', 'min-w-24');
  }, 30_000);

  it('shows the standard content loader while the initial query is pending', async () => {
    mockLostQuotesQuery({ data: undefined, isLoading: true, isFetching: true });
    mockLostReasonsQuery({ data: undefined, isLoading: true, isFetching: true });

    await renderVendasPerdidasPage();

    const status = screen.getByRole('status', { name: 'Carregando vendas perdidas' });
    expect(status).toBeInTheDocument();
    expect(screen.queryByText('Carregando vendas perdidas')).not.toBeInTheDocument();
    expect(within(status).getByTestId('loading-indicator')).toBeInTheDocument();
  });

  it('preserves rows, totals, and reasons during a real refetch', async () => {
    mockLostQuotesQuery({ isFetching: true });
    mockLostReasonsQuery({ isFetching: true });

    await renderVendasPerdidasPage();

    expect(screen.getByRole('table')).toHaveTextContent('9201');
    expect(screen.getByLabelText('Indicadores comerciais')).toHaveTextContent('Preço');
    const applyButton = screen.getByRole('button', { name: 'Aplicar' });
    expect(applyButton).toBeDisabled();
    expect(applyButton).toHaveClass('h-9', 'min-w-24');
    expect(within(applyButton).getByTestId('loading-indicator')).toHaveClass('h-4', 'w-4');
    expect(screen.getByRole('button', { name: /exportar/i })).toBeEnabled();
    expect(screen.queryByLabelText('Carregando vendas perdidas')).not.toBeInTheDocument();
  });

  it('advances lost rows, KPIs, reasons, and export filters only after both changed queries resolve', async () => {
    const refetchErp = vi.fn();
    const refetchReasons = vi.fn();
    const nextRows: CotacaoComercial[] = [{
      ...lostRows[0],
      idCotacao: '9299',
      numeroCotacao: '9299',
      valor: 30_000,
    }];
    const nextReasons: MotivoPerdaRegistro[] = [{
      ...lostReasons[0],
      id: 'reason-9299',
      id_cotacao: '9299',
      motivo: 'concorrencia',
    }];
    let changedErpState = {
      data: lostRows as CotacaoComercial[] | undefined,
      isLoading: false,
      isFetching: true,
      isPlaceholderData: true,
      isError: false,
      error: null as Error | null,
      refetch: refetchErp,
    };
    let reasonsState = {
      data: lostReasons as MotivoPerdaRegistro[] | undefined,
      isLoading: false,
      isFetching: false,
      isPlaceholderData: false,
      isError: false,
      error: null as Error | null,
      refetch: refetchReasons,
    };
    vi.mocked(useVendasPerdidas).mockImplementation((consulta) => (
      consulta?.dataIni === '2026-08-10'
        && consulta.codVendedor === '59'
        && consulta.codCliente === '88'
        ? changedErpState as never
        : {
        data: lostRows,
        isLoading: false,
        isFetching: false,
        isPlaceholderData: false,
        isError: false,
        error: null,
        refetch: refetchErp,
      } as never));
    vi.mocked(useMotivosPerda10041).mockImplementation(() => reasonsState as never);

    const view = await renderVendasPerdidasPage();

    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    const filtros = within(screen.getByRole('dialog', { name: 'Filtros avancados de cotacoes' }));
    fireEvent.change(filtros.getByLabelText('Data inicial'), { target: { value: '2026-08-10' } });
    fireEvent.change(filtros.getByLabelText('Data final'), { target: { value: '2026-08-20' } });
    fireEvent.click(screen.getByLabelText('ERLAN C.CH'));
    fireEvent.click(screen.getByLabelText('OFICINA CENTRAL'));
    expect(vi.mocked(useVendasPerdidas)).toHaveBeenLastCalledWith(expect.objectContaining({ dataIni: '2026-08-01' }));
    fireEvent.click(filtros.getByRole('button', { name: 'Aplicar filtros' }));
    expect(screen.queryByLabelText('Data inicial')).not.toBeInTheDocument();

    expect(screen.getByRole('table')).toHaveTextContent('9201');
    expect(screen.getByRole('table')).toHaveTextContent('9202');
    expect(screen.getByRole('table')).toHaveTextContent('9203');
    fireEvent.click(screen.getByRole('button', { name: /exportar/i }));
    expect(vi.mocked(exportCotacoesExcel).mock.calls.at(-1)?.[0]).toMatchObject({
      rows: lostRows,
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
    });
    expect(screen.getByRole('button', { name: 'Aplicar' })).toBeDisabled();

    changedErpState = {
      ...changedErpState,
      data: undefined,
      isFetching: false,
      isPlaceholderData: false,
      isError: true,
      error: new Error('ERP indisponivel'),
    };
    const { default: Page } = await import('./VendasPerdidasPage');
    view.rerender(<Page />);

    expect(screen.getByRole('table')).toHaveTextContent('9202');
    expect(within(screen.getByRole('table')).getByText('Preço')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('ERP indisponivel');
    fireEvent.click(screen.getByRole('button', { name: /exportar/i }));
    expect(vi.mocked(exportCotacoesExcel).mock.calls.at(-1)?.[0]).toMatchObject({
      rows: lostRows,
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
    });

    changedErpState = {
      ...changedErpState,
      data: nextRows,
      isError: false,
      error: null,
    };
    reasonsState = {
      ...reasonsState,
      isFetching: true,
      isPlaceholderData: true,
    };
    view.rerender(<Page />);

    expect(vi.mocked(useMotivosPerda10041)).toHaveBeenLastCalledWith(['9299']);
    expect(screen.getByRole('table')).toHaveTextContent('9202');
    expect(screen.getByRole('table')).not.toHaveTextContent('9299');

    reasonsState = {
      ...reasonsState,
      data: nextReasons,
      isFetching: false,
      isPlaceholderData: false,
    };
    view.rerender(<Page />);

    expect(screen.getByRole('table')).toHaveTextContent('9299');
    expect(screen.getByRole('table')).not.toHaveTextContent('9202');
    expect(screen.getByLabelText('Indicadores comerciais')).toHaveTextContent('Concorrência');
    fireEvent.click(screen.getByRole('button', { name: /exportar/i }));
    expect(vi.mocked(exportCotacoesExcel).mock.calls.at(-1)?.[0]).toMatchObject({
      rows: nextRows,
      dataIni: '2026-08-10',
      dataFim: '2026-08-20',
    });
  }, 60_000);

  it('consulta o mês atual automaticamente e não exibe zero enquanto aguarda os dados', async () => {
    mockLostQuotesQuery({ data: [], isPending: true });
    await renderVendasPerdidasPage();

    expect(screen.queryByLabelText('Data inicial')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Data final')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    const filtros = within(screen.getByRole('dialog', { name: 'Filtros avancados de cotacoes' }));
    expect(filtros.getByLabelText('Data inicial')).toHaveValue('2026-08-01');
    expect(filtros.getByLabelText('Data final')).toHaveValue('2026-08-25');
    expect(vi.mocked(useMotivosPerda10041)).toHaveBeenLastCalledWith([]);
    expect(screen.queryByLabelText('Concentracao de vendas perdidas')).not.toBeInTheDocument();
    expect(screen.queryByText('Motivo mais frequente')).not.toBeInTheDocument();
    expect(screen.queryByText('Nenhuma venda perdida encontrada.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /exportar/i })).toBeDisabled();

    expect(vi.mocked(useVendasPerdidas)).toHaveBeenLastCalledWith({
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
      codVendedor: null,
      codCliente: null,
    });
  });

  it('loads the current month and joins registered reasons by canonical id for table, KPI, and Excel', async () => {
    await renderVendasPerdidasPage();

    expect(screen.getByRole('heading', { name: /vendas perdidas/i })).toBeInTheDocument();
    expect(vi.mocked(useVendasPerdidas)).toHaveBeenLastCalledWith({
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
      codVendedor: null,
      codCliente: null,
    });
    expect(vi.mocked(useMotivosPerda10041)).toHaveBeenLastCalledWith(['9201', '9202', '9203']);
    expect(within(screen.getByLabelText('Indicadores comerciais')).getByText('Preço')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('Preço')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /exportar/i }));

    const exportInput = vi.mocked(exportCotacoesExcel).mock.calls.at(-1)?.[0];
    expect(exportInput).toMatchObject({
      mode: 'perdidas',
      rows: lostRows,
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
    });
    expect(Array.from(exportInput?.motivos?.keys() ?? [])).toEqual(['9201', '9202']);
  });

  it('applies status and joined-reason filters only after Apply and exports that same filtered view', async () => {
    await renderVendasPerdidasPage();

    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    fireEvent.click(screen.getByLabelText('Recusada'));
    fireEvent.click(screen.getByLabelText('Preço'));

    expect(within(screen.getByRole('table')).getByText('9202')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));

    expect(within(screen.getByRole('table')).getByText('9201')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).queryByText('9202')).not.toBeInTheDocument();
    expect(within(screen.getByLabelText('Indicadores comerciais')).getByText('Preço')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /exportar/i }));
    const exportInput = vi.mocked(exportCotacoesExcel).mock.calls.at(-1)?.[0];
    expect(exportInput?.rows).toEqual([lostRows[0]]);
    expect(Array.from(exportInput?.motivos?.keys() ?? [])).toEqual(['9201']);
  }, 30_000);

  it('uses the ERP reason when no persisted reason exists across table, filter, KPI, and export', async () => {
    await renderVendasPerdidasPage();

    expect(within(screen.getByRole('table')).getByText('Prazo de entrega')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    fireEvent.click(screen.getByLabelText('Prazo de entrega'));
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));

    expect(within(screen.getByRole('table')).getByText('9203')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).queryByText('9202')).not.toBeInTheDocument();
    expect(within(screen.getByLabelText('Indicadores comerciais')).getByText('Prazo de entrega')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /exportar/i }));
    const exportInput = vi.mocked(exportCotacoesExcel).mock.calls.at(-1)?.[0];
    expect(exportInput?.rows).toEqual([lostRows[2]]);
    expect(Array.from(exportInput?.motivos?.keys() ?? [])).toEqual([]);
  });

  it('sends one seller and customer to ERP, but keeps multiple selections broad and filters locally', async () => {
    const firstRender = await renderVendasPerdidasPage();

    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    fireEvent.click(screen.getByLabelText('ERLAN C.CH'));
    fireEvent.click(screen.getByLabelText('OFICINA CENTRAL'));
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));

    expect(vi.mocked(useVendasPerdidas)).toHaveBeenLastCalledWith({
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
      codVendedor: '59',
      codCliente: '88',
    });

    firstRender.unmount();
    await renderVendasPerdidasPage();

    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    fireEvent.click(screen.getByLabelText('ERLAN C.CH'));
    fireEvent.click(screen.getByLabelText('ANA SILVA'));
    fireEvent.click(screen.getByLabelText('OFICINA CENTRAL'));
    fireEvent.click(screen.getByLabelText('MECANICA NORTE'));
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));

    expect(vi.mocked(useVendasPerdidas)).toHaveBeenLastCalledWith({
      dataIni: '2026-08-01',
      dataFim: '2026-08-25',
      codVendedor: null,
      codCliente: null,
    });
    expect(within(screen.getByRole('table')).getByText('9201')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('9202')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).queryByText('9203')).not.toBeInTheDocument();
  }, 30_000);

  it('clears pending and applied filters and returns to pre-search', async () => {
    await renderVendasPerdidasPage();

    fireEvent.change(screen.getByLabelText('Buscar cotacoes'), { target: { value: 'oficina' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    fireEvent.change(screen.getByLabelText('Data inicial'), { target: { value: '2026-08-10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));
    expect(within(screen.getByRole('table')).queryByText('9203')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }));

    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    expect(screen.getByLabelText('Data inicial')).toHaveValue('2026-08-01');
    expect(screen.getByLabelText('Buscar cotacoes')).toHaveValue('');
    expect(vi.mocked(useVendasPerdidas)).toHaveBeenLastCalledWith({
      dataIni: '2026-08-01', dataFim: '2026-08-25', codVendedor: null, codCliente: null,
    });
    expect(within(screen.getByRole('table')).getByText('9203')).toBeInTheDocument();
  });

  it('surfaces ERP configuration failures and retries ERP plus reasons', async () => {
    const refetchErp = vi.fn();
    const refetchReasons = vi.fn();
    mockLostQuotesQuery({
      data: undefined,
      isError: true,
      error: Object.assign(new Error('Configure o endpoint ou a rota VPS para cotações.'), { kind: 'configuration' }),
      refetch: refetchErp,
    });
    mockLostReasonsQuery({ data: undefined, refetch: refetchReasons });

    await renderVendasPerdidasPage();

    expect(screen.getByRole('heading', { name: 'Configuração da integração necessária' })).toBeInTheDocument();
    expect(screen.getByText('Configure o endpoint ou a rota VPS para cotações.')).toBeInTheDocument();
    expect(screen.queryByText('Nenhuma venda perdida encontrada.')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Indicadores comerciais')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Concentracao de vendas perdidas')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(refetchErp).toHaveBeenCalledTimes(1);
    expect(refetchReasons).toHaveBeenCalledTimes(1);
  });

  it('does not render failed reason data as valid rows and retries ERP plus Supabase', async () => {
    const refetchErp = vi.fn();
    const refetchReasons = vi.fn();
    mockLostQuotesQuery({ refetch: refetchErp });
    mockLostReasonsQuery({
      data: undefined,
      isError: true,
      error: new Error('Supabase indisponível.'),
      refetch: refetchReasons,
    });

    await renderVendasPerdidasPage();

    expect(screen.getByRole('heading', { name: 'Erro ao carregar motivos das perdas' })).toBeInTheDocument();
    expect(screen.getByText('Supabase indisponível.')).toBeInTheDocument();
    expect(screen.queryByText('Não registrado')).not.toBeInTheDocument();
    expect(screen.queryByText('Nenhuma venda perdida encontrada.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(refetchErp).toHaveBeenCalledTimes(1);
    expect(refetchReasons).toHaveBeenCalledTimes(1);
  });

  it('preloads an existing reason from the joined row when editing', async () => {
    await renderVendasPerdidasPage();

    fireEvent.click(within(screen.getByRole('table')).getAllByRole('button', { name: 'Editar motivo da perda' })[0]);

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Motivo da perda' })).toHaveTextContent('Preço');
    expect(screen.getByLabelText('Observação')).toHaveValue('Concorrente ofereceu desconto.');
  });
});
