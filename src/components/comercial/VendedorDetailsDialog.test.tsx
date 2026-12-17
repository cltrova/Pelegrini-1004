import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { VendedorDetailsDialog } from './VendedorDetailsDialog';

const { postAiJson } = vi.hoisted(() => ({
  postAiJson: vi.fn(() => new Promise(() => undefined)),
}));

vi.mock('@/lib/aiApi', () => ({
  postAiJson,
}));

describe('VendedorDetailsDialog', () => {
  it('mostra os valores do RSYS mesmo se o resumo detalhado ainda não chegou', () => {
    const props = {
      vendedor: {
        codigo: 34, nome: 'VENDEDOR', metaMensal: 0, faturamentoMesAtual: 10000, valorPendente: 0,
        valorTotal: 10000, percentualMetaFaturado: 0, percentualMetaTotal: 0,
        diferenca: 10000, status: 'abaixo' as const, metaDiaria: 0, metaEsperada: 0,
      },
      ranking: 1,
      pedidos: [],
      devolucoes: [],
      detalhePreparado: { falhou: false, tentarNovamente: vi.fn() },
      diasUteisNoMes: 20,
      diasUteisDecorridos: 4,
      open: true,
      onOpenChange: vi.fn(),
    };
    const { rerender } = render(<VendedorDetailsDialog {...props} indicadoresRsys={{
      metaCarregando: true, abertoCarregando: false,
    }} />);
    expect(screen.getByText('Consultando…')).toBeInTheDocument();
    expect(screen.getByText('Indisponível')).toBeInTheDocument();
    expect(screen.queryByText(/R\$\s*0,00/)).not.toBeInTheDocument();

    rerender(<VendedorDetailsDialog {...props} indicadoresRsys={{
      meta: 40000, metaCarregando: false, aberto: 4318.5, abertoCarregando: false,
    }} />);
    expect(screen.getByText(/40\.000,00/)).toBeInTheDocument();
    expect(screen.getByText(/4\.318,50/)).toBeInTheDocument();
    expect(screen.getByText('25,0%')).toBeInTheDocument();

    rerender(<VendedorDetailsDialog {...props} indicadoresRsys={{
      meta: 0, metaCarregando: false, aberto: 0, abertoCarregando: false,
    }} />);
    expect(screen.getByText('Meta não localizada')).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*0,00/)).toBeInTheDocument();
  });

  it('exibe o resumo preparado no layout compartilhado sem os itens brutos', () => {
    render(
      <VendedorDetailsDialog
        vendedor={{
          codigo: 47,
          nome: 'RAFAEL',
          metaMensal: 255000,
          faturamentoMesAtual: 118078.27,
          valorPendente: 0,
          valorTotal: 118078.27,
          percentualMetaFaturado: 46.3,
          percentualMetaTotal: 46.3,
          diferenca: -9421.73,
          status: 'abaixo',
          metaDiaria: 11590.91,
          metaEsperada: 127500,
        }}
        ranking={1}
        pedidos={[]}
        devolucoes={[]}
        detalhePreparado={{
          dados: {
            qtdPedidos: 3, qtdDevolucoes: 1, qtdClientes: 1, diasAtivos: 2, totalDevolucoes: 30,
            topClientes: [{ nome: 'Cliente preparado', valor: 250, pedidos: 3, uf: 'SP' }],
            topUFs: [{ uf: 'SP', valor: 250 }], melhorDia: ['2026-12-01', 200],
          },
          falhou: false,
          tentarNovamente: vi.fn(),
        }}
        diasUteisNoMes={22}
        diasUteisDecorridos={11}
        open
        onOpenChange={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: 'RAFAEL' });
    expect(dialog).toHaveClass('commercial-vendedor-dialog');
    expect(dialog.getAttribute('style')).not.toContain('background');
    expect(within(dialog).getByRole('heading', { name: 'RAFAEL' })).toHaveFocus();
    expect(within(dialog).getByRole('button', { name: 'Fechar detalhes do vendedor' })).toBeInTheDocument();
    expect(within(dialog).getByRole('region', { name: 'Indicadores do vendedor' })).toHaveAttribute('tabindex', '0');
    expect(within(dialog).getByRole('progressbar', { name: 'Progresso da meta' })).toHaveAttribute('aria-valuetext', '46,3%');
    expect(screen.getByText('Cliente preparado')).toBeInTheDocument();
  });

  it('mantém o cliente identificado e não cria um cliente para um item sem código', () => {
    render(<VendedorDetailsDialog
      vendedor={{
        codigo: 47, nome: 'RAFAEL', metaMensal: 0, faturamentoMesAtual: 175, valorPendente: 0,
        valorTotal: 175, percentualMetaFaturado: 0, percentualMetaTotal: 0, diferenca: 175,
        status: 'abaixo', metaDiaria: 0, metaEsperada: 0,
      }}
      ranking={1}
      pedidos={[
        { vendedor_codigo: 47, valor_liquido: 0, valor_bruto: 100, cliente_codigo: '1', cliente_razao: 'Cliente identificado' },
        { vendedor_codigo: 47, valor_liquido: 0, valor_bruto: 75 },
      ]}
      devolucoes={[]}
      diasUteisNoMes={20}
      diasUteisDecorridos={4}
      open
      onOpenChange={vi.fn()}
    />);
    expect(screen.getByText('Cliente identificado')).toBeInTheDocument();
    expect(screen.queryByText(/Cliente undefined|Cliente null/)).not.toBeInTheDocument();
  });

  it('preserva o slot de 14px e a margem do ícone durante a análise', async () => {
    render(
      <VendedorDetailsDialog
        vendedor={{
          codigo: 47,
          nome: 'RAFAEL',
          metaMensal: 255000,
          faturamentoMesAtual: 118078.27,
          valorPendente: 0,
          valorTotal: 118078.27,
          percentualMetaFaturado: 46.3,
          percentualMetaTotal: 46.3,
          diferenca: -9421.73,
          status: 'abaixo',
          metaDiaria: 11590.91,
          metaEsperada: 127500,
        }}
        ranking={1}
        pedidos={[]}
        devolucoes={[]}
        diasUteisNoMes={22}
        diasUteisDecorridos={11}
        open
        onOpenChange={vi.fn()}
      />,
    );

    const action = screen.getByRole('button', { name: 'Gerar análise' });
    expect(action.querySelector('svg')).toHaveClass('h-3.5', 'w-3.5', 'mr-2');

    fireEvent.click(action);

    const busyAction = await screen.findByRole('button', { name: 'Analisando...' });
    expect(postAiJson).toHaveBeenCalledWith('comercial-ai-chat', expect.objectContaining({
      messages: [{ role: 'user', content: expect.any(String) }],
      contexto: expect.any(Object),
    }));
    expect(within(busyAction).getByTestId('loading-indicator')).toHaveClass('h-3.5', 'w-3.5', 'mr-2');
  });
});
