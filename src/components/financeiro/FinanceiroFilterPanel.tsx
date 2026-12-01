import type { ReactNode } from 'react';
import { Filter } from 'lucide-react';
import { WorkspaceIconButton } from '@/components/enterprise/WorkspaceToolbar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { useIsMobile } from '@/hooks/use-mobile';
import { cn } from '@/lib/utils';

interface FinanceiroFilterPanelProps {
  children: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  active?: boolean;
  title?: string;
  className?: string;
}

export function FinanceiroFilterPanel({
  children, open, onOpenChange, active, title = 'Filtros', className,
}: FinanceiroFilterPanelProps) {
  const isMobile = useIsMobile();
  const trigger = (
    <WorkspaceIconButton label="Abrir filtros" active={active} className="financial-filter-control">
      <Filter aria-hidden="true" className="size-4" />
    </WorkspaceIconButton>
  );

  return isMobile ? (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetTrigger asChild>{trigger}</SheetTrigger>
      <SheetContent side="bottom" aria-describedby={undefined} className="financial-overlay flex h-[70dvh] max-w-full flex-col overflow-hidden">
        <SheetHeader>
          <SheetTitle>Filtros</SheetTitle>
        </SheetHeader>
        <div className="mt-2 min-h-0 min-w-0 flex-1 overflow-auto">{children}</div>
      </SheetContent>
    </Sheet>
  ) : (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={title}
        collisionPadding={8}
        sideOffset={8}
        className={cn('financial-overlay max-h-[var(--radix-popover-content-available-height)] w-[min(42rem,calc(100vw-1rem))] overflow-auto p-3', className)}
      >
        <h2 className="mb-3 text-sm font-semibold">{title}</h2>
        {children}
      </PopoverContent>
    </Popover>
  );
}
