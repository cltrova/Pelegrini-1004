import { forwardRef, type ReactNode } from 'react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface WorkspaceToolbarProps {
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function WorkspaceToolbar({ children, actions, className }: WorkspaceToolbarProps) {
  return (
    <div className={cn('workspace-toolbar flex min-w-0 shrink-0 flex-wrap items-center gap-2', className)}>
      {children && <div data-workspace-navigation className="min-w-0 flex-1">{children}</div>}
      {actions && <div data-workspace-actions className="ml-auto flex min-w-0 max-w-full shrink-0 flex-wrap justify-end items-center gap-1.5">{actions}</div>}
    </div>
  );
}

interface WorkspaceIconButtonProps extends Omit<ButtonProps, 'size'> {
  label: string;
  active?: boolean;
}

export const WorkspaceIconButton = forwardRef<HTMLButtonElement, WorkspaceIconButtonProps>(
  ({ label, active, children, className, title = label, type = 'button', variant = 'outline', ...props }, ref) => (
    <Button
      {...props}
      ref={ref}
      aria-label={label}
      data-workspace-active={active || undefined}
      title={title}
      type={type}
      variant={variant}
      size="icon"
      className={cn('h-9 w-9 shrink-0 data-[state=open]:border-primary/60 data-[state=open]:bg-primary/10',
        active && 'border-primary/60 bg-primary/10 text-primary', className)}
    >
      {children}
    </Button>
  ),
);

WorkspaceIconButton.displayName = 'WorkspaceIconButton';
