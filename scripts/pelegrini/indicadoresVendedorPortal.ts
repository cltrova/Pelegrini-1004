import type { useQuery } from '@tanstack/react-query';
import {
  consultarPedidos, metaVendedorNoPeriodo, periodoDaMeta, valorEmAbertoVendedorNoPeriodo, type Periodo,
} from '../../src/lib/vendedorIndicadoresRsys';

type Scope = {
  empresa: '1004' | '10041';
  filial: string;
  periodo?: Periodo;
  cliente?: string | number;
  uf?: string;
};
type Vendedor = {
  codigo: string | number;
  faturamentoMesAtual: number;
  metaMensal: number;
  valorPendente: number;
};

export function useIndicadoresPublicados<T extends Vendedor>(
  query: typeof useQuery, scope: Scope | null, vendedor: T | null, aberto: boolean,
  usuario: string | undefined, buscar: (path: string, signal: AbortSignal) => Promise<Response>,
  moeda: (valor: number) => string, diasUteis: number, diasDecorridos: number,
) {
  const escopo = scope?.empresa === '1004' && scope.filial === 'transmissao' ? { empresa: '1004', filial: 1 } as const
    : scope?.empresa === '10041' && scope.filial === 'chevrolet' ? { empresa: '10041', filial: 2 } as const
    : undefined;
  const periodo = scope?.periodo;
  const meses = periodo && periodoDaMeta(periodo);
  const codigo = String(vendedor?.codigo ?? '');
  const enabled = aberto && Boolean(usuario && escopo && periodo && /^\d+$/.test(codigo));
  const meta = query({
    queryKey: ['dashboard-meta-vendedor-rsys', usuario, escopo, codigo, meses],
    enabled, retry: false, staleTime: 60_000,
    queryFn: async ({ signal }) => metaVendedorNoPeriodo(
      await consultarPedidos(buscar, escopo!, meses!, codigo, 'pedidos', signal), escopo!, meses!, codigo,
    ),
  });
  const pendente = query({
    queryKey: ['dashboard-aberto-vendedor-rsys', usuario, escopo, codigo, periodo, scope?.cliente, scope?.uf],
    enabled, retry: false, staleTime: 20_000,
    queryFn: async ({ signal }) => valorEmAbertoVendedorNoPeriodo(
      await consultarPedidos(buscar, escopo!, periodo!, codigo, 'pedidos-abertos', signal), escopo!, periodo!, codigo,
      { cliente: scope?.cliente, uf: scope?.uf },
    ),
  });
  if (!scope || !vendedor) {
    return { vendedor, temMeta: true, metaTexto: '', abertoTexto: '', indicadoresRsys: undefined };
  }
  const metaMensal = meta.data ?? 0;
  const valorPendente = pendente.data ?? 0;
  const metaDiaria = diasUteis > 0 ? metaMensal / diasUteis : 0;
  const metaEsperada = metaDiaria * diasDecorridos;
  const faturado = vendedor.faturamentoMesAtual;
  const valorTotal = faturado + valorPendente;
  const percentualMetaFaturado = metaMensal > 0 ? faturado / metaMensal * 100 : 0;
  return {
    indicadoresRsys: {
      meta: meta.data,
      metaCarregando: enabled && meta.isPending,
      aberto: pendente.data,
      abertoCarregando: enabled && pendente.isPending,
    },
    vendedor: {
      ...vendedor, metaMensal, valorPendente, valorTotal, metaDiaria, metaEsperada, percentualMetaFaturado,
      percentualMetaTotal: metaMensal > 0 ? valorTotal / metaMensal * 100 : 0,
      diferenca: faturado - metaEsperada,
      status: percentualMetaFaturado >= 100 ? 'acima' : percentualMetaFaturado >= 90 ? 'proximo' : 'abaixo',
    },
    temMeta: metaMensal > 0,
    metaTexto: metaMensal > 0 ? moeda(metaMensal)
      : enabled && meta.isPending ? 'Consultando…' : meta.data === 0 ? 'Meta não localizada' : 'Indisponível',
    abertoTexto: pendente.data !== undefined ? moeda(valorPendente)
      : enabled && pendente.isPending ? 'Consultando…' : 'Indisponível',
  };
}
