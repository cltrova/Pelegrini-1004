import { useMemo, useState, useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useComercialData } from '@/hooks/useComercialData';
import { useMetasDiariasPreparadas } from '@/hooks/useMetasDiariasPreparadas';
import type { FilialDashboardPedidos } from '@/hooks/useDashboardPedidosPreparados';
import { getFiltroVendedoresChevrolet10041 } from '@/utils/vendedores1004';
import { useComercialProdutos } from '@/hooks/useComercialProdutos';
import { dadosProdutosAtuais, useDashboardProdutosPreparados } from '@/hooks/useProdutosPreparados';

import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { LoadingState } from '@/components/common/LoadingState';
import { VendedorMetaDiariaCard } from '@/components/comercial/VendedorMetaDiariaCard';
import { AlertTriangle, BarChart3, Calendar, CheckCircle2, DollarSign, RefreshCw, Target, TrendingDown, TrendingUp } from 'lucide-react';
import { getDiasUteisNoMes, getDiasUteisDecorridos } from '@/types/comercial';
import type { VendedorMetaDiaria, ComercialFilters as ComercialFiltersType } from '@/types/comercial';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CollapsibleFilterBar } from '@/components/common/CollapsibleFilterBar';
import { EnterpriseComercialFilters } from '@/components/comercial/EnterpriseComercialFilters';
import { EnterpriseBadge } from '@/components/enterprise/EnterpriseBadge';
import { ComercialDataViewport, type ComercialMetric } from '@/components/comercial/compact';
import { DashboardMeter, getTeamGoalStatus } from '@/components/comercial/DashboardOverviewManagement';
import { 
  ComercialFilters, 
  getDefaultFiltersForEmpresa, 
  getComercialFiltersSummary, 
  countActiveFilters 
} from '@/components/comercial/ComercialFilters';
import { AnaliseDiariaLayout } from '@/components/comercial/AnaliseDiariaLayout';
import { formatCurrency, formatPercent } from '@/utils/formatters';
import { getFeriadosComerciaisMeta } from '@/utils/feriadosComerciais';
import { cn } from '@/lib/utils';

// Metas fixas de fallback para empresas que não possuem MetaVendedor no JSON
const METAS_VENDEDORES: Record<string | number, number> = {
  // Códigos de demonstração (fallback)
  5: 300000,
  6: 290000,
  7: 280000,
  8: 220000,
  9: 200000,
  10: 230000,
  11: 220000,
  12: 200000,
};

// Meta padrão para vendedores sem meta definida
const META_PADRAO = 0;

const META_STATUS = {
  atingida: { label: 'Acima da meta', tone: 'positive' },
  proxima: { label: 'Próximo da meta', tone: 'warning' },
  abaixo: { label: 'Abaixo da meta', tone: 'negative' },
} as const;

// Anos disponíveis para seleção
const ANOS_DISPONIVEIS = ['2023', '2024', '2025', '2026'];

export default function MetasDiariasPage({
  dashboardFilterTarget,
  compactDashboard = dashboardFilterTarget !== undefined,
}: { dashboardFilterTarget?: HTMLElement | null; compactDashboard?: boolean } = {}) {
  const { empresa, codEmpresaAtiva, isLoading: isLoadingEmpresa, isMaster, isGerencial, usuarioId } = useEmpresaAtiva();
  const { filialAtiva } = useFilialSelecionada();
  const [initialized, setInitialized] = useState(false);
  
  // Filtros - estado pendente e aplicado (undefined até periodoDisponivel chegar,
  // mantendo a mesma queryKey inicial das demais páginas do Comercial e evitando flicker)
  const [pendingFilters, setPendingFilters] = useState<ComercialFiltersType | undefined>(undefined);
  const [appliedFilters, setAppliedFilters] = useState<ComercialFiltersType | undefined>(undefined);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const resolvedScopeRef = useRef<string | null>(null);
  
  const companyKey = String(codEmpresaAtiva ?? '').trim();
  const isPelegrini = companyKey === '1004' || companyKey === '10041';
  const filtrosConsulta = appliedFilters ?? (isPelegrini ? getDefaultFiltersForEmpresa(codEmpresaAtiva) : undefined);
  const escopo: FilialDashboardPedidos | undefined = isPelegrini && filialAtiva === 'chevrolet'
    ? { empresa: '10041', filial: 2 }
    : companyKey === '1004' && filialAtiva === 'transmissao' ? { empresa: '1004', filial: 1 } : undefined;
  const flag = import.meta.env.VITE_METAS_DIARIAS_PREPARADAS;
  const usarMetasPreparadas = !!escopo && !!usuarioId && (isMaster || isGerencial) &&
    (flag === 'true' || flag === escopo.empresa) && !!filtrosConsulta?.periodo &&
    !filtrosConsulta.cliente && !filtrosConsulta.uf && !filtrosConsulta.incluirTodasFiliais1004;
  const selecao = filtrosConsulta?.vendedores?.length ? filtrosConsulta.vendedores :
    filtrosConsulta?.vendedor ? [filtrosConsulta.vendedor] : [];
  const vendedoresSelecionados = getFiltroVendedoresChevrolet10041(selecao, escopo?.empresa, filialAtiva) ?? [];
  const metas = useMetasDiariasPreparadas(usarMetasPreparadas ? escopo : undefined, usuarioId,
    filtrosConsulta?.periodo, vendedoresSelecionados);
  const comercial = useComercialData(filtrosConsulta, {
    consultarDevolucoes: !isPelegrini, ...(usarMetasPreparadas ? { enabled: false } : {}),
  });
  const { pedidos } = comercial;
  const { isLoading, isFetching, error } = usarMetasPreparadas ? metas : comercial;
  const vendedoresPerformance = usarMetasPreparadas ? metas.data?.vendedores ?? [] : comercial.vendedoresPerformance;
  const vendedoresDisponiveis = usarMetasPreparadas ? metas.data?.vendedoresDisponiveis ?? [] : comercial.vendedoresDisponiveis;
  const periodoDisponivel = usarMetasPreparadas ? metas.data?.periodoDisponivel : comercial.periodoDisponivel;
  const branchKey = String(filialAtiva ?? '').trim() || 'sem-filial';
  const dataScopeKey = companyKey ? `${companyKey}:${branchKey}` : '';

  // 1004 (Pelegrini): M.REAL precisa vir da MESMA fonte do card "Receita".
  const isEmpresa1004 = String(codEmpresaAtiva ?? '') === '1004';
  const empresaReceita = usarMetasPreparadas && isEmpresa1004 ? escopo.empresa : undefined;
  const indicadoresReceita = useDashboardProdutosPreparados(empresaReceita, filtrosConsulta);
  const painelReceita = indicadoresReceita.data && dadosProdutosAtuais(indicadoresReceita.data.origem)
    ? indicadoresReceita.data : undefined;
  const {
    receitaPorVendedor1004: receita1004PorVendedor,
    isLoading: isLoadingProdutos,
    isFetching: isFetchingProdutos,
    error: produtosError,
  } = useComercialProdutos(filtrosConsulta, {
    enabled: !isPelegrini || isEmpresa1004,
    produtosPreparados: !!empresaReceita,
    ajustesReceita: painelReceita?.ajustes_receita,
    vendedoresReceitaPreparados: painelReceita?.vendedores_receita,
    aguardarDadosPreparados: !!empresaReceita && !painelReceita && !indicadoresReceita.error,
  });
  const companyDataError = error || (isEmpresa1004 ? produtosError : null);
  const isCompanyDataPending = isLoading
    || isFetching
    || (isEmpresa1004 && (isLoadingProdutos || isFetchingProdutos));
  if (!isLoadingEmpresa && companyKey && !isCompanyDataPending && !companyDataError) {
    resolvedScopeRef.current = dataScopeKey;
  }
  const hasResolvedCompanyData = resolvedScopeRef.current === dataScopeKey && dataScopeKey !== '';
  const blockingCompanyDataError = hasResolvedCompanyData ? null : companyDataError;


  // Inicializar filtros padrão mesmo quando periodoDisponivel vier nulo
  useEffect(() => {
    if (!initialized && !isLoadingEmpresa && !isLoading && !isFetching) {
      const filtrosInteligentes = getDefaultFiltersForEmpresa(codEmpresaAtiva, periodoDisponivel);
      setPendingFilters(filtrosInteligentes);
      setAppliedFilters(filtrosInteligentes);
      setInitialized(true);
    }
  }, [periodoDisponivel, isLoading, isFetching, isLoadingEmpresa, initialized, codEmpresaAtiva]);

  // Verificar se há mudanças pendentes
  const hasChanges = JSON.stringify(pendingFilters) !== JSON.stringify(appliedFilters);

  // Aplicar filtros
  const handleBuscar = useCallback(() => {
    setAppliedFilters(pendingFilters);
    setFiltersOpen(false);
  }, [pendingFilters]);

  // Limpar filtros
  const handleClearFilters = useCallback(() => {
    const defaults = getDefaultFiltersForEmpresa(codEmpresaAtiva, periodoDisponivel);
    setPendingFilters(defaults);
    setAppliedFilters(defaults);
  }, [periodoDisponivel, codEmpresaAtiva]);

  const hoje = new Date();
  // Usa o último período disponível no JSON (fallback: mês atual do sistema)
  const anoRef = periodoDisponivel?.ultimoAno ? parseInt(periodoDisponivel.ultimoAno, 10) : hoje.getFullYear();
  const mesRef = periodoDisponivel?.ultimoMes ? parseInt(periodoDisponivel.ultimoMes, 10) - 1 : hoje.getMonth();
  const anoAtual = anoRef;
  const mesAtual = mesRef;
  // Se o mês de referência é o mês corrente do sistema, usa o dia de hoje;
  // se for mês passado (JSON defasado), considera o mês inteiro como decorrido.
  const isMesCorrente = anoRef === hoje.getFullYear() && mesRef === hoje.getMonth();
  // Usar a última data EFETIVAMENTE faturada no JSON como referência de "dia atual"
  // para evitar que o denominador (dias úteis decorridos) avance enquanto o numerador
  // (M.Real) ainda não foi atualizado pelo ERP.
  let diaAtual: number;
  if (isMesCorrente) {
    const fim = periodoDisponivel?.fim as string | undefined;
    const fimAno = fim ? parseInt(fim.substring(0, 4), 10) : NaN;
    const fimMes = fim ? parseInt(fim.substring(5, 7), 10) - 1 : NaN;
    if (fim && fimAno === anoRef && fimMes === mesRef) {
      diaAtual = parseInt(fim.substring(8, 10), 10) || hoje.getDate();
    } else {
      diaAtual = hoje.getDate();
    }
  } else {
    diaAtual = new Date(anoRef, mesRef + 1, 0).getDate();
  }

  const feriadosMeta = useMemo(
    () => getFeriadosComerciaisMeta(codEmpresaAtiva, anoAtual, mesAtual),
    [codEmpresaAtiva, anoAtual, mesAtual]
  );

  const diasUteisNoMes = getDiasUteisNoMes(anoAtual, mesAtual, feriadosMeta);
  
  // Determinar dias úteis decorridos baseado no período:
  // - Mês passado: 100% dos dias úteis (mês completo)
  // - Mês atual: proporcional ao dia atual
  // - Mês futuro: 0 dias
  const anoMesAtualNum = hoje.getFullYear() * 100 + (hoje.getMonth() + 1);
  const anoMesFiltro = anoAtual * 100 + (mesAtual + 1);
  
  let diasUteisDecorridos: number;
  if (anoMesFiltro < anoMesAtualNum) {
    // Mês passado - 100% completo
    diasUteisDecorridos = diasUteisNoMes;
  } else if (anoMesFiltro === anoMesAtualNum) {
    // Mês atual - proporcional
    diasUteisDecorridos = getDiasUteisDecorridos(anoAtual, mesAtual, diaAtual, feriadosMeta);
  } else {
    // Mês futuro - nenhum dia decorrido
    diasUteisDecorridos = 0;
  }

  // Calcular ranking detalhado com métricas diárias
  const rankingVendedores = useMemo((): VendedorMetaDiaria[] => {
    const mesAtualStr = `${anoAtual}-${String(mesAtual + 1).padStart(2, '0')}`;
    const normalizar = (value: unknown) => String(value ?? '').trim().toUpperCase();
    const receitas1004 = Array.from(receita1004PorVendedor?.values() ?? []);
    const fonteVendedores = isEmpresa1004 && receitas1004.length > 0
      ? receitas1004.map((receita) => {
          const existente = vendedoresPerformance.find((v) => (
            normalizar(v.codigo) === normalizar(receita.codigo) ||
            normalizar(v.nome) === normalizar(receita.nome)
          ));
          return {
            ...(existente || {}),
            codigo: existente?.codigo ?? receita.codigo,
            nome: existente?.nome ?? receita.nome,
            receitaUnificada1004: receita.receita,
          };
        })
      : vendedoresPerformance;

    
    const metasPorVendedor = new Map(metas.data?.vendedores.map((vendedor) => [String(vendedor.codigo), vendedor]));
    const vendedoresCalculados = fonteVendedores.map(v => {
      const preparado = metasPorVendedor.get(String(v.codigo));
      // Pedidos do mês atual (apenas faturados)
      const pedidosMes = usarMetasPreparadas ? [] : pedidos.filter(p =>
        (normalizar(p.vendedor_codigo) === normalizar(v.codigo) || normalizar(p.vendedor_nome) === normalizar(v.nome)) && 
        p.status === 'faturado' &&
        p.data_pedido.startsWith(mesAtualStr)
      );
      
      // Replica DAX MAX(MetaVendedor) para o mês corrente do vendedor
      // (apenas tipo PEDIDO; devoluções não definem meta)
      const metaDoJson = preparado?.meta ?? pedidosMes.reduce((max, p) => {
        if (p.tipo === 'DEVOLUCAO') return max;
        const m = p.meta_vendedor;
        return m != null && m > max ? m : max;
      }, 0);
      
      // Usar meta do JSON, ou fallback para mapeamento fixo
      const codigoVendedor = v.codigo;
      const metaMensal = metaDoJson > 0 ? metaDoJson : (METAS_VENDEDORES[codigoVendedor] ?? META_PADRAO);
      
      // 1004: usa a fonte única de Receita (Σ ValorVenda − Σ ValorDevolucao), igual ao card.
      const receita1004 = isEmpresa1004
        ? receitas1004.find((r) => (
            normalizar(r.codigo) === normalizar(v.codigo) ||
            normalizar(r.nome) === normalizar(v.nome)
          ))
        : undefined;
      const faturamentoMesAtual = receita1004
        ? receita1004.receita
        : preparado?.faturado ?? pedidosMes.reduce((acc, p) => acc + (p.valor_liquido || 0), 0);

      
      // Meta diária (meta mensal / dias úteis do mês)
      const metaDiaria = metaMensal / diasUteisNoMes;
      
      // Meta esperada até hoje (meta diária × dias úteis decorridos)
      const metaEsperada = metaDiaria * diasUteisDecorridos;
      
      // Meta real (valor efetivamente faturado)
      const metaReal = faturamentoMesAtual;
      
      // Diferença (Meta Real - Meta Esperada)
      const diferenca = metaReal - metaEsperada;
      
      // Média por dia útil trabalhado
      const mediaDiaria = diasUteisDecorridos > 0 ? metaReal / diasUteisDecorridos : 0;

      // Projeção: extrapola média atual para o mês inteiro
      const projecaoMensal = mediaDiaria * diasUteisNoMes;
      const percentualProjecao = metaMensal > 0 ? (projecaoMensal / metaMensal) * 100 : 0;

      // Percentual de atingimento (pace) — matematicamente igual à projeção
      const percentualAtingimento = metaEsperada > 0
        ? (metaReal / metaEsperada) * 100
        : 0;

      // Status baseado na PROJEÇÃO de meta (não no atingimento atual)
      // ≥80% → tende a bater a meta (verde); 70-80% → próximo (amber); <70% → abaixo (vermelho)
      let status: 'acima' | 'proximo' | 'abaixo';
      if (percentualProjecao >= 80) {
        status = 'acima';
      } else if (percentualProjecao >= 70) {
        status = 'proximo';
      } else {
        status = 'abaixo';
      }
      
      return {
        ...v,
        metaMensal,
        metaDiaria,
        metaEsperada,
        metaReal,
        diferenca,
        mediaDiaria,
        percentualAtingimento,
        status,
        ranking: 0, // será definido após ordenação
      } as VendedorMetaDiaria;
    });
    
    // Ordenar do melhor para o pior percentual
    // Filtrar apenas vendedores com meta definida para o ranking
    return vendedoresCalculados
      .filter(v => isEmpresa1004 ? (v.metaMensal > 0 || Math.abs(v.metaReal) > 0) : v.metaMensal > 0)
      .sort((a, b) => b.percentualAtingimento - a.percentualAtingimento)
      .map((v, index) => ({ ...v, ranking: index + 1 }));
  }, [vendedoresPerformance, pedidos, anoAtual, mesAtual, diasUteisNoMes, diasUteisDecorridos, isEmpresa1004, receita1004PorVendedor, usarMetasPreparadas, metas.data]);

  const resumoMetas1004 = useMemo(() => {
    const totalRealizado = rankingVendedores.reduce((acc, v) => acc + v.metaReal, 0);
    const totalEsperado = rankingVendedores.reduce((acc, v) => acc + v.metaEsperada, 0);
    const totalMensal = rankingVendedores.reduce((acc, v) => acc + v.metaMensal, 0);
    const diferenca = totalRealizado - totalEsperado;
    const percentual = totalEsperado > 0 ? (totalRealizado / totalEsperado) * 100 : 0;

    return {
      totalRealizado,
      totalEsperado,
      totalMensal,
      diferenca,
      percentual,
      acima: rankingVendedores.filter(v => v.status === 'acima').length,
      proximo: rankingVendedores.filter(v => v.status === 'proximo').length,
      abaixo: rankingVendedores.filter(v => v.status === 'abaixo').length,
      totalVendedores: rankingVendedores.length,
    };
  }, [rankingVendedores]);

  if (!isLoadingEmpresa && empresa && empresa.possui_meta_vendedor === false) {
    return <AnaliseDiariaLayout />;
  }

  if (isLoadingEmpresa || (!blockingCompanyDataError && !hasResolvedCompanyData)) {
    return <LoadingState message="Carregando metas diárias" variant="content" />;
  }

  if (blockingCompanyDataError) {
    return (
      <div className="enterprise-page-shell">
        <div className="bg-destructive/10 border border-destructive/30 rounded-lg p-6 text-center max-w-md mx-auto">
          <Target className="h-12 w-12 text-destructive mx-auto mb-4" />
          <h2 className="text-lg font-semibold text-destructive mb-2">Erro ao carregar dados</h2>
          <p className="text-sm text-muted-foreground mb-4">
            Não foi possível carregar os dados de metas diárias.
          </p>
          <Button onClick={() => window.location.reload()} variant="outline">
            <RefreshCw className="h-4 w-4 mr-2" />
            Tentar novamente
          </Button>
        </div>
      </div>
    );
  }

  const dashboardFilter = dashboardFilterTarget && createPortal(
    <EnterpriseComercialFilters
      pendingFilters={pendingFilters ?? getDefaultFiltersForEmpresa(codEmpresaAtiva, periodoDisponivel)}
      appliedFilters={appliedFilters ?? getDefaultFiltersForEmpresa(codEmpresaAtiva, periodoDisponivel)}
      onPendingFiltersChange={setPendingFilters}
      onApply={handleBuscar}
      onClear={handleClearFilters}
      hasChanges={hasChanges}
      isApplying={isCompanyDataPending}
      anos={ANOS_DISPONIVEIS}
      vendedores={vendedoresDisponiveis}
      showFullHistory={usarMetasPreparadas}
      showVendedorFilter
      useNativeControls
      presentation="popover"
      hideActiveCount
      isOpen={filtersOpen}
      onOpenChange={setFiltersOpen}
    />,
    dashboardFilterTarget,
  );

  const resumoMetrics: Array<ComercialMetric & { icon: typeof Target }> = [
    {
      label: 'Realizado',
      value: formatCurrency(resumoMetas1004.totalRealizado),
      context: 'Faturado no período',
      icon: DollarSign,
    },
    {
      label: 'Meta até hoje',
      value: formatCurrency(resumoMetas1004.totalEsperado),
      context: `${diasUteisDecorridos} de ${diasUteisNoMes} dias úteis`,
      icon: Target,
    },
    {
      label: 'Diferença',
      value: formatCurrency(resumoMetas1004.diferenca, true),
      context: resumoMetas1004.diferenca >= 0 ? 'Acima do esperado' : 'Abaixo do esperado',
      icon: resumoMetas1004.diferenca >= 0 ? TrendingUp : TrendingDown,
      tone: resumoMetas1004.diferenca >= 0 ? 'success' : 'danger',
    },
    {
      label: 'Ritmo geral',
      value: formatPercent(resumoMetas1004.percentual),
      context: `Meta mensal ${formatCurrency(resumoMetas1004.totalMensal)}`,
      icon: BarChart3,
      tone: resumoMetas1004.percentual >= 100 ? 'success' : resumoMetas1004.percentual >= 80 ? 'warning' : 'danger',
    },
    {
      label: 'No caminho',
      value: `${resumoMetas1004.acima + resumoMetas1004.proximo}/${resumoMetas1004.totalVendedores}`,
      context: `${resumoMetas1004.acima} acima, ${resumoMetas1004.proximo} próximos`,
      icon: CheckCircle2,
      tone: 'success',
    },
    {
      label: 'Atenção',
      value: String(resumoMetas1004.abaixo),
      context: 'Abaixo do ritmo esperado',
      icon: AlertTriangle,
      tone: 'warning',
    },
  ];

  return (
    <div className={compactDashboard ? 'dashboard-management-tab dashboard-meta-tab' : 'enterprise-page-shell'}>
      {dashboardFilter}
      {dashboardFilterTarget === undefined && !compactDashboard && rankingVendedores.length > 0 && (
      <CollapsibleFilterBar
        title="Filtros"
        summary={appliedFilters ? getComercialFiltersSummary(appliedFilters, vendedoresDisponiveis) : []}
        activeFiltersCount={appliedFilters ? countActiveFilters(appliedFilters) : 0}
        onClear={handleClearFilters}
        isOpen={filtersOpen}
        onOpenChange={setFiltersOpen}
      >
        <ComercialFilters
          filters={pendingFilters || getDefaultFiltersForEmpresa(codEmpresaAtiva)}
          onFiltersChange={setPendingFilters}
          onBuscar={handleBuscar}
          hasChanges={hasChanges}
          anos={ANOS_DISPONIVEIS}
          vendedores={vendedoresDisponiveis}
          showVendedorFilter
        />
      </CollapsibleFilterBar>
      )}

      {rankingVendedores.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center p-4 text-center">
          <Target className="mb-3 size-9 text-muted-foreground" aria-hidden="true" />
          <h2 className="mb-1 text-base font-semibold">Nenhum dado encontrado para o período</h2>
          <p className="text-sm text-muted-foreground">Selecione um período diferente ou verifique os filtros.</p>
        </div>
      ) : compactDashboard ? (
        <section className="dashboard-meta-panel flex min-h-0 min-w-0 flex-col" aria-label="Metas por vendedor">
          <ComercialDataViewport ariaLabel="Lista de metas diárias">
            <ol role="list" className="dashboard-seller-list">
              {rankingVendedores.map((vendedor) => {
                const metaMensal = vendedor.metaMensal ?? 0;
                const temMetaAteHoje = vendedor.metaEsperada > 0;
                const percentual = vendedor.percentualAtingimento;
                const situacao = temMetaAteHoje ? getTeamGoalStatus(percentual) : undefined;
                const status = situacao ? META_STATUS[situacao] : undefined;
                const labelSemBase = metaMensal > 0 ? 'Sem meta até hoje' : 'Sem meta cadastrada';
                const aviso = situacao === 'atingida' && percentual === 100 ? 'Meta atingida' : status?.label ?? labelSemBase;
                const atingimento = temMetaAteHoje ? formatPercent(percentual) : '—';
                return (
                  <li key={vendedor.codigo} className="dashboard-meta-row" data-goal-tone={situacao}>
                    <div className="dashboard-meta-seller">
                      <span className="dashboard-meta-position" aria-hidden="true">{vendedor.ranking}</span>
                      <div className="min-w-0">
                        <h2>{vendedor.nome}</h2>
                        <EnterpriseBadge tone={status?.tone} className="mt-1 py-px leading-tight">{aviso}</EnterpriseBadge>
                      </div>
                    </div>
                    <dl className="dashboard-meta-readings">
                      <div><dt>Realizado</dt><dd>{formatCurrency(vendedor.metaReal)}</dd></div>
                      <div><dt>Meta até hoje</dt><dd>{temMetaAteHoje ? formatCurrency(vendedor.metaEsperada) : '—'}</dd></div>
                      <div>
                        <dt>Diferença</dt>
                        <dd className={temMetaAteHoje ? vendedor.diferenca >= 0 ? 'text-success' : 'text-destructive' : undefined}>
                          {temMetaAteHoje ? formatCurrency(vendedor.diferenca, true) : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt>Atingimento até hoje</dt>
                        <dd className="dashboard-meta-attainment">
                          {atingimento}
                          {temMetaAteHoje && <span aria-hidden="true"><DashboardMeter percent={percentual} label="" /></span>}
                        </dd>
                      </div>
                      <div><dt>Meta mensal</dt><dd>{metaMensal > 0 ? formatCurrency(metaMensal) : '—'}</dd></div>
                      <div><dt>Meta diária</dt><dd>{metaMensal > 0 ? formatCurrency(vendedor.metaDiaria) : '—'}</dd></div>
                      <div><dt>Média por dia</dt><dd>{formatCurrency(vendedor.mediaDiaria)}</dd></div>
                    </dl>
                  </li>
                );
              })}
            </ol>
          </ComercialDataViewport>
        </section>
      ) : (
        <>

      <div className="flex shrink-0 justify-end">
        <Badge variant="outline" className="text-sm px-4 py-2">
          <Calendar className="h-4 w-4 mr-2" />
          <span className="font-bold">{diasUteisDecorridos}</span>
          <span className="mx-1">de</span>
          <span className="font-bold">{diasUteisNoMes}</span>
          <span className="ml-1">dias úteis</span>
        </Badge>
      </div>

      {isEmpresa1004 && (
        <div className="rounded-lg border border-border/60 bg-card/55 p-4">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-6">
            {resumoMetrics.map((item) => (
              <div key={item.label} className="rounded-lg border border-border/50 bg-background/35 px-4 py-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">{item.label}</span>
                  <item.icon className={cn('size-4 text-primary', item.tone === 'success' && 'text-emerald-500', item.tone === 'warning' && 'text-amber-500', item.tone === 'danger' && 'text-destructive')} />
                </div>
                <p className="mono-value whitespace-nowrap text-base font-bold tabular-nums text-foreground 2xl:text-lg">{item.value}</p>
                <p className="mt-1 min-h-8 text-[11px] leading-4 text-muted-foreground">{item.context}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Lista de Cards */}
      <div className={cn('min-h-0 flex-1 overflow-auto pr-1', isEmpresa1004 ? 'space-y-2.5' : 'space-y-3')}>
        {rankingVendedores.map((vendedor) => (
          <VendedorMetaDiariaCard
            key={String(vendedor.codigo)}
            vendedor={vendedor}
            compact1004={isEmpresa1004}
          />
        ))}
      </div>
        </>
      )}
    </div>
  );
}
