import { useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';

export function RolagemVisitas({ disponivel, buscando, erro, carregar }: {
  disponivel: boolean;
  buscando: boolean;
  erro: boolean;
  carregar: (opcoes: { cancelRefetch: boolean }) => Promise<unknown>;
}) {
  const fim = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const alvo = fim.current;
    if (!alvo || !disponivel || buscando || erro || typeof IntersectionObserver === 'undefined') return;

    const observador = new IntersectionObserver((entradas) => {
      if (entradas.some((entrada) => entrada.isIntersecting)) {
        void carregar({ cancelRefetch: false });
      }
    }, { root: alvo.parentElement, rootMargin: '0px 0px 240px 0px' });

    observador.observe(alvo);
    return () => observador.disconnect();
  }, [disponivel, buscando, erro, carregar]);

  return (
    <>
      {buscando && <p role="status" className="py-2 text-center text-xs text-muted-foreground">Carregando mais resultados…</p>}
      {erro && (
        <div className="flex flex-wrap items-center justify-center gap-2 py-2">
          <p role="alert" className="text-sm text-destructive">Não foi possível carregar mais resultados.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void carregar({ cancelRefetch: false })}>
            Tentar novamente
          </Button>
        </div>
      )}
      <div ref={fim} className="h-px" aria-hidden="true" />
    </>
  );
}
