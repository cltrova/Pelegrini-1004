import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { calcularCotacoesKpis, normalizarCotacao } from '../../utils/cotacoesComerciais';
import { getDiasUteisNoMes, getDiasUteisDecorridos } from '../../types/comercial';
import { getFeriadosComerciaisMeta } from '../../utils/feriadosComerciais';
import { vendedorForcaP1004, vendedorNaoComissionavel1004 } from '../../utils/vendedores1004';
import { consultar, dataLocal, type Painel } from '../operacional/expedicaoDados';

export type EmpresaTv = '1004' | '10041';
const filialFisica = (empresa: EmpresaTv) => empresa === '1004' ? '1' : '2';

export class TvFonteErro extends Error {
  constructor(readonly status: number) { super('Indicadores indisponíveis'); }
}

async function obter<T>(empresa: EmpresaTv, usuario: string, rota: string, filtros: Record<string, string>, signal: AbortSignal): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  if (session?.user.id !== usuario) throw new TvFonteErro(401);
  const response = await fetch(`${rota}?${new URLSearchParams({ ...filtros, cod_empresa_bi: empresa })}`, {
    cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  if (!response.ok) throw new TvFonteErro(response.status);
  return response.json();
}

function lista<T>(dados: unknown): T[] {
  const objeto = dados as Record<string, unknown> | null;
  const rows = [dados, objeto?.dados, objeto?.data, objeto?.items, objeto?.rows, objeto?.registros].find(Array.isArray);
  if (!rows) throw new TvFonteErro(503);
  return rows as T[];
}

const soma = (itens: number[]) => itens.reduce((total, item) => total + item, 0);

type Produtos = {
  indicadores: { clientes: number; pedidos: number; devolucoes_itens: number };
  serie_diaria: { dia: string; realizado: number }[];
  ajustes_receita: {
    cfop_6933: { codigo: string; valor: number }[];
    detalhes: { codigo: string; nome?: string; total: number; corrigido: number }[];
  };
};
type Comissao = { CodEmpresa_bi: string | number; Vendedor: number; NomeVendedor: string;
  FaturadoAteHoje: number; STVenda: number };
type Metas = { metas: Record<string, Record<string, number>>; nomes: Record<string, string> };

async function carregarComercial(empresa: EmpresaTv, usuario: string, hoje: string, inicio: string, signal: AbortSignal) {
  const mesChave = hoje.slice(0, 7);
  const [ano, mes, dia] = hoje.split('-').map(Number);
  const feriados = getFeriadosComerciaisMeta(empresa, ano, mes - 1);
  const uteis = getDiasUteisNoMes(ano, mes - 1, feriados);
  const decorridos = getDiasUteisDecorridos(ano, mes - 1, dia, feriados);
  const [produtos, comissoes, metas] = await Promise.all([
    obter<Produtos>(empresa, usuario, '/api/comercial/preparado/produtos', { painel: 'dashboard', inicio, fim: hoje, mes_grafico: mesChave }, signal),
    obter<Comissao[]>(empresa, usuario, '/api/comercial/preparado/produtos', { painel: 'tv-comissoes', inicio, fim: hoje }, signal),
    obter<Metas>(empresa, usuario, '/api/comercial/preparado/produtos', {
      painel: 'metas-vendedores', formato: 'nomes', inicio: mesChave, fim: mesChave,
    }, signal),
  ]);
  if (!Array.isArray(produtos.serie_diaria) || !produtos.indicadores ||
      !Array.isArray(comissoes) || comissoes.length >= 100 || comissoes.some(linha => String(linha.CodEmpresa_bi) !== empresa) ||
      !metas.metas || !metas.nomes) throw new TvFonteErro(503);

  const metasDoMes = metas.metas[mesChave] ?? {};
  const cfop = new Map(produtos.ajustes_receita?.cfop_6933?.map(r => [String(r.codigo), Number(r.valor)]));
  const detalhes = new Map(produtos.ajustes_receita?.detalhes?.map(r => [String(r.codigo), r]));
  const chevrolet = empresa === '10041';
  const oculto = chevrolet ? vendedorForcaP1004 : vendedorNaoComissionavel1004;
  const vendas = new Map(comissoes.flatMap(linha => {
    const codigo = String(linha.Vendedor);
    const nome = metas.nomes[codigo] || linha.NomeVendedor || ('Vendedor ' + codigo);
    if (oculto({ codigo, nome })) return [];
    const base = Number(linha.FaturadoAteHoje) + (chevrolet ? 0 : Number(linha.STVenda) - (cfop.get(codigo) ?? 0));
    const detalhe = detalhes.get(codigo);
    const valor = !chevrolet && detalhe && detalhe.corrigido > 0 && Math.abs(detalhe.total - base - detalhe.corrigido) < 0.02
      ? detalhe.total : base;
    if (!Number.isFinite(valor)) throw new TvFonteErro(503);
    return [[codigo, { nome, valor }] as const];
  }));
  const complemento = detalhes.get('59');
  if (chevrolet && !vendas.has('59') && complemento && Number.isFinite(complemento.total) && Math.abs(complemento.total) > .009) {
    vendas.set('59', { nome: complemento.nome ?? metas.nomes["59"] ?? "59", valor: complemento.total });
  }
  const metasValidas = Object.entries(metasDoMes).filter(([codigo, centavos]) =>
    centavos > 0 && !oculto({ codigo, nome: metas.nomes[codigo] ?? vendas.get(codigo)?.nome }));
  const meta = soma(metasValidas.map(([, centavos]) => centavos / 100));
  const porDia = new Map<string, number>();
  for (const ponto of produtos.serie_diaria) porDia.set(ponto.dia, (porDia.get(ponto.dia) ?? 0) + Number(ponto.realizado));
  const realizado = soma([...vendas.values()].map(linha => linha.valor));
  const metaPorVendedor = new Map(metasValidas);
  const ranking = [...new Set([...vendas.keys(), ...metaPorVendedor.keys()])].map(codigo => ({
    codigo, nome: vendas.get(codigo)?.nome ?? metas.nomes[codigo] ?? ('Vendedor ' + codigo),
    valor: vendas.get(codigo)?.valor ?? 0, meta: (metaPorVendedor.get(codigo) ?? 0) / 100,
  })).sort((a, b) => b.valor - a.valor || a.nome.localeCompare(b.nome, 'pt-BR'));
  return {
    realizado, meta, ranking, projecao: decorridos ? realizado * uteis / decorridos : null,
    diasRestantes: Math.max(0, uteis - decorridos), pedidos: produtos.indicadores.pedidos,
    clientes: produtos.indicadores.clientes, devolucoes: produtos.indicadores.devolucoes_itens,
    serie: [...porDia].sort(([a], [b]) => a.localeCompare(b)),
  };
}

async function carregarCotacoes(empresa: EmpresaTv, usuario: string, hoje: string, inicioMes: string, signal: AbortSignal) {
  const [resultadoAbertas, resultadoPerdas] = await Promise.allSettled([
    obter<unknown>(empresa, usuario, '/api/comercial/preparado/cotacoes-abertas', { data_ini: inicioMes, data_fim: hoje }, signal)
      .then(dados => lista<Record<string, unknown>>(dados).map(row => normalizarCotacao(row, 'abertas', new Date()))),
    obter<{ quantidade: number; valor_total: number; cod_empresa_bi: number }>(empresa, usuario,
      '/api/comercial/preparado/produtos', { painel: 'tv-perdas', inicio: inicioMes, fim: hoje }, signal),
  ]);
  const abertas = resultadoAbertas.status === 'fulfilled'
    ? calcularCotacoesKpis(resultadoAbertas.value.filter(c => empresa === '1004' || !vendedorForcaP1004({ codigo: c.codVendedor, nome: c.nomeVendedor })), new Map()) : undefined;
  const perda = resultadoPerdas.status === 'fulfilled' ? resultadoPerdas.value : undefined;
  const perdidas = String(perda?.cod_empresa_bi) === empresa && Number.isFinite(perda?.quantidade)
    && Number.isFinite(perda?.valor_total) ? perda : undefined;
  if (!abertas && !perdidas) throw new TvFonteErro(503);
  return {
    abertas: abertas?.quantidade, valorAberto: abertas?.valorTotal,
    perdidas: perdidas?.quantidade, valorPerdido: perdidas?.valor_total,
  };
}

async function carregarCarteira(empresa: EmpresaTv, usuario: string, hoje: string, inicioMes: string, signal: AbortSignal) {
  const ano = Number(hoje.slice(0, 4));
  const mes = Number(hoje.slice(5, 7)) - 1;
  const ler = async (inicio: string) => {
    const dados = await obter<Produtos>(empresa, usuario, '/api/comercial/preparado/produtos',
      { painel: 'dashboard', movimento: '2', inicio, fim: hoje }, signal);
    const clientes = dados.indicadores?.clientes;
    if (!Number.isSafeInteger(clientes) || clientes < 0) throw new TvFonteErro(503);
    return clientes;
  };
  const [compradores, trimestre, semestre] = await Promise.all([
    ler(inicioMes),
    ler(dataLocal.format(new Date(Date.UTC(ano, mes - 2, 1, 12)))),
    ler(dataLocal.format(new Date(Date.UTC(ano, mes - 5, 1, 12)))),
  ]);
  if (compradores > trimestre || trimestre > semestre) throw new TvFonteErro(503);
  return { compradores, trimestre, semestre, semCompra: semestre - trimestre };
}

async function carregarEstoque(empresa: EmpresaTv, usuario: string, signal: AbortSignal) {
  const dados = await obter<{
    cod_empresa_bi: number; cod_empresas: number[];
    summary: { out: number; low: number; critical: number; excess: number; idleCapital: number; totalValue: number };
  }>(empresa, usuario, '/api/operacional/preparado/estoque', { cod_empresa: filialFisica(empresa), periodo_meses: '3' }, signal);
  const d = dados.summary;
  if (String(dados.cod_empresa_bi) !== empresa || dados.cod_empresas?.join(',') !== filialFisica(empresa) ||
      !d || ![d.out, d.low, d.critical, d.excess, d.idleCapital, d.totalValue].every(Number.isFinite)) throw new TvFonteErro(503);
  return d;
}

async function carregarFinanceiro(empresa: EmpresaTv, usuario: string, signal: AbortSignal) {
  const dados = await obter<{ cod_empresa_bi: string; filiais: number[]; diagnostico?: {
    kpis: { totalAberto: number; totalVencido: number; qtdDuplicatasAbertas: number };
    alertas: { tipo: string; valor: number }[];
    aging: { label: string; valor: number }[];
  } }>(empresa, usuario, '/api/financeiro/preparado/resumo', { cod_empresa: filialFisica(empresa), visao: 'diagnostico', limit: '1' }, signal);
  const d = dados.diagnostico;
  if (String(dados.cod_empresa_bi) !== empresa || dados.filiais?.join(',') !== filialFisica(empresa) || !d ||
    ![d.kpis?.totalAberto, d.kpis?.totalVencido, d.kpis?.qtdDuplicatasAbertas].every(Number.isFinite) ||
    !Array.isArray(d.alertas) || !Array.isArray(d.aging)) throw new TvFonteErro(503);
  return { ...d.kpis, venceHoje: d.alertas.find(a => a.tipo === 'VENCIMENTO_HOJE')?.valor ?? 0, aging: d.aging };
}

export type EstadoVendasTv = { uf: string; faturamento: number; pedidos: number };

async function carregarGeografia(empresa: EmpresaTv, usuario: string, inicio: string, fim: string, signal: AbortSignal) {
  const d = await obter<{ cod_empresa_bi: number; inicio: string; fim: string; estados: EstadoVendasTv[] }>(
    empresa, usuario, '/api/comercial/preparado/produtos', { painel: 'tv-geografia', inicio, fim }, signal);
  if (String(d.cod_empresa_bi) !== empresa || d.inicio !== inicio || d.fim !== fim ||
      !Array.isArray(d.estados) || d.estados.length > 5 || d.estados.some(e =>
        !/^[A-Z]{2}$/.test(e.uf) || !Number.isFinite(e.faturamento) || e.faturamento <= 0 ||
        !Number.isSafeInteger(e.pedidos) || e.pedidos < 0)) throw new TvFonteErro(503);
  return d.estados;
}

export function useTvDisplayDados(empresa: EmpresaTv, usuario: string | undefined, hoje: string, ativo: string, operacional: boolean, financeiro: boolean) {
  const inicioMes = hoje.slice(0, 7) + '-01';
  const opcoes = { staleTime: 55_000, retry: false, refetchInterval: 120_000, refetchOnWindowFocus: false } as const;
  const comercial = useQuery({
    ...opcoes, staleTime: 120_000, queryKey: ['tv-comercial', empresa, usuario, hoje],
    enabled: !!usuario && (ativo === 'comercial' || ativo === 'metas' || ativo === 'podio' || ativo === 'ranking'),
    queryFn: ({ signal }) => carregarComercial(empresa, usuario!, hoje, inicioMes, signal),
  });
  const cotacoes = useQuery({
    ...opcoes, queryKey: ['tv-cotacoes', empresa, usuario, hoje], enabled: !!usuario && ativo === 'cotacoes',
    queryFn: ({ signal }) => carregarCotacoes(empresa, usuario!, hoje, inicioMes, signal),
  });
  const carteira = useQuery({
    ...opcoes, queryKey: ['tv-carteira', empresa, usuario, hoje], enabled: !!usuario && ativo === 'carteira',
    queryFn: ({ signal }) => carregarCarteira(empresa, usuario!, hoje, inicioMes, signal),
  });
  const estoque = useQuery({
    ...opcoes, queryKey: ['tv-estoque', empresa, usuario], enabled: !!usuario && operacional && ativo === 'estoque',
    queryFn: ({ signal }) => carregarEstoque(empresa, usuario!, signal),
  });
  const geografia = useQuery({
    ...opcoes, staleTime: 120_000, queryKey: ['tv-geografia', empresa, usuario, hoje],
    enabled: !!usuario && (ativo === 'estoque' || ativo === 'geografia'),
    queryFn: ({ signal }) => carregarGeografia(empresa, usuario!, inicioMes, hoje, signal),
  });
  const expedicao = useQuery({
    ...opcoes, queryKey: ['expedicao-periodo', usuario, empresa, hoje, hoje],
    enabled: !!usuario && operacional && ativo === 'expedicao',
    queryFn: ({ signal }) => consultar<Painel>(empresa, usuario!, signal, { inicio: hoje, fim: hoje }),
  });
  const resumo = useQuery({
    ...opcoes, queryKey: ['tv-financeiro', empresa, usuario], enabled: !!usuario && financeiro && ativo === 'financeiro',
    queryFn: ({ signal }) => carregarFinanceiro(empresa, usuario!, signal),
  });
  return { comercial, cotacoes, carteira, estoque, geografia, expedicao, financeiro: resumo };
}
