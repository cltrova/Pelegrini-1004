import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { GiroFilterPopover } from './GiroFilterPopover';

describe('GiroFilterPopover', () => {
  it('fecha o popover ao aplicar e limpar sem ciclo de estado externo', () => {
    const onApply = vi.fn();
    const onClear = vi.fn();
    render(
      <GiroFilterPopover
        appliedCount={1}
        appliedSummary="3 meses · Alerta"
        onApply={onApply}
        onClear={onClear}
        pendingCount={1}
      >
        <span>Controles pendentes</span>
      </GiroFilterPopover>,
    );

    const trigger = screen.getByRole('button', { name: /Filtros:.*Alerta/i });
    expect(trigger).toHaveClass('h-9', 'w-9', 'bg-primary/10');
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Pesquisar' }));
    expect(onApply).toHaveBeenCalledOnce();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    expect(onClear).toHaveBeenCalledOnce();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('mantem o destaque do filtro baseado somente nos filtros aplicados', () => {
    render(
      <GiroFilterPopover
        appliedCount={0}
        appliedSummary="3 meses"
        onApply={vi.fn()}
        onClear={vi.fn()}
        pendingCount={2}
      >
        <span>Dois filtros pendentes</span>
      </GiroFilterPopover>,
    );

    const trigger = screen.getByRole('button', { name: 'Filtros do giro' });
    expect(trigger).toHaveClass('h-9', 'w-9');
    expect(trigger).not.toHaveClass('bg-primary/10');
    fireEvent.click(trigger);
    expect(screen.getByRole('button', { name: 'Limpar filtros' })).toBeInTheDocument();
  });

  it('usa painel local e fecha com Escape devolvendo o foco ao trigger', () => {
    render(
      <GiroFilterPopover
        appliedCount={0}
        appliedSummary=""
        onApply={vi.fn()}
        onClear={vi.fn()}
        pendingCount={0}
      >
        <button type="button">Controle interno</button>
      </GiroFilterPopover>,
    );

    const trigger = screen.getByRole('button', { name: 'Filtros do giro' });
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Filtros do giro' });
    expect(dialog).toHaveClass('operational-overlay');
    expect(dialog.parentElement).toHaveClass('relative');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(trigger).toHaveAttribute('aria-controls', dialog.id);

    screen.getByRole('button', { name: 'Controle interno' }).focus();
    fireEvent.keyDown(dialog.parentElement as HTMLElement, { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: 'Filtros do giro' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });
});
