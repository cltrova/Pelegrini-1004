import type { ReactNode } from 'react';
import { TabsList } from '@/components/ui/tabs';

export function FinanceiroTabsList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="financial-tab-viewport overflow-x-auto overscroll-x-contain [scrollbar-width:thin]">
      <TabsList
        aria-label={label}
        className="flex h-auto w-max min-w-full justify-start gap-1 border border-border/60 bg-muted/40 p-1 [&>[role=tab]]:min-w-max [&>[role=tab]]:!flex-[1_0_0] [&_[role=tab][data-state=active]]:bg-primary [&_[role=tab][data-state=active]]:text-primary-foreground"
      >
        {children}
      </TabsList>
    </div>
  );
}
