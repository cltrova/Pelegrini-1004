import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { LoadingState } from '@/components/common/LoadingState';
import { ErrorState } from '@/components/common/ErrorState';
import { PedidosAbertosTable } from '@/components/resumo/PedidosAbertosTable';
import { ResumoDuplicatasTable } from '@/components/resumo/ResumoDuplicatasTable';
import { origemVigente, useOrigemVigente } from '@/hooks/useOrigemVigente';
import { supabase } from '@/integrations/supabase/client';
import type { AgingFaixa, AlertaCritico, ClassificacaoCliente, ClienteAnalytics, ClienteRisco, DuplicataAgregada, FunilSegmento, PDDResultado,
  PedidoAberto, ProjecaoBucket, ResumoFilters, ResumoKPIs } from '@/types/resumo';

const FILIAIS = { 1: 'Casa da Transmissão', 2: 'Chevrolet — filial 2', 3: 'Chevrolet — filial 3' } as const;
const ORDEM = { cliente: 'cliente', dataVencimento: 'vencimento', valor: 'valor', situacao: 'situacao' } as const;
type Visao = 'titulos' | 'lista-pedidos';
type Ordem = keyof typeof ORDEM;
export type FontePerfilFinanceiro = { empresa: string; usuario: string };
export const TITULOS_POR_PERFIL = 25;

export function filiaisDoResumo(empresa: string) {
  return empresa === '1004' ? [FILIAIS[1]] : [FILIAIS[2], FILIAIS[3]];
}

function codigoFilial(nome: string) {
  return Object.entries(FILIAIS).find(([, label]) => label === nome)?.[0];
}

interface Linha {
  filial: keyof typeof FILIAIS;
  codigo: string | number;
  cliente: string | null;
  nome_cliente: string | null;
  documento: string | null;
  vendedor: number | null;
  vencimento?: string | null;
  pagamento?: string | null;
  saldo?: number | null;
  original?: number | null;
  recebido?: number | null;
  pedido?: number | null;
  valor?: number | null;
  situacao?: DuplicataAgregada['situacao'];
}

const TOTAIS_TITULOS = ['titulos', 'saldo_aberto_centavos', 'recebido_centavos'] as const;
const TOTAIS_PEDIDOS = ['pedidos_abertos', 'pedidos_centavos'] as const;
type Totais = Partial<Record<typeof TOTAIS_TITULOS[number] | typeof TOTAIS_PEDIDOS[number], number>>;

interface Diagnostico {
  kpis: ResumoKPIs;
  clientes: ClienteRisco[];
  aging: AgingFaixa[];
  projecao: ProjecaoBucket[];
  pdd: PDDResultado;
  alertas: AlertaCritico[];
  funil: FunilSegmento[];
  anos: string[];
}

interface Resposta {
  itens: Linha[];
  totais: Totais;
  anos?: string[];
  origem: string;
  versao: string;
  pagina: number;
  hoje: string;
  diagnostico?: Diagnostico;
  perfil?: ClienteAnalytics;
}

async function solicitar(consulta: URLSearchParams, usuario: string, versao: string | undefined, signal: AbortSignal) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session || session.user.id !== usuario) throw new Error('Sessão indisponível para consultar o Resumo Financeiro.');
  const ler = (params: URLSearchParams) => fetch(`/api/financeiro/preparado/resumo?${params}`, {
    cache: 'no-store', signal, headers: { Authorization: `Bearer ${session.access_token}` },
  });
  const params = new URLSearchParams(consulta);
  if (versao) params.set('versao', versao);
  let response = await ler(params);
  if (response.status === 409 && versao) response = await ler(consulta);
  if (!response.ok) throw new Error(`Falha ao carregar a carteira financeira (HTTP ${response.status}).`);
  const origem = response.headers.get('X-Data-As-Of');
  const versaoAtual = response.headers.get('X-Data-Version');
  const body = await response.json();
  const empresa = consulta.get('cod_empresa_bi');
  const filial = consulta.get('cod_empresa');
  const permitidas = filial ? [Number(filial)] : empresa === '1004' ? [1] : [2, 3];
  if (!origem || !origemVigente(origem) || !versaoAtual || body?.cod_empresa_bi !== empresa ||
      !Array.isArray(body.filiais) || body.filiais.join(',') !== permitidas.join(',') ||
      typeof body.hoje !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.hoje) ||
      !Array.isArray(body.itens) || body.itens.length > Number(consulta.get('limit'))) {
    throw new Error('O Resumo Financeiro ainda não está disponível para esta filial.');
  }
  return { body, permitidas, origem, versaoAtual };
}

async function carregar(consulta: URLSearchParams, usuario: string, pagina: number, versao: string | undefined,
    signal: AbortSignal): Promise<Resposta> {
  const { body, permitidas, origem, versaoAtual } = await solicitar(consulta, usuario, versao, signal);
  const visao = consulta.get('visao');
  const campos = visao === 'titulos' ? TOTAIS_TITULOS : visao === 'lista-pedidos' ? TOTAIS_PEDIDOS
    : [...TOTAIS_TITULOS, ...TOTAIS_PEDIDOS];
  if (!titulosValidos(body.itens, permitidas) ||
      !campos.every(campo => Number.isSafeInteger(body.totais?.[campo]) && body.totais[campo] >= 0)) {
    throw new Error('O Resumo Financeiro ainda não está disponível para esta filial.');
  }
  let diagnostico: Diagnostico | undefined;
  if (consulta.get('visao') === 'diagnostico') {
    const d = body.diagnostico;
    if (!d?.kpis || !Number.isFinite(d.kpis.totalAberto) || !Array.isArray(d.pdd?.porFaixa) ||
        ![d.clientes, d.aging, d.projecao, d.alertas, d.funil, d.anos].every(Array.isArray)) {
      throw new Error('Diagnóstico Financeiro indisponível.');
    }
    diagnostico = { ...d,
      aging: d.aging.map((f: AgingFaixa) => ({ ...f, maxDias: f.maxDias ?? Infinity })),
      projecao: d.projecao.map((f: ProjecaoBucket) => ({ ...f, ateDias: f.ateDias ?? Infinity })),
    };
  }
  let perfil: ClienteAnalytics | undefined;
  if (consulta.get('visao') === 'perfil-cliente') {
    const codigo = consulta.get('cliente');
    if (body.perfil?.codCliente !== codigo || typeof body.perfil?.cliente !== 'string' ||
        !Number.isSafeInteger(body.perfil?.qtdDuplicatas) || !Number.isFinite(body.perfil?.pontualidadeScore) ||
        body.itens.some((item: Linha) => item.cliente !== codigo)) {
      throw new Error('Perfil financeiro indisponível para este cliente.');
    }
    perfil = body.perfil;
  }
  const anos = Array.isArray(body.anos) ? body.anos.filter((ano: unknown): ano is string =>
    typeof ano === 'string' && /^\d{4}$/.test(ano)) : undefined;
  return { itens: body.itens, totais: body.totais, anos, origem, versao: versaoAtual, pagina, hoje: body.hoje, diagnostico, perfil };
}

function titulosValidos(itens: Linha[], permitidas: number[]) {
  return itens.every(item => item && permitidas.includes(item.filial) &&
    (typeof item.codigo === 'string' || Number.isSafeInteger(item.codigo)) &&
    [item.documento, item.vencimento, item.pagamento].every(d => d == null || typeof d === 'string'));
}

export function useResumoDiagnosticoPreparado(empresa: string, usuario: string, filial: string, habilitado: boolean) {
  const codigo = codigoFilial(filial);
  const query = useQuery({
    queryKey: ['resumo-diagnostico-vps', empresa, usuario, codigo],
    queryFn: ({ signal }) => {
      const parametros = new URLSearchParams({ cod_empresa_bi: empresa, visao: 'diagnostico', limit: '1' });
      if (codigo && filiaisDoResumo(empresa).some(nome => nome === filial)) parametros.set('cod_empresa', codigo);
      return carregar(parametros, usuario, 0, undefined, signal);
    },
    enabled: habilitado, retry: false, staleTime: 15_000, refetchInterval: 30_000,
  });
  const vigente = useOrigemVigente(query.data?.origem);
  return { ...query, data: vigente && !query.isError ? query.data?.diagnostico : undefined,
    error: query.error ?? (!vigente ? new Error('O Diagnóstico Financeiro aguarda atualização.') : null) };
}

const CAMPOS_CARTEIRA = ['pontualidadeScore', 'percentualNoPrazo', 'atrasoMedioHistorico', 'fEmAberto', 'fAVencer',
  'fVencido', 'fRecebido', 'fQtdDuplicatas', 'fQtdPagas', 'fQtdVencidas', 'fQtdPedidos'] as const;
const CLASSES_CARTEIRA = ['EXCELENTE', 'BOM', 'ATENCAO', 'CRITICO'] as const;
export type ClienteCarteiraLinha = Pick<ClienteAnalytics, 'codCliente' | 'cliente' | 'classificacao'> &
  Record<typeof CAMPOS_CARTEIRA[number], number>;
export const CLIENTES_POR_PAGINA = 50;

export function useCarteiraFinanceiraPreparada(fonte: FontePerfilFinanceiro | undefined, filtros: Record<string, string>,
    filial: string, pagina: number, versao?: string, atualizacao = 0) {
  const consulta = useQuery({
    queryKey: ['resumo-carteira-vps', fonte, filtros, filial, pagina, versao, atualizacao],
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ cod_empresa_bi: fonte!.empresa, visao: 'clientes',
        limit: String(CLIENTES_POR_PAGINA), offset: String(pagina * CLIENTES_POR_PAGINA), ...filtros });
      const codigo = codigoFilial(filial);
      if (codigo) params.set('filial_recorte', codigo);
      const { body, origem, versaoAtual } = await solicitar(params, fonte!.usuario, versao, signal);
      if (!Number.isSafeInteger(body.total) || !Number.isSafeInteger(body.correspondentes) || body.correspondentes < 0 ||
          body.total < body.correspondentes || !Number.isFinite(body.concentracao_top_10) ||
          !CLASSES_CARTEIRA.every(c => Number.isSafeInteger(body.classes?.[c]) && body.classes[c] >= 0) ||
          body.itens.some((item: ClienteCarteiraLinha) => !item || typeof item.codCliente !== 'string' ||
            typeof item.cliente !== 'string' || !CLASSES_CARTEIRA.includes(item.classificacao) ||
            !CAMPOS_CARTEIRA.every(c => Number.isFinite(item[c])))) {
        throw new Error('Dados da carteira financeira indisponíveis.');
      }
      return { linhas: body.itens as ClienteCarteiraLinha[], total: body.total as number,
        correspondentes: body.correspondentes as number, classes: body.classes as Record<ClassificacaoCliente, number>,
        concentracao: body.concentracao_top_10 as number, versao: versaoAtual, origem };
    },
    enabled: !!fonte, retry: false, staleTime: 15_000, refetchInterval: 30_000,
  });
  const vigente = useOrigemVigente(consulta.data?.origem);
  return { ...consulta, data: vigente && !consulta.isError ? consulta.data : undefined,
    error: consulta.error ?? (!vigente ? new Error('A carteira de clientes aguarda atualização.') : null) };
}

function diasCorridos(hoje: string, data?: string | null) {
  if (!data) return 0;
  return Math.max(0, Math.round((Date.parse(hoje) - Date.parse(data.slice(0, 10))) / 86_400_000)) || 0;
}

function centavos(valor?: number | null) {
  return typeof valor === 'number' && Number.isSafeInteger(valor) ? valor / 100 : 0;
}

function tituloDaCarteira(item: Linha, hoje: string): DuplicataAgregada {
  return {
    id: String(item.codigo), cliente: item.nome_cliente || item.cliente || '—', codCliente: item.cliente ?? '',
    empresas: [FILIAIS[item.filial]], valor: centavos(item.saldo), valorRecebido: centavos(item.recebido),
    status: item.pagamento ? 'PAGO' : 'A_RECEBER', data: item.documento, dataVencimento: item.vencimento ?? null,
    dataPagamento: item.pagamento ?? null, diasAtraso: item.pagamento ? 0 : diasCorridos(hoje, item.vencimento),
    pedidosVinculados: item.pedido ? [String(item.pedido)] : [], situacao: item.situacao ?? 'a_vencer',
  };
}

const GATILHOS = ['atrasado', 'd0', 'd1', 'd3'] as const;
export type GatilhoCobranca = typeof GATILHOS[number];
export const COBRANCAS_POR_PAGINA = 50;

export function useFilaCobrancaPreparada(fonte: FontePerfilFinanceiro | undefined, gatilhos: readonly GatilhoCobranca[],
    pagina: number, versao: string | undefined, atualizacao: number) {
  const consulta = useQuery({
    queryKey: ['resumo-fila-cobranca-vps', fonte, gatilhos, pagina, versao, atualizacao],
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ cod_empresa_bi: fonte!.empresa, visao: 'cobranca',
        limit: String(COBRANCAS_POR_PAGINA), offset: String(pagina * COBRANCAS_POR_PAGINA), gatilhos: gatilhos.join(',') });
      const { body, permitidas, origem, versaoAtual } = await solicitar(params, fonte!.usuario, versao, signal);
      if (!GATILHOS.every(g => Number.isSafeInteger(body.gatilhos?.[g]) && body.gatilhos[g] >= 0) ||
          body.itens.some((item: Linha & { gatilho: GatilhoCobranca }) => !item || !permitidas.includes(item.filial) ||
            !gatilhos.includes(item.gatilho) || typeof item.vencimento !== 'string' || item.pagamento != null ||
            (typeof item.codigo !== 'string' && !Number.isSafeInteger(item.codigo)))) {
        throw new Error('Dados da fila de cobranças indisponíveis.');
      }
      return { itens: (body.itens as (Linha & { gatilho: GatilhoCobranca })[]).map(item => ({
        d: tituloDaCarteira(item, body.hoje), gatilho: item.gatilho,
      })), counts: body.gatilhos as Record<GatilhoCobranca, number>, origem, versao: versaoAtual };
    },
    enabled: !!fonte, retry: false, staleTime: 15_000, refetchInterval: 30_000,
  });
  const vigente = useOrigemVigente(consulta.data?.origem);
  return { ...consulta, data: vigente && !consulta.isError ? consulta.data : undefined,
    error: consulta.error ?? (!vigente ? new Error('A fila de cobranças aguarda atualização.') : null) };
}

export function useTitulosSimulador(fonte: FontePerfilFinanceiro | undefined, atualizacao: number) {
  const consulta = useQuery({
    queryKey: ['resumo-simulador-vps', fonte, atualizacao],
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ cod_empresa_bi: fonte!.empresa, visao: 'simulador', limit: '100' });
      const { body, origem, permitidas } = await solicitar(params, fonte!.usuario, undefined, signal);
      const itens = body.itens as Linha[];
      if (!titulosValidos(itens, permitidas)) throw new Error('Títulos para simulação indisponíveis.');
      return { itens: itens.map(item => ({ ...tituloDaCarteira(item, body.hoje),
        valor: centavos(item.pagamento ? item.original : item.saldo) })), origem };
    },
    enabled: !!fonte, retry: false, staleTime: 15_000, refetchInterval: 30_000,
  });
  const vigente = useOrigemVigente(consulta.data?.origem);
  return { ...consulta, data: vigente && !consulta.isError ? consulta.data : undefined,
    error: consulta.error ?? (!vigente ? new Error('Os títulos para simulação aguardam atualização.') : null) };
}

export function useResumoPerfilPreparado(fonte: FontePerfilFinanceiro | undefined, cliente: string, pagina: number, versao?: string) {
  const query = useQuery({
    queryKey: ['resumo-perfil-vps', fonte?.empresa, fonte?.usuario, cliente, pagina, versao],
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ cod_empresa_bi: fonte!.empresa, visao: 'perfil-cliente', cliente,
        limit: String(TITULOS_POR_PERFIL), offset: String(pagina * TITULOS_POR_PERFIL), ordem: 'vencimento', direcao: 'desc' });
      const dados = await carregar(params, fonte!.usuario, pagina, versao, signal);
      return { perfil: dados.perfil!, titulos: dados.itens.map(item => ({ ...tituloDaCarteira(item, dados.hoje), valor: centavos(item.original) })),
        origem: dados.origem, versao: dados.versao, pagina: dados.pagina, total: dados.totais.titulos };
    },
    enabled: !!fonte && !!cliente, retry: false, staleTime: 15_000, refetchInterval: 30_000, placeholderData: keepPreviousData,
  });
  const vigente = useOrigemVigente(query.data?.origem);
  return { ...query, data: vigente && !query.isError ? query.data : undefined,
    error: query.error ?? (!vigente ? new Error('O perfil financeiro aguarda atualização.') : null) };
}

export function ResumoDetalhesPreparados({ visao, empresa, usuario, filtros, atualizacao = 0, onAnos }: {
  visao: Visao; empresa: string; usuario: string; filtros: ResumoFilters; atualizacao?: number;
  onAnos?: (anos: string[]) => void;
}) {
  const [pagina, setPagina] = useState(0);
  const [ordem, setOrdem] = useState<Ordem>('dataVencimento');
  const [direcao, setDirecao] = useState<'asc' | 'desc'>('asc');
  const [busca, setBusca] = useState('');
  const [buscaAplicada, setBuscaAplicada] = useState('');
  const [versao, setVersao] = useState<string>();
  const duplicatas = visao === 'titulos';
  const limite = duplicatas ? 25 : 15;
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (buscaAplicada === busca.trim()) return;
      setBuscaAplicada(busca.trim());
      setPagina(0);
      setVersao(undefined);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [busca, buscaAplicada]);
  const parametros = useMemo(() => {
    const p = new URLSearchParams({ cod_empresa_bi: empresa, visao, offset: String(pagina * limite), limit: String(limite),
      ordem: duplicatas ? ORDEM[ordem] : 'documento', direcao: duplicatas ? direcao : 'asc' });
    const filial = codigoFilial(filtros.empresa);
    if (filial) p.set('cod_empresa', filial);
    if (duplicatas) {
      if (filtros.search.trim()) p.set('busca', filtros.search.trim());
      if (filtros.dataInicio) p.set('venc_inicio', filtros.dataInicio);
      if (filtros.dataFim) p.set('venc_fim', filtros.dataFim);
      if (filtros.anos?.length) p.set('anos', filtros.anos.join(','));
      if (filtros.meses?.length) p.set('meses', filtros.meses.join(','));
      if (filtros.status !== 'todos') p.set('status', filtros.status);
    } else if (buscaAplicada) p.set('busca', buscaAplicada);
    return p;
  }, [empresa, visao, pagina, limite, ordem, direcao, duplicatas, filtros, buscaAplicada]);

  const consulta = useQuery({
    queryKey: ['resumo-detalhes-vps', usuario, parametros.toString(), versao, atualizacao],
    queryFn: ({ signal }) => carregar(parametros, usuario, pagina, versao, signal),
    retry: false, staleTime: 15_000, refetchInterval: 30_000, placeholderData: keepPreviousData,
  });
  const vigente = useOrigemVigente(consulta.data?.origem);
  const total = duplicatas ? consulta.data?.totais.titulos : consulta.data?.totais.pedidos_abertos;
  const anos = consulta.data?.anos;
  useEffect(() => {
    if (vigente && anos && !consulta.isPlaceholderData) onAnos?.(anos);
  }, [vigente, anos, consulta.isPlaceholderData, onAnos]);
  useEffect(() => {
    if (total === undefined || consulta.isPlaceholderData) return;
    const ultima = Math.max(0, Math.ceil(total / limite) - 1);
    if (pagina > ultima) setPagina(ultima);
  }, [total, limite, pagina, consulta.isPlaceholderData]);

  if (consulta.isError || !vigente) return <ErrorState title="Carteira financeira indisponível"
    message={consulta.error?.message ?? 'Os dados aguardam atualização.'} onRetry={() => consulta.refetch()} />;
  if (!consulta.data) return <LoadingState message="Carregando carteira financeira" variant="content" />;

  const dados = consulta.data;
  const { hoje } = dados;
  const selecionar = (nova: number) => {
    if (consulta.isPlaceholderData) return;
    setVersao(dados.versao);
    setPagina(nova);
  };
  if (duplicatas) {
    const linhas = dados.itens.map(item => tituloDaCarteira(item, hoje));
    return <div aria-busy={consulta.isFetching}><ResumoDuplicatasTable duplicatas={linhas} paginaRemota={{
      pagina: dados.pagina, total: dados.totais.titulos ?? 0, aberto: centavos(dados.totais.saldo_aberto_centavos),
      recebido: centavos(dados.totais.recebido_centavos), ordem, direcao, selecionar,
      ordenar: (chave, sentido) => { setOrdem(chave); setDirecao(sentido); setPagina(0); setVersao(undefined); },
    }} /></div>;
  }
  const linhas: PedidoAberto[] = dados.itens.map(item => ({
    id: `${item.filial}:${item.codigo}`, codPedido: String(item.codigo), cliente: item.nome_cliente || item.cliente || '—',
    codCliente: item.cliente ?? '', empresa: FILIAIS[item.filial], data: item.documento,
    diasEmAberto: diasCorridos(hoje, item.documento), codVendInterno: item.vendedor, valor: centavos(item.valor),
  }));
  return <div aria-busy={consulta.isFetching}><PedidosAbertosTable pedidos={linhas} paginaRemota={{
    pagina: dados.pagina, total: dados.totais.pedidos_abertos ?? 0, valor: centavos(dados.totais.pedidos_centavos), busca, selecionar, buscar: setBusca,
  }} /></div>;
}
