import { Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useEffect, useState } from 'react';

interface ThemeToggleProps {
  className?: string;
}

export function ThemeToggle({ className }: ThemeToggleProps = {}) {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const dark = resolvedTheme === 'dark';
  const Icon = !mounted || dark ? Sun : Moon;

  return (
    <Button
      variant="ghost"
      size="icon"
      disabled={!mounted}
      onClick={() => setTheme(dark ? 'light' : 'dark')}
      className={cn('h-9 w-9 rounded-full bg-muted/50 hover:bg-muted', className)}
      title={dark ? 'Ativar modo claro' : 'Ativar modo escuro'}
    >
      <Icon aria-hidden="true" className={cn('h-4 w-4', dark ? 'text-yellow-500' : 'text-primary')} />
      <span className="sr-only">Alternar tema</span>
    </Button>
  );
}
