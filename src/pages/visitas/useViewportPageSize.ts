import { useEffect, useRef, useState } from 'react';

/** Pagina os resultados pelo espaço real disponível, sem alongar a tela. */
export function useViewportPageSize(enabled: boolean, rowHeight: number, reservedHeight: number, maximum = 25) {
  const viewport = useRef<HTMLDivElement>(null);
  const [pageSize, setPageSize] = useState(5);
  useEffect(() => {
    const element = viewport.current;
    if (!enabled || !element) return;
    const update = () => {
      const height = element.clientHeight;
      if (height > reservedHeight) setPageSize(Math.max(1, Math.min(maximum, Math.floor((height - reservedHeight) / rowHeight))));
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    update();
    return () => observer.disconnect();
  }, [enabled, rowHeight, reservedHeight, maximum]);
  return { viewport, pageSize: enabled ? pageSize : maximum };
}
