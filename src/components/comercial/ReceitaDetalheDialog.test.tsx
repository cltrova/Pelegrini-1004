import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ReceitaDetalheDialog } from './ReceitaDetalheDialog';

const xlsxMock = vi.hoisted(() => ({
  aoaToSheet: vi.fn<(_linhas: unknown[][]) => object>(() => ({})),
  encodeCell: vi.fn(({ r, c }: { r: number; c: number }) => `${String.fromCharCode(65 + c)}${r + 1}`),
  bookNew: vi.fn(() => ({})),
  bookAppendSheet: vi.fn(),
  writeFile: vi.fn(),
}));
const carregarReceita = vi.hoisted(() => vi.fn());
const exportarReceita = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/useProdutosPreparados', () => ({
  carregarReceitaPreparada: carregarReceita, exportarReceitaPreparada: exportarReceita,
}));

vi.mock('xlsx', () => ({
  utils: {
    aoa_to_sheet: xlsxMock.aoaToSheet,
    encode_cell: xlsxMock.encodeCell,
    book_new: xlsxMock.bookNew,
    book_append_sheet: xlsxMock.bookAppendSheet,
  },
  writeFile: xlsxMock.writeFile,
}));

describe('ReceitaDetalheDialog', () => {
  it('pagina na versão da VPS e exporta o recorte inteiro', async () => {
    xlsxMock.aoaToSheet.mockClear();
    carregarReceita.mockImplementation(async (consulta: string) => {
      const params = new URLSearchParams(consulta);
      const offset = Number(params.get('offset'));
      const limit = Number(params.get('limit'));
      const linhas = Array.from({ length: Math.min(limit, 51 - offset) }, (_, index) => ({
        id: String(offset + index + 1), tipo: 'PEDIDO', descricao: `Item ${offset + index + 1}`, valor_total: 10,
      }));
      return { linhas, todos: 51, pedidos: 51, devolucoes: 0, total: 51, receita: 510, versao: 'v1', usuario: 'gestor' };
    });
    const props = { onOpenChange: vi.fn(), totalEsperado: 0, produtos: [],
      consultaPreparada: 'cod_empresa_bi=10041&painel=receita' };
    const tela = render(<ReceitaDetalheDialog {...props} open />);

    expect(await screen.findByText('Página 1 de 2')).toBeInTheDocument();
    expect(screen.queryByText('Item 51')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    expect(await screen.findByText('Item 51')).toBeInTheDocument();
    expect(carregarReceita).toHaveBeenCalledWith(expect.stringContaining('offset=50&limit=50&versao=v1'), expect.any(AbortSignal));

    const baixar = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const criarUrl = vi.fn().mockReturnValue('blob:receita');
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = criarUrl;
      static revokeObjectURL = vi.fn();
    });
    exportarReceita.mockResolvedValue(new Blob(['arquivo da VPS']));
    try {
      fireEvent.click(screen.getByRole('button', { name: /exportar excel/i }));
      await waitFor(() => expect(baixar).toHaveBeenCalledOnce());
      expect(exportarReceita).toHaveBeenCalledWith(expect.not.stringContaining('offset='), 'v1', 'gestor',
        expect.any(AbortSignal));
      expect(criarUrl).toHaveBeenCalledOnce();
      expect(xlsxMock.aoaToSheet).not.toHaveBeenCalled();
      tela.rerender(<ReceitaDetalheDialog {...props} open={false} />);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    } finally {
      baixar.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('usa o carregamento de conteudo sem texto visivel no corpo do dialogo', () => {
    render(
      <ReceitaDetalheDialog
        open
        onOpenChange={vi.fn()}
        totalEsperado={0}
        produtos={[]}
        isLoading
      />,
    );

    const status = screen.getByRole('status', { name: 'Carregando itens da receita' });
    expect(status).toBeInTheDocument();
    expect(screen.queryByText('Carregando itens da receita...')).not.toBeInTheDocument();
    expect(screen.getByTestId('loading-indicator')).toBeInTheDocument();
  });

  it('mostra a receita detalhada sem comparar com o totalizador oficial', () => {
    render(
      <ReceitaDetalheDialog
        open
        onOpenChange={vi.fn()}
        totalEsperado={90}
        produtos={[
          {
            id: '1',
            cod_produto: 'P1',
            descricao: 'Produto teste',
            tipo: 'PEDIDO',
            quantidade: 1,
            valor_total: 100,
          },
        ] as any}
      />,
    );

    expect(screen.getByText('Receita bruta')).toBeInTheDocument();
    expect(screen.getAllByText('R$ 100,00').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Diferença/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Bate com o card/i)).not.toBeInTheDocument();
  });
  it('usa layout simplificado no modal sem expor regra tecnica e colunas repetidas', () => {
    render(
      <ReceitaDetalheDialog
        open
        onOpenChange={vi.fn()}
        totalEsperado={90}
        produtos={[
          {
            id: '1',
            cod_pedido: 123,
            num_nf: 456,
            data_faturamento: '2026-08-18',
            data_pedido: '2026-08-17',
            data_movimento: '2026-08-18',
            tipo: 'PEDIDO',
            vendedor_nome: 'DANIEL',
            vendedor_codigo: 77,
            cliente_razao: 'Cliente teste',
            cliente_codigo: 'C001',
            filial_nome: 'CH',
            descricao: 'Produto teste',
            valor_total: 100,
          },
        ] as any}
      />,
    );

    expect(screen.getByText('Detalhamento da Receita')).toBeInTheDocument();
    expect(screen.queryByText(/Regra RSYS/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Dt\. Pedido/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Dt\. Movimento/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/CÃ³d\. Vend\./i)).not.toBeInTheDocument();
    expect(screen.queryByText(/CÃ³d\. Cliente/i)).not.toBeInTheDocument();
    expect(screen.getAllByText(/Produto/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Valor/i)).toBeInTheDocument();
  });

  it('filtra rapidamente entre pedidos e devolucoes e permite limpar busca', () => {
    render(
      <ReceitaDetalheDialog
        open
        onOpenChange={vi.fn()}
        totalEsperado={90}
        produtos={[
          {
            id: '1',
            cod_pedido: 123,
            num_nf: 456,
            data_faturamento: '2026-08-18',
            tipo: 'PEDIDO',
            vendedor_nome: 'DANIEL',
            cliente_razao: 'Cliente pedido',
            filial_nome: 'CH',
            descricao: 'Produto pedido',
            valor_total: 100,
          },
          {
            id: '2',
            cod_pedido: 124,
            num_nf: 457,
            data_faturamento: '2026-08-18',
            tipo: 'DEVOLUCAO',
            vendedor_nome: 'DANIEL',
            cliente_razao: 'Cliente devolucao',
            filial_nome: 'CH',
            descricao: 'Produto devolucao',
            valor_total: -40,
            valor_devolucao_item: 40,
          },
        ] as any}
      />,
    );

    expect(screen.getByRole('button', { name: /pedidos/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /devolu/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /devolu/i }));
    expect(screen.queryByText('Cliente pedido')).not.toBeInTheDocument();
    expect(screen.getByText('Cliente devolucao')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/Buscar por pedido/i), { target: { value: 'sem resultado' } });
    expect(screen.getByRole('button', { name: /limpar busca/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /limpar busca/i }));
    expect(screen.getByText('Cliente devolucao')).toBeInTheDocument();
  });

  it('usa filtros compactos e scrollbar visualmente integrada ao tema', () => {
    render(
      <ReceitaDetalheDialog
        open
        onOpenChange={vi.fn()}
        totalEsperado={0}
        produtos={[
          {
            id: '1',
            cod_pedido: 123,
            num_nf: 456,
            data_faturamento: '2026-08-18',
            tipo: 'PEDIDO',
            vendedor_nome: 'DANIEL',
            cliente_razao: 'Cliente teste',
            filial_nome: 'CH',
            descricao: 'Produto teste',
            valor_total: 100,
          },
        ] as any}
      />,
    );

    expect(screen.getByTestId('receita-tipo-filtros')).toHaveClass('rounded-full');
    expect(screen.getByTestId('receita-tabela-scroll')).toHaveClass('[&::-webkit-scrollbar-thumb]:bg-primary/35');
  });

  it('exporta o Excel com as mesmas colunas simplificadas do modal', async () => {
    xlsxMock.aoaToSheet.mockClear();
    xlsxMock.writeFile.mockClear();

    render(
      <ReceitaDetalheDialog
        open
        onOpenChange={vi.fn()}
        totalEsperado={0}
        produtos={[
          {
            id: '1',
            cod_pedido: 123,
            num_nf: 456,
            data_pedido: '2026-08-17',
            data_faturamento: '2026-08-18',
            data_movimento: '2026-08-18',
            tipo: 'PEDIDO',
            vendedor_nome: 'DANIEL',
            vendedor_codigo: 98,
            cliente_razao: 'Cliente teste',
            cliente_codigo: 'C001',
            filial_nome: 'CH',
            descricao: 'Produto teste',
            cod_produto: 'P1',
            marca: 'Marca teste',
            grupo: 'Grupo teste',
            cfop: '5.102',
            valor_total: 100,
          },
        ] as any}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /exportar excel/i }));
    await waitFor(() => expect(xlsxMock.aoaToSheet).toHaveBeenCalled());

    const planilha = (xlsxMock.aoaToSheet.mock.calls as any[])[0][0] as unknown[][];
    const cabecalho = planilha[0];

    expect(cabecalho).toHaveLength(9);
    expect(cabecalho).toEqual(expect.arrayContaining(['NF', 'Tipo', 'Vendedor', 'Cliente', 'Filial', 'Produto', 'Valor']));
    expect(cabecalho).not.toEqual(expect.arrayContaining([
      'Dt. Pedido',
      'Dt. Movimento',
      'Cód. Vend.',
      'Cód. Cliente',
      'Cód. Produto',
      'Marca',
      'Grupo',
      'CFOP',
    ]));
    expect(xlsxMock.writeFile).toHaveBeenCalledWith(expect.anything(), expect.stringMatching(/^receita-1004-detalhamento-/));
  });

  it('exporta somente registros reais, sem linha artificial de totais', async () => {
    xlsxMock.aoaToSheet.mockClear();

    render(
      <ReceitaDetalheDialog
        open
        onOpenChange={vi.fn()}
        totalEsperado={100}
        produtos={[
          {
            id: '1',
            cod_pedido: 123,
            num_nf: 456,
            data_faturamento: '2026-08-18',
            tipo: 'PEDIDO',
            vendedor_nome: 'DANIEL',
            cliente_razao: 'Cliente teste',
            filial_nome: 'CH',
            descricao: 'Produto teste',
            valor_total: 100,
          },
        ] as any}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /exportar excel/i }));
    await waitFor(() => expect(xlsxMock.aoaToSheet).toHaveBeenCalled());

    const planilha = (xlsxMock.aoaToSheet.mock.calls as any[])[0][0] as unknown[][];
    expect(planilha).toHaveLength(2);
    expect(String(planilha.at(-1)?.[0] ?? '')).not.toMatch(/totais/i);
  });

  it('no contexto 10041 exporta somente vendedores do sintetico e remove servicos', async () => {
    xlsxMock.aoaToSheet.mockClear();

    render(
      <ReceitaDetalheDialog
        open
        onOpenChange={vi.fn()}
        totalEsperado={100}
        isContextoChevrolet10041
        produtos={[
          {
            id: '1',
            cod_pedido: 123,
            num_nf: 456,
            data_faturamento: '2026-07-18',
            tipo: 'PEDIDO',
            vendedor_codigo: '47',
            vendedor_nome: 'RAFAEL',
            cliente_razao: 'Cliente valido',
            filial_nome: 'CH',
            descricao: 'Produto valido',
            valor_total: 100,
          },
          {
            id: '2',
            cod_pedido: 124,
            num_nf: 457,
            data_faturamento: '2026-07-18',
            tipo: 'PEDIDO',
            vendedor_codigo: '999',
            vendedor_nome: 'BRUNO B',
            cliente_razao: 'Cliente fora',
            filial_nome: 'CH',
            descricao: 'Produto fora',
            valor_total: 200,
          },
          {
            id: '3',
            cod_pedido: 125,
            num_nf: 458,
            data_faturamento: '2026-07-18',
            tipo: 'PEDIDO',
            vendedor_codigo: '99',
            vendedor_nome: 'ELIANE',
            cliente_razao: 'Cliente servico',
            filial_nome: 'CH',
            descricao: 'SERVICOS',
            valor_total: 177,
          },
        ] as any}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /exportar excel/i }));
    await waitFor(() => expect(xlsxMock.aoaToSheet).toHaveBeenCalled());

    const planilha = (xlsxMock.aoaToSheet.mock.calls as any[])[0][0] as unknown[][];
    expect(planilha).toHaveLength(2);
    expect(String(planilha[1][4])).toBe('RAFAEL');
    expect(String(planilha)).not.toContain('BRUNO B');
    expect(String(planilha)).not.toContain('SERVICOS');
  });

  it('detecta escopo CCH pelos dados quando o prop de contexto nao vier ativo', async () => {
    xlsxMock.aoaToSheet.mockClear();

    render(
      <ReceitaDetalheDialog
        open
        onOpenChange={vi.fn()}
        totalEsperado={100}
        produtos={[
          {
            id: '1',
            cod_pedido: 123,
            num_nf: 456,
            data_faturamento: '2026-07-18',
            tipo: 'PEDIDO',
            vendedor_codigo: '47',
            vendedor_nome: 'RAFAEL',
            cliente_razao: 'Cliente valido',
            filial_nome: 'CH',
            descricao: 'Produto valido',
            valor_total: 100,
          },
          {
            id: '2',
            cod_pedido: 124,
            num_nf: 457,
            data_faturamento: '2026-07-18',
            tipo: 'PEDIDO',
            vendedor_codigo: '999',
            vendedor_nome: 'BRUNO B',
            cliente_razao: 'Cliente fora',
            filial_nome: 'CH',
            descricao: 'Produto fora',
            valor_total: 200,
          },
          {
            id: '3',
            cod_pedido: 125,
            num_nf: 458,
            data_faturamento: '2026-07-18',
            tipo: 'PEDIDO',
            vendedor_codigo: '99',
            vendedor_nome: 'ELIANE',
            cliente_razao: 'Cliente servico',
            filial_nome: 'CH',
            descricao: 'SERVICOS',
            valor_total: 177,
          },
        ] as any}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /exportar excel/i }));
    await waitFor(() => expect(xlsxMock.aoaToSheet).toHaveBeenCalled());

    const planilha = (xlsxMock.aoaToSheet.mock.calls as any[])[0][0] as unknown[][];
    expect(planilha).toHaveLength(2);
    expect(String(planilha[1][4])).toBe('RAFAEL');
    expect(String(planilha)).not.toContain('BRUNO B');
    expect(String(planilha)).not.toContain('SERVICOS');
  });
});
