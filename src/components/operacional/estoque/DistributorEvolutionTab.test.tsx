import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const queryState = vi.hoisted(() => ({
  data: [
    { mes: '2026-07', marca: 'ZF', cod_marca: '11', cod_grupo: '1', grupo: 'ZF Pesado', classe: '1', valor_estoque: 100, percentual_estoque: 50, duracao_estoque: 30, valor_vendas: 40, percentual_vendas: 50, percentual_acumulado_vendas: 50, margem_venda: 20, prazo_medio_venda: 10, valor_devolucoes: 2, valor_compras: 25, percentual_compras: 100, prazo_medio_compra: 8, percentual_diferenca_compra_cmv: 5 },
    { mes: '2026-08', marca: 'ZF', cod_marca: '11', cod_grupo: '1', grupo: 'ZF Pesado', classe: '1', valor_estoque: 120, percentual_estoque: 60, duracao_estoque: 28, valor_vendas: 50, percentual_vendas: 60, percentual_acumulado_vendas: 60, margem_venda: 22, prazo_medio_venda: 9, valor_devolucoes: 1, valor_compras: 30, percentual_compras: 100, prazo_medio_compra: 7, percentual_diferenca_compra_cmv: 4 },
  ],
  isLoading: false,
  isFetching: false,
  referenciaEstoque: undefined as { data: string; valor: number } | undefined,
  error: null as Error | null,
  refetch: vi.fn(),
}));

const productsState = vi.hoisted(() => ({
  produtos: [] as Record<string, unknown>[],
  isLoading: false,
  isFetching: false,
  refetch: vi.fn(),
}));

const xlsxState = vi.hoisted(() => ({
  aoaToSheet: vi.fn((rows: unknown[][]) => ({ rows })),
  appendSheet: vi.fn(),
  writeFile: vi.fn(),
}));

vi.mock('@/hooks/useDistributorEvolution', () => ({
  distribuidoresPreparados: false,
  useDistributorEvolution: () => queryState,
}));

vi.mock('@/hooks/useComercialProdutos', () => ({
  useComercialProdutos: () => productsState,
}));

vi.mock('xlsx', () => ({
  utils: {
    aoa_to_sheet: xlsxState.aoaToSheet,
    book_new: () => ({}),
    book_append_sheet: xlsxState.appendSheet,
  },
  writeFile: xlsxState.writeFile,
}));

vi.mock('recharts', () => ({
  Area: () => null,
  AreaChart: ({ children, data }: { children: ReactNode; data: unknown }) => (
    <svg data-series={JSON.stringify(data)} data-testid="sales-purchases-chart">{children}</svg>
  ),
  CartesianGrid: () => null,
  LabelList: () => null,
  Legend: () => null,
  Line: () => null,
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: () => null,
}));

import { DistributorEvolutionTab } from './DistributorEvolutionTab';

describe('DistributorEvolutionTab', () => {
  beforeEach(() => {
    vi.setSystemTime(new Date('2026-08-14T15:00:00Z'));
    queryState.data = [
      { mes: '2026-07', marca: 'ZF', cod_marca: '11', cod_grupo: '1', grupo: 'ZF Pesado', classe: '1', valor_estoque: 100, percentual_estoque: 50, duracao_estoque: 30, valor_vendas: 40, percentual_vendas: 50, percentual_acumulado_vendas: 50, margem_venda: 20, prazo_medio_venda: 10, valor_devolucoes: 2, valor_compras: 25, percentual_compras: 100, prazo_medio_compra: 8, percentual_diferenca_compra_cmv: 5 },
      { mes: '2026-08', marca: 'ZF', cod_marca: '11', cod_grupo: '1', grupo: 'ZF Pesado', classe: '1', valor_estoque: 120, percentual_estoque: 60, duracao_estoque: 28, valor_vendas: 50, percentual_vendas: 60, percentual_acumulado_vendas: 60, margem_venda: 22, prazo_medio_venda: 9, valor_devolucoes: 1, valor_compras: 30, percentual_compras: 100, prazo_medio_compra: 7, percentual_diferenca_compra_cmv: 4 },
    ];
    queryState.error = null;
    queryState.isLoading = false;
    queryState.isFetching = false;
    queryState.referenciaEstoque = undefined;
    queryState.refetch.mockReset();
    productsState.produtos = [];
    productsState.isLoading = false;
    productsState.isFetching = false;
    productsState.refetch.mockReset();
    xlsxState.aoaToSheet.mockClear();
    xlsxState.appendSheet.mockClear();
    xlsxState.writeFile.mockClear();
  });

  afterEach(() => vi.useRealTimers());

  it('mostra resumo, comparativo mensal e detalhamento do grupo', () => {
    render(<DistributorEvolutionTab active />);

    expect(screen.getByRole('region', { name: 'Evolução dos distribuidores' })).toBeInTheDocument();
    const toolbar = screen.getByRole('toolbar', { name: 'Controles dos distribuidores' });
    const filterButton = within(toolbar).getByRole('button', { name: 'Abrir filtros dos distribuidores' });
    expect(within(toolbar).getByRole('button', { name: 'Atualizar relatório' })).toBeInTheDocument();
    expect(within(toolbar).getByRole('button', { name: 'Exportar distribuidores para Excel' })).toBeInTheDocument();
    expect(filterButton).toHaveClass('h-9', 'w-9');
    expect(filterButton).toHaveAttribute('title', 'Filtros');
    expect(screen.queryByLabelText('Data inicial')).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Marcas analisadas' })).not.toBeInTheDocument();
    fireEvent.click(filterButton);
    expect(screen.getByLabelText('Data inicial')).toHaveValue('2026-08-01');
    expect(screen.getByLabelText('Data final')).toHaveValue('2026-08-14');
    expect(screen.getByRole('group', { name: 'Marcas analisadas' })).toBeInTheDocument();
    const filterPanel = screen.getByRole('dialog', { name: 'Filtros dos distribuidores' });
    expect(filterPanel).toHaveClass('z-40');
    expect(filterPanel).toHaveClass('operational-overlay');
    expect(filterPanel).not.toHaveClass('z-50');
    expect(screen.getAllByText(/R\$\s*120,00/).length).toBeGreaterThan(0);
    expect(screen.queryByRole('heading', { name: 'Evolução mensal' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Comparativo de vendas e compras' })).toBeInTheDocument();
    expect(screen.getByTestId('sales-purchases-chart')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Expandir ZF/i }));
    expect(screen.getByText('ZF Pesado')).toBeInTheDocument();
    const groupRow = screen.getByText('ZF Pesado').closest('tr');
    expect(groupRow?.querySelector('.text-success, .text-destructive')).toBeTruthy();

    const table = screen.getByRole('table', { name: 'Comparativo mensal dos distribuidores' });
    expect(table).toHaveClass('w-full', 'table-fixed');
    expect(table.parentElement?.parentElement).toHaveClass(
      'operational-comparison-matrix',
      'overflow-hidden',
    );
    expect(table).not.toHaveClass('min-w-[760px]');
    expect(screen.getByRole('region', { name: 'Comparativo de vendas e compras' }))
      .toHaveClass('operational-chart-panel', 'operational-panel');
    fireEvent.click(within(table).getByRole('button', { name: /ZF em agosto de 2026/i }));
    expect(screen.getByRole('dialog', { name: /ZF.*agosto de 2026/i }))
      .toHaveClass('operational-overlay');
    expect(screen.getByText('Margem de venda')).toBeInTheDocument();
  });

  it('usa o fechamento anterior para a variação e mostra apenas o mês atual na tabela', () => {
    queryState.data = [queryState.data[1]];
    queryState.referenciaEstoque = { data: '2026-07-31', valor: 100 };
    render(<DistributorEvolutionTab active />);

    const resumo = within(screen.getByLabelText('Resumo dos distribuidores'));
    expect(resumo.getByText('+20%')).toHaveClass('text-success');
    expect(resumo.getByText('vs. jul de 26')).toHaveAttribute('title', expect.stringContaining('31/07/2026'));
    const tabela = within(screen.getByRole('table', { name: 'Comparativo mensal dos distribuidores' }));
    expect(tabela.getByRole('columnheader', { name: 'ago de 26' })).toBeInTheDocument();
    expect(tabela.queryByRole('columnheader', { name: 'jul de 26' })).not.toBeInTheDocument();
  });

  it('colore variacoes negativas em vermelho e positivas em verde', () => {
    queryState.data = [
      { ...queryState.data[0], valor_vendas: 40 },
      { ...queryState.data[1], valor_vendas: 30 },
    ];
    render(<DistributorEvolutionTab active />);

    const table = screen.getByRole('table', { name: 'Comparativo mensal dos distribuidores' });
    const july = within(table).getByRole('button', { name: /ZF em julho de 2026/i });
    const august = within(table).getByRole('button', { name: /ZF em agosto de 2026/i });

    expect(within(july).getByText('sem base')).toHaveClass('text-muted-foreground');
    expect(within(august).getByText('+20%')).toHaveClass('text-success');

    fireEvent.click(screen.getAllByRole('button', { name: 'Vendas' })[0]);
    expect(within(august).getByText('-25%')).toHaveClass('text-destructive');
  });

  it('explica quando o endpoint ainda nao esta publicado', () => {
    queryState.data = [];
    queryState.error = new Error('O endpoint de evolução de distribuidores ainda não está disponível na API.');
    render(<DistributorEvolutionTab active />);

    expect(screen.getByText(/endpoint de evolução de distribuidores ainda não está disponível/i)).toBeInTheDocument();
  });

  it('usa Produtos como visualizacao provisoria quando o relatorio oficial falha', () => {
    queryState.data = [];
    queryState.error = new Error('Endpoint indisponível');
    productsState.produtos = [
      { tipo: 'PEDIDO', data_faturamento: '2026-08-05', marca: 'ZF', grupo: 'ZF Pesado', valor_total: 120 },
      { tipo: 'DEVOLUCAO', data_faturamento: '2026-08-06', marca: 'ZF', grupo: 'ZF Pesado', valor_total: -20 },
    ];

    render(<DistributorEvolutionTab active />);

    expect(screen.getByText(/Visualização provisória/i)).toBeInTheDocument();
    expect(screen.getAllByText(/R\$\s*120/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Indisponível').length).toBeGreaterThan(0);
    expect(screen.getByText(/Compras aguardando fonte oficial/i)).toBeInTheDocument();
    expect(screen.queryByText('Endpoint indisponível')).not.toBeInTheDocument();
  });

  it('seleciona automaticamente a primeira marca disponivel no mobile', () => {
    render(<DistributorEvolutionTab active />);

    expect(screen.getByRole('button', { name: 'ZF' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'ZF em julho de 2026' })).toBeInTheDocument();
  });

  it('apresenta indicadores nulos da fonte oficial como indisponiveis', () => {
    queryState.data = [{
      mes: '2026-08', marca: 'ZF', cod_marca: '11', cod_grupo: '1', grupo: 'ZF Pesado', classe: null,
      valor_estoque: null, percentual_estoque: null, duracao_estoque: null,
      valor_vendas: null, percentual_vendas: null, percentual_acumulado_vendas: null,
      margem_venda: null, prazo_medio_venda: null, valor_devolucoes: null,
      valor_compras: null, percentual_compras: null, prazo_medio_compra: null,
      percentual_diferenca_compra_cmv: null,
    }];

    render(<DistributorEvolutionTab active />);

    const summary = screen.getByLabelText('Resumo dos distribuidores');
    expect(within(summary).getAllByText('Indisponível')).toHaveLength(4);
    expect(summary).not.toHaveTextContent(/R\$\s*0/);
  });

  it('mantem total incompleto indisponivel na UI, grafico e exportacao', async () => {
    queryState.data = [
      {
        mes: '2026-08', marca: 'ZF', cod_marca: '11', cod_grupo: '1', grupo: 'ZF Pesado', classe: '1',
        valor_estoque: 100, percentual_estoque: 50, duracao_estoque: 30,
        valor_vendas: 100, percentual_vendas: 50, percentual_acumulado_vendas: 50,
        margem_venda: 20, prazo_medio_venda: 10, valor_devolucoes: 2,
        valor_compras: 25, percentual_compras: 50, prazo_medio_compra: 8,
        percentual_diferenca_compra_cmv: 5,
      },
      {
        mes: '2026-08', marca: 'ZF', cod_marca: '11', cod_grupo: '2', grupo: 'ZF Medio', classe: '2',
        valor_estoque: 50, percentual_estoque: 50, duracao_estoque: 20,
        valor_vendas: null, percentual_vendas: 50, percentual_acumulado_vendas: 100,
        margem_venda: null, prazo_medio_venda: null, valor_devolucoes: 1,
        valor_compras: 25, percentual_compras: 50, prazo_medio_compra: 6,
        percentual_diferenca_compra_cmv: 3,
      },
    ];

    render(<DistributorEvolutionTab active />);

    const salesMetric = within(screen.getByLabelText('Resumo dos distribuidores')).getByText('Vendas').parentElement;
    expect(salesMetric).toHaveTextContent('Indisponível');
    expect(JSON.parse(screen.getByTestId('sales-purchases-chart').getAttribute('data-series') ?? '[]'))
      .toEqual([expect.objectContaining({ vendas: null })]);

    fireEvent.click(screen.getByRole('button', { name: 'Exportar distribuidores para Excel' }));
    await waitFor(() => expect(xlsxState.writeFile).toHaveBeenCalledOnce());
    const summaryRows = xlsxState.aoaToSheet.mock.calls[0][0];
    const exportedMonth = summaryRows.find((row) => row[0] === '2026-08' && row[1] === 'ZF');
    expect(exportedMonth?.[4]).toBeNull();
  });

  it('atualiza a fonte oficial e Produtos quando exibe a visualizacao provisoria', () => {
    queryState.data = [];
    queryState.error = new Error('Endpoint indisponível');
    productsState.produtos = [
      { tipo: 'PEDIDO', data_faturamento: '2026-08-05', marca: 'ZF', grupo: 'ZF Pesado', valor_total: 120 },
    ];

    render(<DistributorEvolutionTab active />);
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar relatório' }));

    expect(queryState.refetch).toHaveBeenCalledOnce();
    expect(productsState.refetch).toHaveBeenCalledOnce();
  });

  it('mostra carregamento inicial nomeado sem copia visivel', () => {
    queryState.data = [];
    queryState.isLoading = true;

    render(<DistributorEvolutionTab active />);

    expect(screen.getByRole('status', { name: 'Carregando evolução dos distribuidores' }))
      .toBeInTheDocument();
    expect(screen.queryByText('Carregando evolução dos distribuidores')).not.toBeInTheDocument();
  });

  it('preserva grafico e tabela durante atualizacao em segundo plano', () => {
    queryState.isFetching = true;

    render(<DistributorEvolutionTab active />);

    expect(screen.getByTestId('sales-purchases-chart')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Comparativo mensal dos distribuidores' })).toBeInTheDocument();
    const refresh = screen.getByRole('button', { name: 'Atualizar relatório' });
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    expect(within(refresh).getByTestId('loading-indicator')).toBeInTheDocument();
  });
});
