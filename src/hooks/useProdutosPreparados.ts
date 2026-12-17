import { useEffect, useState } from 'react';
import { queryOptions, useQuery, type QueryClient } from '@tanstack/react-query';
import { getDefaultFilters } from '@/components/comercial/comercialFiltersLogic';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import type { ComercialFilters } from '@/types/comercial';
import type { CategoriaAgg, MarcaAgg, ProdutoItem, ProdutoSemGiro, ResumoVendaLinha, TopProdutoAgg } from '@/types/comercialProdutos';
import { getFiltroVendedoresChevrolet10041 } from '@/utils/vendedores1004';

const rota = '/api/comercial/preparado/produtos';
const limiteIdade = 60_000;
const limiteIdadePainelProdutos = 600_000;
export const tamanhoPaginaProdutos = 50;

export type ProdutoDetalhesPreparados = {
  receita: number;
  custo: number;
  lucro: number;
  margem: number;
  pedidos: number;
  topClientes: { nome: string; receita: number; pedidos: number }[];
  evolucaoMensal: { mes: string; valor: number }[];
  ultimasNFs: ResumoVendaLinha[];
};

type VisaoGeral = {
  porMarca: MarcaAgg[];
  totalMarcas: number;
  totalSkus: number;
  totalSkusVisiveis: number;
  semGiro: number;
  encontrouDados: boolean;
};

export type RankingPreparado = {
  produtos: TopProdutoAgg[];
  total: number;
  somaReceita: number;
  somaQuantidade: number;
};

type Abas = {
  marcas: VisaoGeral;
  top: RankingPreparado;
  categoria: { categorias: CategoriaAgg[] };
  'sem-giro': { produtos: ProdutoSemGiro[]; total: number };
  resumo: { linhas: ResumoVendaLinha[]; total: number };
  produto: ProdutoDetalhesPreparados;
  filtros: { anos: string[]; vendedores: { codigo: string; nome: string }[] };
};

type Resposta<T> = T & { versao: string; origem: string };
export type AbaProdutos = 'marcas' | 'top' | 'categoria' | 'sem-giro' | 'resumo';

class ConsultaProdutosErro extends Error {
  constructor(readonly status: number) {
    super('Não foi possível obter uma leitura atual dos produtos.');
  }
}

export function dadosProdutosAtuais(origem: string, agora = Date.now(), idadeMaxima = limiteIdade) {
  const idade = agora - Date.parse(origem);
  return Number.isFinite(idade) && idade >= 0 && idade < idadeMaxima;
}

async function carregar<T>(url: string, usuario: string, signal: AbortSignal, idadeMaxima = limiteIdade): Promise<Resposta<T>> {
  const { data: { session } } = await supabase.auth.getSession();
  if (session?.user.id !== usuario) throw new ConsultaProdutosErro(401);
  const response = await fetch(url, {
    cache: 'no-store',
    headers: { Accept: 'application/json', Authorization: `Bearer ${session.access_token}` },
    signal,
  });
  if (!response.ok) throw new ConsultaProdutosErro(response.status);
  const dados = await response.json() as Resposta<T>;
  const origem = response.headers.get('X-Data-As-Of');
  if (origem !== dados.origem || response.headers.get('X-Data-Version') !== dados.versao ||
    !dadosProdutosAtuais(dados.origem, Date.now(), idadeMaxima)) throw new ConsultaProdutosErro(503);
  return dados;
}

function paramsDaConsulta(empresa: string | undefined, filtros: ComercialFilters) {
  const params = new URLSearchParams(empresa ? { cod_empresa_bi: empresa } : undefined);
  if (filtros.periodo?.inicio) params.set('inicio', filtros.periodo.inicio);
  if (filtros.periodo?.fim) params.set('fim', filtros.periodo.fim);
  if (filtros.tipo === 'DEVOLUCAO') params.set('movimento', '1');
  if (filtros.tipo === 'PEDIDO') params.set('movimento', '2');
  const selecionados = (filtros.vendedores?.length ? filtros.vendedores : filtros.vendedor ? [filtros.vendedor] : [])
    .map(String).filter(Boolean);
  const vendedores = empresa === '10041' ? getFiltroVendedoresChevrolet10041(selecionados, empresa) : selecionados;
  if (vendedores?.length) params.set('vendedores', JSON.stringify(vendedores));
  return params;
}

export type ReceitaLinha = Partial<ProdutoItem> & Pick<ProdutoItem, 'id' | 'tipo' | 'descricao'>;

export type PontoDiarioDashboard = { dia: string; codigo: string | null; nome: string | null; realizado: number; itens?: number };
export type AjustesReceitaPelegrini = {
  cfop_6933: { codigo: string; valor: number }[];
  detalhes: { codigo: string; nome: string; total: number; devolucoes: number; qtdFat: number; corrigido: number }[];
};
export type VendedorReceitaPreparado = { codigo: string; nome?: string | null; pedidos: number; devolucoes: number };

export type DetalheVendedorPreparado = {
  qtdPedidos: number;
  qtdDevolucoes: number;
  qtdClientes: number;
  diasAtivos: number;
  totalDevolucoes: number;
  topClientes: { nome: string; uf?: string; valor: number; pedidos: number }[];
  topUFs: { uf: string; valor: number }[];
  melhorDia: [string, number] | null;
};

export function useDetalheVendedorPreparado(empresa: '1004' | '10041' | undefined,
  filtros: ComercialFilters | undefined, codigo: string | undefined) {
  const { user } = useAuth();
  const params = paramsDaConsulta(empresa, filtros ?? {});
  params.set('painel', 'dashboard-vendedor');
  if (codigo) params.set('codigo', codigo);
  if (filtros?.cliente != null) params.set('cliente', String(filtros.cliente));
  const consulta = params.toString();
  return useQuery({
    queryKey: ['dashboard-detalhe-vendedor', user?.id, consulta],
    queryFn: ({ signal }) => carregar<DetalheVendedorPreparado>(`${rota}?${consulta}`, user!.id, signal),
    enabled: !!empresa && !!user && !!codigo,
    staleTime: 5_000,
    refetchInterval: 30_000,
    retry: false,
  });
}

type DashboardProdutos = {
  indicadores: { itens: number; clientes: number; pedidos: number };
  serie_diaria: PontoDiarioDashboard[];
  ajustes_receita: AjustesReceitaPelegrini;
  vendedores?: { codigo: string | null; nome: string | null }[];
  vendedores_receita: VendedorReceitaPreparado[];
};

export function useDashboardProdutosPreparados(empresa: '1004' | '10041' | undefined,
  filtros: ComercialFilters | undefined, mes?: string, detalhes = false) {
  const { user } = useAuth();
  const params = paramsDaConsulta(empresa, filtros ?? {});
  params.set('painel', detalhes ? 'dashboard-detalhes' : 'dashboard');
  if (mes) params.set('mes_grafico', mes);
  if (filtros?.cliente != null) params.set('cliente', String(filtros.cliente));
  const consulta = params.toString();
  const habilitado = !!empresa && !!user && !!filtros?.periodo?.inicio && !!filtros.periodo.fim;
  return useQuery({
    queryKey: ['dashboard-produtos-preparados', user?.id, consulta],
    queryFn: async ({ signal }) => {
      const painel = await carregar<DashboardProdutos>(`${rota}?${consulta}`, user!.id, signal);
      if (!painel.indicadores || !Array.isArray(painel.serie_diaria) ||
        (detalhes && !painel.serie_diaria.every(ponto => Number.isSafeInteger(ponto.itens) && (ponto.itens ?? 0) > 0)) ||
        !Array.isArray(painel.ajustes_receita?.cfop_6933) || !Array.isArray(painel.ajustes_receita?.detalhes) ||
        !Array.isArray(painel.vendedores_receita) || !painel.vendedores_receita.every(linha =>
          typeof linha.codigo === 'string' && Number.isSafeInteger(linha.pedidos) && Number.isFinite(linha.devolucoes)) ||
        ![painel.indicadores.itens, painel.indicadores.clientes, painel.indicadores.pedidos].every(Number.isSafeInteger)) {
        throw new ConsultaProdutosErro(503);
      }
      return painel;
    },
    enabled: habilitado,
    staleTime: 5_000,
    refetchInterval: 30_000,
    retry: false,
  });
}

type ReceitaPagina = {
  linhas: ReceitaLinha[];
  total: number;
  todos: number;
  pedidos: number;
  devolucoes: number;
  receita: number;
};

export function paramsReceitaPreparada(empresa: '1004' | '10041', filtros: ComercialFilters | undefined) {
  const params = paramsDaConsulta(empresa, filtros ?? {});
  const tipoBase = params.get('movimento');
  if (tipoBase) {
    params.set('tipo_base', tipoBase);
    params.delete('movimento');
  }
  if (filtros?.cliente != null) params.set('cliente', String(filtros.cliente));
  params.set('painel', 'receita');
  return params.toString();
}

export async function carregarReceitaPreparada(consulta: string, signal: AbortSignal) {
  const { data: { session } } = await supabase.auth.getSession();
  const usuario = session?.user.id;
  if (!usuario) throw new ConsultaProdutosErro(401);
  const pagina = await carregar<ReceitaPagina>(`${rota}?${consulta}`, usuario, signal);
  if (!Number.isSafeInteger(pagina.total) || pagina.total < 0 || !Array.isArray(pagina.linhas)) {
    throw new ConsultaProdutosErro(503);
  }
  return { ...pagina, usuario, receita: Number(pagina.receita),
    linhas: pagina.linhas.map(linha => ({ ...linha, valor_total: Number(linha.valor_total ?? 0) })) };
}

export async function exportarReceitaPreparada(consulta: string, versao: string, usuario: string, cancelamento: AbortSignal) {
  const signal = AbortSignal.any([cancelamento, AbortSignal.timeout(10 * 60_000)]);
  const requisitar = async (params: URLSearchParams, method = 'GET') => {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user.id !== usuario) throw new ConsultaProdutosErro(401);
    const response = await fetch(`${rota}?${params}`, {
      method, cache: 'no-store', headers: { Authorization: `Bearer ${session.access_token}` }, signal,
    });
    if (!response.ok) throw new ConsultaProdutosErro(response.status);
    return response;
  };
  const filtros = new URLSearchParams(consulta);
  filtros.set('versao', versao);
  filtros.set('exportacao', 'iniciar');
  const primeira = await requisitar(filtros, 'POST');
  const tarefa = await primeira.json() as { id?: string; estado?: string };
  const empresa = filtros.get('cod_empresa_bi');
  if (!tarefa.id || !empresa) throw new ConsultaProdutosErro(503);
  const consultaTarefa = new URLSearchParams({ cod_empresa_bi: empresa, exportacao: tarefa.id });
  let estado = tarefa.estado;
  while (estado === 'gerando') {
    await new Promise(resolve => setTimeout(resolve, 2500));
    const resposta = await requisitar(consultaTarefa);
    estado = (await resposta.json()).estado;
  }
  if (estado !== 'pronta') throw new ConsultaProdutosErro(estado === 'versao_alterada' ? 409 : 503);
  consultaTarefa.set('baixar', '1');
  const download = await requisitar(consultaTarefa);
  if (download.headers.get('Content-Type') !== 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    throw new ConsultaProdutosErro(503);
  }
  return download.blob();
}

function consultaVisao(usuario: string | undefined, consulta: string) {
  return queryOptions({
    queryKey: ['produtos-preparados', usuario, consulta, 'marcas'],
    queryFn: ({ signal }) => carregar<Abas['marcas']>(`${rota}?${consulta}&painel=marcas`, usuario!, signal, limiteIdadePainelProdutos),
    staleTime: 5_000,
    retry: false,
  });
}

export function anteciparProdutosPreparados(client: QueryClient, usuario: string, filial: string | null) {
  if (filial !== 'transmissao' && filial !== 'chevrolet') return;
  if (filial === 'chevrolet' && import.meta.env.VITE_PRODUTOS_PREPARADOS_CCH === 'false') return;
  const empresa = filial === 'transmissao' ? '1004' : '10041';
  void client.prefetchQuery(consultaVisao(usuario, paramsDaConsulta(empresa, getDefaultFilters()).toString()));
}

type Parametros = {
  empresa?: string;
  filtros: ComercialFilters;
  aba: AbaProdutos;
  busca: string;
  marca: string | null;
  tipo: 'receitas' | 'devolucoes';
  pagina: number;
  abrirFiltros: boolean;
  codigoDetalhe: string | null;
  paginaRanking: number;
  buscaRanking: string;
};

export function useFiltrosProdutosPreparados(empresa: string | undefined,
  usuario: string | undefined, habilitar: boolean, versao?: string, idadeMaxima = limiteIdade) {
  return useQuery({
    queryKey: ['produtos-preparados-filtros', usuario, empresa, versao, idadeMaxima],
    queryFn: ({ signal }) => carregar<Abas['filtros']>(
      `${rota}?cod_empresa_bi=${empresa}&painel=filtros`, usuario!, signal, idadeMaxima),
    enabled: !!empresa && !!usuario && habilitar,
    retry: false,
    refetchInterval: 20_000,
  });
}

export function useProdutosPreparados({ empresa, filtros, aba, busca, marca, tipo, pagina, abrirFiltros,
  codigoDetalhe, paginaRanking, buscaRanking }: Parametros) {
  const { user } = useAuth();
  const usuario = user?.id;
  const enabled = !!empresa && !!usuario;
  const [buscaAdiada, setBuscaAdiada] = useState(busca);
  const [buscaRankingAdiada, setBuscaRankingAdiada] = useState(buscaRanking);
  useEffect(() => {
    const timer = window.setTimeout(() => setBuscaAdiada(busca), 200);
    return () => window.clearTimeout(timer);
  }, [busca]);
  useEffect(() => {
    const timer = window.setTimeout(() => setBuscaRankingAdiada(buscaRanking), 200);
    return () => window.clearTimeout(timer);
  }, [buscaRanking]);

  const params = paramsDaConsulta(empresa, filtros);
  const base = params.toString();
  if (buscaAdiada.trim()) params.set('busca', buscaAdiada.trim().slice(0, 160));
  if (marca) params.set('marca', marca);
  const consulta = params.toString();

  const overview = useQuery({
    ...consultaVisao(usuario, consulta),
    enabled,
    refetchInterval: 20_000,
  });
  const versao = overview.data?.versao;
  const activeParams = new URLSearchParams(consulta);
  if (versao) activeParams.set('versao', versao);
  if (aba === 'resumo' || aba === 'top') {
    activeParams.set('limit', String(tamanhoPaginaProdutos));
    activeParams.set('offset', String((aba === 'top' ? paginaRanking : pagina) * tamanhoPaginaProdutos));
    if (aba === 'resumo') activeParams.set('tipo', tipo === 'devolucoes' ? '1' : '2');
    else if (buscaRankingAdiada.trim()) activeParams.set('busca_top', buscaRankingAdiada.trim().slice(0, 160));
  }
  const tab = useQuery({
    queryKey: ['produtos-preparados', usuario, activeParams.toString(), aba],
    queryFn: ({ signal }) => carregar<Abas[Exclude<AbaProdutos, 'marcas'>]>(
      `${rota}?${activeParams}&painel=${aba}`, usuario!, signal, limiteIdadePainelProdutos),
    enabled: enabled && !!versao && aba !== 'marcas',
    retry: false,
    refetchInterval: 20_000,
  });
  const opcoes = useFiltrosProdutosPreparados(empresa, usuario, abrirFiltros, versao, limiteIdadePainelProdutos);
  const detalhesParams = new URLSearchParams(base);
  if (versao) detalhesParams.set('versao', versao);
  if (codigoDetalhe) detalhesParams.set('codigo', codigoDetalhe);
  const detalhe = useQuery({
    queryKey: ['produtos-preparados-detalhe', usuario, detalhesParams.toString()],
    queryFn: ({ signal }) => carregar<Abas['produto']>(`${rota}?${detalhesParams}&painel=produto`, usuario!, signal, limiteIdadePainelProdutos),
    enabled: enabled && !!versao && aba === 'top' && !!codigoDetalhe,
    retry: false,
    refetchInterval: 20_000,
  });

  // Expire each visible response even if refreshing fails or the user leaves the tab open.
  const [, relogio] = useState(0);
  const origens = [overview.data?.origem, tab.data?.origem, opcoes.data?.origem, detalhe.data?.origem];
  const agora = Date.now();
  const proximoVencimento = Math.min(...origens.filter((x): x is string => !!x && dadosProdutosAtuais(x, agora, limiteIdadePainelProdutos))
    .map((x) => Date.parse(x) + limiteIdadePainelProdutos));
  useEffect(() => {
    const atualizar = () => relogio((x) => x + 1);
    const timeout = Number.isFinite(proximoVencimento)
      ? window.setTimeout(atualizar, Math.max(0, proximoVencimento - Date.now())) : undefined;
    document.addEventListener('visibilitychange', atualizar);
    return () => {
      window.clearTimeout(timeout);
      document.removeEventListener('visibilitychange', atualizar);
    };
  }, [proximoVencimento]);
  useEffect(() => {
    if (tab.error instanceof ConsultaProdutosErro && tab.error.status === 409 ||
        detalhe.error instanceof ConsultaProdutosErro && detalhe.error.status === 409) void overview.refetch();
  }, [tab.error, detalhe.error, overview.refetch]);
  const atual = <T,>(value: Resposta<T> | undefined, erro: Error | null) => enabled && value
    && !(erro instanceof ConsultaProdutosErro && [401, 403, 409].includes(erro.status))
    && dadosProdutosAtuais(value.origem, agora, limiteIdadePainelProdutos)
    ? value : undefined;
  const visao = atual(overview.data, overview.error);

  return {
    visao,
    tab: atual(tab.data, tab.error),
    opcoes: atual(opcoes.data, opcoes.error),
    detalhe: atual(detalhe.data, detalhe.error),
    carregando: overview.isPending || overview.isFetching || buscaAdiada !== busca,
    erro: overview.error ?? (overview.data && !visao ? new ConsultaProdutosErro(503) : null),
    erroAba: tab.error,
    erroDetalhe: detalhe.error,
    erroFiltros: opcoes.error,
    atualizar: () => void Promise.all([
      overview.refetch(),
      ...(aba !== 'marcas' ? [tab.refetch()] : []),
      ...(abrirFiltros ? [opcoes.refetch()] : []),
    ]),
  };
}
