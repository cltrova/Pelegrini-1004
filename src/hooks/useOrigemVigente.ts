import { useEffect, useState } from 'react';

export function origemVigente(origem: string, now = Date.now()) {
  const idade = now - Date.parse(origem);
  return Number.isFinite(idade) && idade >= 0 && idade < 60_000;
}

/** Reavalia a validade também quando se volta para uma aba que o navegador suspendeu. */
export function useOrigemVigente(origem?: string) {
  const [, atualizar] = useState(0);
  useEffect(() => {
    if (!origem) return;
    const conferir = () => atualizar(n => n + 1);
    const restante = Date.parse(origem) + 60_000 - Date.now();
    const timer = restante > 0 ? window.setTimeout(conferir, restante) : undefined;
    document.addEventListener('visibilitychange', conferir);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', conferir);
    };
  }, [origem]);
  return origem === undefined || origemVigente(origem);
}
