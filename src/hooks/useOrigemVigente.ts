import { useEffect, useState } from 'react';

export function origemVigente(origem: string, now = Date.now(), validade = 60_000) {
  const idade = now - Date.parse(origem);
  return Number.isFinite(idade) && idade >= 0 && idade < validade;
}

/** Reavalia a validade também quando se volta para uma aba que o navegador suspendeu. */
export function useOrigemVigente(origem?: string, validade = 60_000) {
  const [, atualizar] = useState(0);
  useEffect(() => {
    if (!origem) return;
    const conferir = () => atualizar(n => n + 1);
    const restante = Date.parse(origem) + validade - Date.now();
    const timer = restante > 0 ? window.setTimeout(conferir, restante) : undefined;
    document.addEventListener('visibilitychange', conferir);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', conferir);
    };
  }, [origem, validade]);
  return origem === undefined || origemVigente(origem, Date.now(), validade);
}
