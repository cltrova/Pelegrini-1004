import { useQuery } from '@tanstack/react-query';
import { calcularPedidosAbertosPorVendedor } from '@/hooks/useComissaoVendedores';
import type { FilialDashboardPedidos } from '@/hooks/useDashboardPedidosPreparados';
import type { ComercialFilters } from '@/types/comercial';
import { buildApiProxyUrl } from '@/utils/apiEndpointResolver';
import { canonizarVendedorChevrolet1004 } from '@/utils/vendedores1004';

type Periodo = NonNullable<ComercialFilters['periodo']>;
type FiltrosAbertos = Pick<ComercialFilters, 'cliente' | 'uf'>;
type LinhaRsys = Record<string, unknown>;
type Escopo = FilialDashboardPedidos;
type Consulta = 'pedidos' | 'pedidos-abertos';

const TAMANHO_PAGINA = 500;

function codigoVendedor(codigo: unknown, empresa: Escopo['empresa']) {
  const valor = String(codigo ?? '').trim().replace(/^0+(?=\d)/, '');
  return empresa === '10041' ? canonizarVendedorChevrolet1004({ codigo: valor })?.codigo ?? valor : valor;
}

function pertenceAoEscopo(linha: LinhaRsys, escopo: Escopo, codigo: unknown, vendedor: string) {
  return String(linha.CodEmpresa_bi) === escopo.empresa
    && Number(linha.cod_empresa) === escopo.filial
    && codigoVendedor(codigo, escopo.empresa) === codigoVendedor(vendedor, escopo.empresa);
}

export function metaVendedorNoPeriodo(linhas: LinhaRsys[], escopo: Escopo, periodo: Periodo, vendedor: string) {
  const metasPorMes = new Map<string, number>();
  for (const linha of linhas) {
    if (linha.tipo !== 'PEDIDO' || !pertenceAoEscopo(linha, escopo, linha.cod_vendedor, vendedor)) continue;
    const data = String(linha.data_faturamento || linha.data_pedido || '').slice(0, 10);
    const meta = Number(linha.MetaVendedor);
    if (!data || data < periodo.inicio || data > periodo.fim || !Number.isFinite(meta) || meta <= 0) continue;
    const mes = data.slice(0, 7);
    metasPorMes.set(mes, Math.max(metasPorMes.get(mes) ?? 0, meta));
  }
  return [...metasPorMes.values()].reduce((total, meta) => total + meta, 0);
}

export function valorEmAbertoVendedorNoPeriodo(
  linhas: LinhaRsys[], escopo: Escopo, periodo: Periodo, vendedor: string, filtros: FiltrosAbertos,
) {
  const codigo = codigoVendedor(vendedor, escopo.empresa);
  const pedidosDoVendedor = linhas.flatMap(linha => {
    const data = String(linha.data_pedido ?? '').slice(0, 10);
    if (!pertenceAoEscopo(linha, escopo, linha.cod_vendedor_interno, codigo)
      || !data || data < periodo.inicio || data > periodo.fim
      || (filtros.cliente != null && String(linha.cod_cliente) !== String(filtros.cliente))
      || (filtros.uf && String(linha.estado).toUpperCase() !== filtros.uf.toUpperCase())
      || String(linha.status_pedido ?? '').toLowerCase().includes('cancel')) return [];
    const valorAberto = linha.valor_pedido_aberto ?? linha.valor_total_pedido;
    if (!linha.cod_pedido || valorAberto == null || !Number.isFinite(Number(valorAberto))) {
      throw new Error('O RSYS retornou um pedido em aberto sem número ou valor válido.');
    }
    return [{ ...linha, cod_vendedor: codigo, valor_total_pedido: valorAberto }];
  });
  const total = calcularPedidosAbertosPorVendedor(pedidosDoVendedor).get(codigo) ?? 0;
  return Math.round(total * 100) / 100;
}

function periodoDaMeta(periodo: Periodo): Periodo {
  const [ano, mes] = periodo.fim.split('-').map(Number);
  const ultimoDia = new Date(Date.UTC(ano, mes, 0)).toISOString().slice(0, 10);
  return { inicio: periodo.inicio.slice(0, 7) + '-01', fim: ultimoDia };
}

function extrairLinhas(json: unknown, consulta: Consulta): LinhaRsys[] {
  const dados = json as { pedidos?: unknown; Pedidos?: unknown; dados?: unknown } | null;
  const linhas = Array.isArray(json) ? json : dados?.pedidos ?? dados?.Pedidos ?? dados?.dados;
  if (!Array.isArray(linhas) || !linhas.every(linha => linha && typeof linha === 'object'
      && 'CodEmpresa_bi' in linha && 'cod_empresa' in linha && 'cod_pedido' in linha
      && (consulta === 'pedidos' ? 'MetaVendedor' in linha : 'cod_vendedor_interno' in linha))) {
    throw new Error('O RSYS retornou uma resposta inválida.');
  }
  return linhas;
}

async function consultarPedidos(
  empresa: Parameters<typeof buildApiProxyUrl>[0], escopo: Escopo, periodo: Periodo,
  vendedor: string, consulta: Consulta, signal: AbortSignal,
) {
  const fim = periodo.inicio === periodo.fim
    ? new Date(Date.parse(periodo.fim) + 86_400_000).toISOString().slice(0, 10)
    : periodo.fim;
  const params = new URLSearchParams({
    cod_empresa_bi: escopo.empresa, cod_empresa: String(escopo.filial),
    data_ini: periodo.inicio, data_fim: fim, page_size: String(TAMANHO_PAGINA),
  });
  if (escopo.empresa === '1004') params.set('cod_vendedor', vendedor);
  const linhas: LinhaRsys[] = [];
  const paginas = new Set<string>();
  for (let pagina = 1; pagina <= 100; pagina++) {
    params.set('page', String(pagina));
    const resposta = await fetch(buildApiProxyUrl(empresa, `/comercial/${consulta}?${params}`), {
      cache: 'no-store',
      headers: { Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY}` },
      signal,
    });
    if (!resposta.ok) throw new Error(`Consulta ao RSYS: HTTP ${resposta.status}.`);
    const lote = extrairLinhas(await resposta.json(), consulta);
    linhas.push(...lote);
    if (lote.length < TAMANHO_PAGINA) return linhas;
    const chave = lote.map(linha => `${linha.cod_empresa}:${linha.cod_pedido}`).join(',');
    if (paginas.has(chave)) break;
    paginas.add(chave);
  }
  throw new Error('O RSYS não concluiu a paginação dos pedidos.');
}

export function useVendedorIndicadoresRsys({
  empresa, usuario, escopo, periodo, vendedor, cliente, uf,
}: {
  empresa: Parameters<typeof buildApiProxyUrl>[0];
  usuario?: string;
  escopo?: Escopo;
  periodo?: Periodo;
  vendedor?: string;
  cliente?: ComercialFilters['cliente'];
  uf?: string;
}) {
  const habilitado = Boolean(empresa && usuario && escopo && periodo && /^\d+$/.test(vendedor ?? ''));
  const periodoMeta = periodo && periodoDaMeta(periodo);
  const meta = useQuery({
    queryKey: ['dashboard-meta-vendedor-rsys', usuario, escopo, vendedor, periodoMeta],
    enabled: habilitado,
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const linhas = await consultarPedidos(empresa, escopo!, periodoMeta!, vendedor!, 'pedidos', signal);
      return metaVendedorNoPeriodo(linhas, escopo!, periodoMeta!, vendedor!);
    },
  });
  const aberto = useQuery({
    queryKey: ['dashboard-aberto-vendedor-rsys', usuario, escopo, vendedor, periodo, cliente, uf],
    enabled: habilitado,
    staleTime: 20_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const linhas = await consultarPedidos(empresa, escopo!, periodo!, vendedor!, 'pedidos-abertos', signal);
      return valorEmAbertoVendedorNoPeriodo(linhas, escopo!, periodo!, vendedor!, { cliente, uf });
    },
  });
  return { meta, aberto, habilitado };
}
