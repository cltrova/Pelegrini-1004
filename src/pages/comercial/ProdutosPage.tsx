import { useMemo, useState, useCallback, useRef, useEffect, lazy, Suspense, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useComercialProdutos } from '@/hooks/useComercialProdutos';
import { tamanhoPaginaProdutos, useProdutosPreparados, type AbaProdutos } from '@/hooks/useProdutosPreparados';
import { formatCurrency, formatNumber } from '@/utils/formatters';
import { LoadingIndicator, LoadingState } from '@/components/common/LoadingState';
import { ErrorState } from '@/components/common/ErrorState';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getDefaultFiltersForEmpresa } from '@/components/comercial/ComercialFilters';
import { useComercialData } from '@/hooks/useComercialData';
import type { ComercialFilters as ComercialFiltersType } from '@/types/comercial';
import { PremiumMarcasView } from '@/components/comercial/PremiumMarcasView';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { EnterpriseSearchFilter } from '@/components/enterprise';
import { WorkspaceIconButton, WorkspaceToolbar } from '@/components/enterprise/WorkspaceToolbar';
import { EnterpriseComercialFilters } from '@/components/comercial/EnterpriseComercialFilters';
import {
  ComercialCommandBar,
  ComercialCompactPage,
  ComercialDataViewport,
  ComercialMetricStrip,
} from '@/components/comercial/compact';

const PremiumTopProdutos = lazy(() => import('@/components/comercial/PremiumTopProdutos').then(m => ({ default: m.PremiumTopProdutos })));
const PremiumCategoriasView = lazy(() => import('@/components/comercial/PremiumCategoriasView').then(m => ({ default: m.PremiumCategoriasView })));
const MarcasViewLegacy = lazy(() => import('@/components/comercial/legacy/MarcasViewLegacy').then(m => ({ default: m.MarcasViewLegacy })));
const TopProdutosLegacy = lazy(() => import('@/components/comercial/legacy/TopProdutosLegacy').then(m => ({ default: m.TopProdutosLegacy })));
const CategoriasViewLegacy = lazy(() => import('@/components/comercial/legacy/CategoriasViewLegacy').then(m => ({ default: m.CategoriasViewLegacy })));

const ANOS = ['2023', '2024', '2025', '2026'];
type FiltrosProdutos = ComercialFiltersType & { todoHistorico?: boolean };

function ProductListHeader({ children }: { children: ReactNode }) {
  return (
    <header className="flex min-w-0 shrink-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 border border-b-0 border-border bg-card px-2 py-1.5">
      {children}
    </header>
  );
}

function PaginacaoProdutos({ pagina, total, onChange, label }: {
  pagina: number;
  total: number;
  onChange: (pag: number) => void;
  label: string;
}) {
  if (total <= tamanhoPaginaProdutos) return null;
  const primeiro = pagina * tamanhoPaginaProdutos + 1;
  const ultimo = Math.min((pagina + 1) * tamanhoPaginaProdutos, total);
  return (
    <nav aria-label={label} className="flex items-center justify-between border-t border-border px-2 py-1">
      <span aria-live="polite" className="text-xs tabular-nums text-muted-foreground">
        {formatNumber(primeiro, 0)}–{formatNumber(ultimo, 0)} de {formatNumber(total, 0)}
      </span>
      <div className="flex gap-1">
        <Button type="button" size="sm" variant="ghost" disabled={pagina === 0}
          onClick={() => onChange(pagina - 1)}>Página anterior</Button>
        <Button type="button" size="sm" variant="ghost" disabled={ultimo >= total}
          onClick={() => onChange(pagina + 1)}>Próxima página</Button>
      </div>
    </nav>
  );
}

export default function ProdutosPage() {
  const queryClient = useQueryClient();
  const { codEmpresaAtiva, isLoading: isLoadingEmpresa } = useEmpresaAtiva();
  const { filialAtiva } = useFilialSelecionada();
  const isLayoutPremium = String(codEmpresaAtiva ?? '') === '1004';
  const empresaAtual = String(codEmpresaAtiva ?? '');
  const usarPreparado = import.meta.env.VITE_PRODUTOS_PREPARADOS === 'true'
    && ['1004', '10041'].includes(empresaAtual)
    && (import.meta.env.VITE_PRODUTOS_PREPARADOS_CCH !== 'false' || (empresaAtual === '1004' && filialAtiva === 'transmissao'));
  const empresaPreparada = usarPreparado
    ? empresaAtual === '10041' || filialAtiva === 'chevrolet' ? '10041'
      : filialAtiva === 'transmissao' ? '1004' : undefined
    : undefined;
  const [searchTerm, setSearchTerm] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<AbaProdutos>('marcas');
  const [resumoMode, setResumoMode] = useState<'receitas' | 'devolucoes'>('receitas');
  const [resumoPagina, setResumoPagina] = useState(0);
  const [paginaRanking, setPaginaRanking] = useState(0);
  const [buscaRanking, setBuscaRanking] = useState('');
  const [codigoDetalhe, setCodigoDetalhe] = useState<string | null>(null);
  const [pendingFilters, setPendingFilters] = useState<FiltrosProdutos>(() => getDefaultFiltersForEmpresa(codEmpresaAtiva));
  const [appliedFilters, setAppliedFilters] = useState(pendingFilters);
  // Filtro cruzado: marca selecionada via clique no gráfico/tabela/produto
  const [selectedMarca, setSelectedMarca] = useState<string | null>(null);
  const [, setHoverMarca] = useState<string | null>(null);
  // Filtro cruzado por categoria
  const [selectedCategoria, setSelectedCategoria] = useState<string | null>(null);

  const {
    periodoDisponivel,
    isLoading: loadingBase,
    isFetching: fetchingBase,
    vendedoresDisponiveis: vendedoresLegados,
    error: baseError,
  } = useComercialData(appliedFilters, { enabled: filtersOpen && !usarPreparado, keepPreviousData: false });
  const {
    topProdutos, porMarca, porCategoria, produtosSemGiro, resumoVendas,
    hasSource, isLoading, isFetching, error: erroLegado,
  } = useComercialProdutos(appliedFilters, { enabled: !usarPreparado, consultarComissao: false });
  const painel = useProdutosPreparados({
    empresa: empresaPreparada, filtros: appliedFilters, aba: activeTab, busca: searchTerm,
    marca: selectedMarca, tipo: resumoMode, pagina: resumoPagina, abrirFiltros: filtersOpen,
    codigoDetalhe, paginaRanking, buscaRanking,
  });
  const productsError = usarPreparado ? painel.erro : erroLegado;
  const vendedoresDisponiveis = usarPreparado ? painel.opcoes?.vendedores ?? [] : vendedoresLegados;
  const anosDisponiveis = painel.opcoes?.anos.length ? painel.opcoes.anos : ANOS;
  useEffect(() => setResumoPagina(0), [appliedFilters, searchTerm, selectedMarca, empresaPreparada]);
  useEffect(() => setPaginaRanking(0), [appliedFilters, searchTerm, selectedMarca, empresaPreparada, buscaRanking]);
  const trocarTipoResumo = (modo: typeof resumoMode) => {
    if (modo === resumoMode) return;
    setResumoPagina(0);
    setResumoMode(modo);
  };
  const statusAba = usarPreparado && activeTab !== 'marcas' && !painel.tab
    ? painel.erroAba
      ? <ErrorState message="Não foi possível consultar os dados atualizados desta aba." onRetry={painel.atualizar} />
      : <LoadingState message="Carregando dados da aba" variant="content" surface={false} />
    : null;

  const resolvedScopeRef = useRef<string | null>(null);
  const companyKey = String(codEmpresaAtiva ?? '').trim();
  const branchKey = String(filialAtiva ?? '').trim() || 'sem-filial';
  const dataScopeKey = companyKey ? `${companyKey}:${branchKey}` : '';
  const hasProductData = usarPreparado ? !!painel.visao?.encontrouDados : topProdutos.length > 0
    || porMarca.length > 0
    || porCategoria.length > 0
    || produtosSemGiro.length > 0
    || resumoVendas.length > 0;
  if (!isLoadingEmpresa && companyKey
    && !isLoading && !isFetching && !productsError) {
    resolvedScopeRef.current = dataScopeKey;
  }
  const hasResolvedData = usarPreparado ? !!painel.visao
    : resolvedScopeRef.current === dataScopeKey && dataScopeKey !== '';
  const isRefreshing = (usarPreparado ? painel.carregando : isFetching || fetchingBase || isLoading || loadingBase)
    && hasResolvedData;
  const blockingError = productsError && !hasResolvedData;
  const showBlockingLoading = isLoadingEmpresa || (!productsError && !hasResolvedData);
  const pageClassName = 'commercial-products commercial-products-columns-centered h-[calc(100dvh-9.5rem)] max-h-[calc(100dvh-9.5rem)] overflow-hidden overflow-x-hidden px-3 pb-3 pt-2 sm:px-4 md:h-full md:max-h-full';

  const hasChanges = JSON.stringify(pendingFilters) !== JSON.stringify(appliedFilters);
  const handleBuscar = useCallback(() => {
    setAppliedFilters(pendingFilters);
  }, [pendingFilters]);
  const handleClear = useCallback(() => {
    const d = getDefaultFiltersForEmpresa(codEmpresaAtiva, periodoDisponivel);
    setPendingFilters(d); setAppliedFilters(d);
  }, [periodoDisponivel, codEmpresaAtiva]);
  const handlePendingFilters = (novo: FiltrosProdutos) => setPendingFilters(
    novo.todoHistorico && novo.periodo ? { ...novo, todoHistorico: false } : novo,
  );

  // Filtros locais (busca + marca selecionada via clique)
  const matchMarca = useCallback(
    (m?: string) => !selectedMarca || (m || '').toUpperCase().trim() === selectedMarca.toUpperCase().trim(),
    [selectedMarca]
  );

  const normalizedSearch = useMemo(
    () => searchTerm
      .trim()
      .toLocaleLowerCase('pt-BR')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, ''),
    [searchTerm],
  );
  const matchesSearch = useCallback(
    (...values: unknown[]) => !normalizedSearch || values.some((value) => String(value ?? '')
      .toLocaleLowerCase('pt-BR')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .includes(normalizedSearch)),
    [normalizedSearch],
  );

  // A busca pode começar por produto, marca, cliente ou NF. Quando o termo
  // vem de cliente/NF, usamos as linhas da nota para descobrir as marcas e
  // produtos relacionados antes de filtrar as agregações exibidas nas abas.
  const matchingMarcaNames = useMemo(() => {
    if (!normalizedSearch) return null;
    return new Set(
      resumoVendas
        .filter((linha) => matchesSearch(
          linha.marca,
          linha.descricao,
          linha.cliente_razao,
          linha.num_nf,
          linha.cod_produto,
        ))
        .map((linha) => (linha.marca || '').trim().toLocaleLowerCase('pt-BR'))
        .filter(Boolean),
    );
  }, [matchesSearch, normalizedSearch, resumoVendas]);

  const porMarcaLegadaFiltrada = useMemo(
    () => porMarca.filter((marca) =>
      matchMarca(marca.marca) && (
        !normalizedSearch
        || matchesSearch(marca.marca)
        || matchingMarcaNames?.has((marca.marca || '').trim().toLocaleLowerCase('pt-BR'))
      )),
    [matchesSearch, matchingMarcaNames, matchMarca, normalizedSearch, porMarca],
  );
  const porMarcaFiltrada = usarPreparado ? painel.visao?.porMarca ?? [] : porMarcaLegadaFiltrada;

  const porCategoriaLegadaFiltrada = useMemo(
    () => porCategoria.filter((categoria) => matchesSearch(categoria.chave, (categoria as { categoria?: string }).categoria)),
    [matchesSearch, porCategoria],
  );
  const porCategoriaFiltrada = usarPreparado
    ? painel.tab && 'categorias' in painel.tab ? painel.tab.categorias : []
    : porCategoriaLegadaFiltrada;

  const produtosSemGiroLegados = useMemo(
    () => produtosSemGiro.filter((produto) => matchMarca(produto.marca) && matchesSearch(
      produto.descricao,
      produto.marca,
      produto.cod_produto,
    )),
    [matchesSearch, matchMarca, produtosSemGiro],
  );
  const produtosSemGiroFiltrados = usarPreparado
    ? painel.tab && 'produtos' in painel.tab && !('somaReceita' in painel.tab) ? painel.tab.produtos : []
    : produtosSemGiroLegados;
  const totalSemGiro = usarPreparado ? painel.visao?.semGiro ?? 0 : produtosSemGiroFiltrados.length;

  const topLegadoFiltrado = useMemo(
    () => topProdutos.filter(p =>
      matchMarca(p.marca) && (
        matchesSearch(p.descricao, p.marca, p.cod_produto)
        || matchingMarcaNames?.has((p.marca || '').trim().toLocaleLowerCase('pt-BR'))
      )
    ),
    [matchingMarcaNames, matchMarca, matchesSearch, topProdutos]
  );
  const rankingPreparado = painel.tab && 'somaReceita' in painel.tab ? painel.tab : undefined;
  const topFiltrado = usarPreparado ? rankingPreparado?.produtos ?? [] : topLegadoFiltrado;

  const resumoReceitas = useMemo(
    () => resumoVendas.filter((linha) => linha.tipo === 'PEDIDO'),
    [resumoVendas],
  );

  const resumoLegadoFiltrado = useMemo(
    () => resumoVendas
      .filter(r => r.tipo === (resumoMode === 'receitas' ? 'PEDIDO' : 'DEVOLUCAO'))
      .filter(r =>
        matchMarca(r.marca) && (
          matchesSearch(r.descricao, r.cliente_razao, r.marca, r.vendedor_nome, r.num_nf, r.cod_produto)
        )
      )
      .slice(0, 500),
    [matchesSearch, matchMarca, resumoMode, resumoVendas]
  );
  const resumoFiltrado = usarPreparado
    ? painel.tab && 'linhas' in painel.tab ? painel.tab.linhas : []
    : resumoLegadoFiltrado;
  const totalNFs = painel.tab && 'linhas' in painel.tab ? painel.tab.total : 0;

  // Top KPIs da página — reativos a selectedMarca
  const marcasFiltradas = useMemo(
    () => porMarcaFiltrada,
    [porMarcaFiltrada]
  );
  const totalSkusGeral = usarPreparado ? painel.visao?.totalSkus ?? 0 : topProdutos.length;
  const totalMarcas = usarPreparado ? painel.visao?.totalMarcas ?? 0 : porMarca.length;

  const totalReceita = useMemo(() => marcasFiltradas.reduce((a, m) => a + m.faturamento, 0), [marcasFiltradas]);
  const totalQtd = useMemo(() => marcasFiltradas.reduce((a, m) => a + m.quantidade, 0), [marcasFiltradas]);
  const totalProdutos = usarPreparado ? painel.visao?.totalSkusVisiveis ?? 0 : topFiltrado.length;

  const isFiltered = !!selectedMarca;

  if (showBlockingLoading || blockingError) {
    return (
      <ComercialCompactPage
        as="div"
        className={pageClassName}
      >
        <ComercialCommandBar title="Produtos" context={showBlockingLoading ? undefined : 'Falha na consulta'} />
        <section
          className="commercial-detail-panel flex min-h-0 flex-1 items-center justify-center"
          aria-label={showBlockingLoading ? 'Carregando produtos' : 'Falha ao carregar produtos'}
        >
          {showBlockingLoading
            ? <LoadingState message="Carregando produtos" variant="content" surface={false} />
            : <ErrorState message="Erro ao carregar produtos" onRetry={usarPreparado ? painel.atualizar : undefined} />}
        </section>
      </ComercialCompactPage>
    );
  }

  if (!usarPreparado && !hasSource) {
    return (
      <ComercialCompactPage
        as="div"
        className={pageClassName}
      >
        <ComercialCommandBar title="Produtos" context="Fonte indisponível" />
        <section className="flex min-h-0 flex-1 items-center justify-center border border-warning/30 bg-warning/5 p-6 text-center">
          <div className="max-w-md">
            <AlertTriangle className="mx-auto mb-3 h-8 w-8 text-warning" />
            <h2 className="text-base font-semibold">Fonte de produtos não configurada</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Configure a fonte de itens dos pedidos no cadastro da empresa para habilitar esta análise.
            </p>
          </div>
        </section>
      </ComercialCompactPage>
    );
  }

  const productListActions = (
    <div className="ml-auto flex min-w-0 flex-[1_1_9rem] items-center justify-end gap-2">
      {(productsError || (usarPreparado ? painel.erroFiltros : baseError)) ? (
        <span role="status" aria-label="Falha ao atualizar produtos" title="Falha ao atualizar produtos." className="min-w-0 truncate text-xs text-warning">
          Falha ao atualizar
        </span>
      ) : selectedMarca && (activeTab !== 'top' || !isLayoutPremium) && (
        <button type="button" className="hidden text-xs font-semibold text-primary hover:underline lg:block" onClick={() => setSelectedMarca(null)}>
          {selectedMarca} - limpar filtro
        </button>
      )}
      <div data-testid="product-search-slot" className="w-full min-w-0 max-w-[19rem]">
        <EnterpriseSearchFilter
          label="Buscar produtos"
          hideLabel
          value={searchTerm}
          onChange={setSearchTerm}
          placeholder="Produto, marca, cliente ou NF"
        />
      </div>
    </div>
  );
  const productListHeader = <ProductListHeader>{productListActions}</ProductListHeader>;

  return (
    <ComercialCompactPage
      as="div"
      className={pageClassName}
    >
      <ComercialCommandBar title="Produtos" context={appliedFilters.todoHistorico ? 'Todo o histórico' : undefined} />

      <Tabs value={activeTab} onValueChange={(value) => {
        setActiveTab(value as AbaProdutos);
        if (value !== 'top') setCodigoDetalhe(null);
      }} className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
        <div data-testid="produtos-navigation" className="min-w-0 shrink-0">
          <WorkspaceToolbar actions={
            <>
              <EnterpriseComercialFilters
                pendingFilters={pendingFilters}
                appliedFilters={appliedFilters}
                onPendingFiltersChange={handlePendingFilters}
                onApply={handleBuscar}
                isApplying={isRefreshing}
                onClear={handleClear}
                hasChanges={hasChanges}
                anos={usarPreparado ? anosDisponiveis : ANOS}
                vendedores={vendedoresDisponiveis}
                showVendedorFilter
                useNativeControls
                isOpen={filtersOpen}
                onOpenChange={setFiltersOpen}
                presentation="popover"
                hideActiveCount
                extraFields={usarPreparado && (
                  <Button type="button" size="sm" variant={pendingFilters.todoHistorico ? 'default' : 'outline'}
                    aria-pressed={!!pendingFilters.todoHistorico}
                    onClick={() => setPendingFilters((f) => ({ ...f, todoHistorico: true, periodo: undefined, anos: [], meses: [] }))}>
                    Todo o histórico
                  </Button>
                )}
              />
              {(productsError || (usarPreparado ? painel.erroFiltros : baseError)) && (
                <WorkspaceIconButton
                  label="Tentar atualizar produtos novamente"
                  disabled={isRefreshing}
                  onClick={() => {
                    if (usarPreparado) { painel.atualizar(); return; }
                    void Promise.all([
                      queryClient.refetchQueries({ queryKey: ['comercial-produtos', codEmpresaAtiva], type: 'active' }),
                      queryClient.refetchQueries({ queryKey: ['comercial', 'raw', codEmpresaAtiva], type: 'active' }),
                    ]);
                  }}
                >
                  {isRefreshing ? <LoadingIndicator size="sm" /> : <RefreshCw aria-hidden="true" />}
                </WorkspaceIconButton>
              )}
            </>
          }>
            {hasProductData && (
              <div className="overflow-x-auto overscroll-x-contain">
                <TabsList
                  aria-label="Visões de produtos"
                  className="commercial-tab-strip h-9 w-max min-w-full justify-start gap-1 [&>[role=tab]]:flex-1 [&>[role=tab]]:px-2 [&>[role=tab]]:text-xs"
                >
                  <TabsTrigger value="marcas">Marcas</TabsTrigger>
                  <TabsTrigger value="top">Top Produtos</TabsTrigger>
                  <TabsTrigger value="categoria">Categorias</TabsTrigger>
                  <TabsTrigger value="sem-giro">Sem Giro
                    {totalSemGiro > 0 && <Badge variant="secondary" className="ml-1 h-4 px-1.5 text-[10px]">{totalSemGiro}</Badge>}
                  </TabsTrigger>
                  <TabsTrigger value="resumo">Resumo NF</TabsTrigger>
                </TabsList>
              </div>
            )}
          </WorkspaceToolbar>
        </div>

        <ComercialMetricStrip
          ariaLabel="Indicadores de produtos"
          metrics={[
            {
              label: isFiltered ? 'Receita da marca' : 'Receita dos itens',
              value: formatCurrency(totalReceita),
              context: isFiltered ? selectedMarca : undefined,
              tooltip: 'Receita somada dos itens vendidos no período selecionado.',
            },
            {
              label: isFiltered ? 'Marca selecionada' : 'Marcas ativas',
              value: isFiltered ? `1 / ${totalMarcas}` : formatNumber(porMarcaFiltrada.length, 0),
              tone: 'success',
              tooltip: 'Quantidade de marcas com venda no período.',
            },
            {
              label: isFiltered ? 'SKUs da marca' : 'SKUs vendidos',
              value: formatNumber(totalProdutos, 0),
              context: isFiltered ? `de ${formatNumber(totalSkusGeral, 0)}` : undefined,
              tooltip: 'Quantidade de códigos de produto presentes nas vendas.',
            },
            {
              label: isFiltered ? 'Quantidade da marca' : 'Quantidade total',
              value: formatNumber(Math.round(totalQtd), 0),
              tone: 'warning',
              tooltip: 'Soma das unidades vendidas no período.',
            },
          ]}
        />

        {!hasProductData ? (
          <ComercialDataViewport ariaLabel="Estado dos produtos" className="commercial-detail-panel flex flex-1 items-center justify-center">
            <p className="p-8 text-center text-sm text-muted-foreground">Nenhum produto encontrado no período.</p>
          </ComercialDataViewport>
        ) : <>
        <TabsContent value="marcas" className="mt-0 flex h-full max-h-full min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden">
          {productListHeader}
          <ComercialDataViewport
            ariaLabel="Desempenho por marca"
            className={cn('h-full max-h-full', !isLayoutPremium && 'commercial-table-frame')}
          >
            <Suspense fallback={<LoadingState message="Carregando dados da aba" variant="content" surface={false} />}>
              {isLayoutPremium ? (
                <PremiumMarcasView
                  porMarca={porMarcaFiltrada}
                  selectedMarca={selectedMarca}
                  onSelectMarca={setSelectedMarca}
                  periodoLabel={[appliedFilters.anos?.join('/'), appliedFilters.meses?.join('/')].filter(Boolean).join(' • ')}
                  showInsights={false}
                  embedded
                />
              ) : (
                <MarcasViewLegacy
                  porMarca={porMarcaFiltrada}
                  selectedMarca={selectedMarca}
                  onSelectMarca={setSelectedMarca}
                />
              )}
            </Suspense>
          </ComercialDataViewport>
        </TabsContent>

        <TabsContent value="top" className="mt-0 flex h-full max-h-full min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden">
          {!isLayoutPremium && productListHeader}
          <ComercialDataViewport
            ariaLabel="Ranking de receitas por produto"
            className={cn('h-full max-h-full', !isLayoutPremium && 'commercial-table-frame')}
          >
            <Suspense fallback={
              <>
                {isLayoutPremium && productListHeader}
                <LoadingState message="Carregando dados da aba" variant="content" surface={false} />
              </>
            }>
              {isLayoutPremium ? (
                <PremiumTopProdutos
                  produtos={topFiltrado}
                  resumoVendas={resumoReceitas}
                  mode="receitas"
                  selectedMarca={selectedMarca}
                  onSelectMarca={setSelectedMarca}
                  onHoverMarca={setHoverMarca}
                  showInsights={false}
                  headerActions={productListActions}
                  onDetalhePreparado={usarPreparado ? setCodigoDetalhe : undefined}
                  detalhePreparado={painel.detalhe}
                  erroDetalhePreparado={!!painel.erroDetalhe}
                  rankingPreparado={usarPreparado ? {
                    pagina: paginaRanking, tamanho: tamanhoPaginaProdutos,
                    somaReceita: rankingPreparado?.somaReceita ?? 0,
                    somaQuantidade: rankingPreparado?.somaQuantidade ?? 0,
                    busca: buscaRanking, pesquisar: setBuscaRanking, status: statusAba,
                  } : undefined}
                />
              ) : statusAba ?? (
                <TopProdutosLegacy
                  produtos={topFiltrado}
                  mode="receitas"
                  selectedMarca={selectedMarca}
                  onSelectMarca={setSelectedMarca}
                  paginacaoRemota={usarPreparado && rankingPreparado
                    ? { pagina: paginaRanking, total: rankingPreparado.total } : undefined}
                />
              )}
            </Suspense>
          </ComercialDataViewport>
          {usarPreparado && <PaginacaoProdutos label="Paginação do ranking" pagina={paginaRanking}
            total={rankingPreparado?.total ?? 0} onChange={setPaginaRanking} />}
        </TabsContent>

        <TabsContent value="categoria" className="mt-0 flex h-full max-h-full min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden">
          {productListHeader}
          <ComercialDataViewport
            ariaLabel="Desempenho por categoria"
            className={cn('h-full max-h-full', !isLayoutPremium && 'commercial-table-frame')}
          >
            <Suspense fallback={<LoadingState message="Carregando dados da aba" variant="content" surface={false} />}>
              {statusAba ?? (isLayoutPremium ? (
                <PremiumCategoriasView
                  porCategoria={porCategoriaFiltrada}
                  selectedCategoria={selectedCategoria}
                  onSelectCategoria={setSelectedCategoria}
                  periodoLabel={[appliedFilters.anos?.join('/'), appliedFilters.meses?.join('/')].filter(Boolean).join(' • ')}
                  showInsights={false}
                  embedded
                />
              ) : (
                <CategoriasViewLegacy
                  porCategoria={porCategoriaFiltrada}
                  selectedCategoria={selectedCategoria}
                  onSelectCategoria={setSelectedCategoria}
                />
              ))}
            </Suspense>
          </ComercialDataViewport>
        </TabsContent>

        <TabsContent value="sem-giro" className="mt-0 flex h-full max-h-full min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden">
          {productListHeader}
          <ComercialDataViewport ariaLabel="Produtos sem giro" className="commercial-table-frame h-full max-h-full overflow-auto">
            {statusAba ?? <>
            <table aria-label="Produtos sem giro" className="w-full min-w-max border-collapse text-xs">
              <caption className="sr-only">Produtos sem giro no período</caption>
                    <thead className="sticky top-0 z-10 bg-muted">
                      <tr className="text-left text-xs text-muted-foreground">
                        <th className="px-3 py-2 text-left">Produto</th>
                        <th className="px-3 py-2">Marca/Categoria</th>
                        <th className="px-3 py-2">Última Venda</th>
                        <th className="px-3 py-2 text-right">Dias parado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {produtosSemGiroFiltrados.slice(0, 300).map(p => (
                        <tr key={String(p.cod_produto)} className="border-t border-border hover:bg-muted/40">
                          <td className="px-3 py-2 text-left">
                            <div className="font-medium leading-tight">{p.descricao}</div>
                            <div className="text-[10px] text-muted-foreground font-mono">#{p.cod_produto}</div>
                          </td>
                          <td className="px-3 py-2 text-xs text-muted-foreground">
                            {[p.marca, p.categoria].filter(Boolean).join(' • ') || '—'}
                          </td>
                          <td className="px-3 py-2 text-xs text-muted-foreground tabular-nums">
                            {p.ultimaVenda ? new Date(p.ultimaVenda).toLocaleDateString('pt-BR') : 'Nunca'}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {p.diasSemVenda !== undefined ? (
                              <Badge variant="outline" className={
                                p.diasSemVenda > 90 ? 'border-destructive/50 text-destructive'
                                : p.diasSemVenda > 30 ? 'border-warning/50 text-warning' : ''
                              }>
                                {p.diasSemVenda}d
                              </Badge>
                            ) : <span className="text-muted-foreground">—</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
            </table>
            {produtosSemGiroFiltrados.length === 0 && (
              <p className="p-8 text-center text-sm text-muted-foreground">Todos os produtos movimentaram no período.</p>
            )}
            </>}
          </ComercialDataViewport>
        </TabsContent>

        <TabsContent value="resumo" className="mt-0 flex h-full max-h-full min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden">
          <ProductListHeader>
            <div role="tablist" aria-label="Tipo de resumo por nota fiscal" className="mr-auto inline-flex h-8 shrink-0 items-center rounded-md bg-muted p-0.5">
              <button
                type="button"
                role="tab"
                aria-selected={resumoMode === 'receitas'}
                data-state={resumoMode === 'receitas' ? 'active' : 'inactive'}
                tabIndex={resumoMode === 'receitas' ? 0 : -1}
                onClick={() => trocarTipoResumo('receitas')}
                className="h-7 rounded-sm px-3 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm"
              >
                Receitas
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={resumoMode === 'devolucoes'}
                data-state={resumoMode === 'devolucoes' ? 'active' : 'inactive'}
                tabIndex={resumoMode === 'devolucoes' ? 0 : -1}
                onClick={() => trocarTipoResumo('devolucoes')}
                className="h-7 rounded-sm px-3 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm"
              >
                Devoluções
              </button>
            </div>
            {productListActions}
          </ProductListHeader>
          <ComercialDataViewport ariaLabel="Resumo de vendas por nota fiscal" className="commercial-table-frame h-full max-h-full overflow-x-hidden overflow-y-auto">
            {statusAba ?? <>
                <table aria-label="Resumo de vendas por nota fiscal" className="w-full min-w-0 table-fixed border-collapse text-[11px] xl:text-xs">
                  <caption className="sr-only">Resumo de vendas por nota fiscal</caption>
                  <colgroup>
                    <col className="w-[6%]" />
                    <col className="w-[6%]" />
                    <col className={resumoMode === 'receitas' ? 'w-[22%]' : 'w-[29%]'} />
                    <col className="w-[9%]" />
                    <col className={resumoMode === 'receitas' ? 'w-[16%]' : 'w-[24%]'} />
                    <col className={resumoMode === 'receitas' ? 'w-[8%]' : 'w-[12%]'} />
                    {resumoMode === 'receitas' && <>
                      <col className="w-[8%]" />
                      <col className="w-[8%]" />
                      <col className="w-[7%]" />
                    </>}
                    <col className={resumoMode === 'receitas' ? 'w-[10%]' : 'w-[14%]'} />
                  </colgroup>
                  <thead className="sticky top-0 z-10 bg-muted">
                    <tr className="text-left text-[10px] text-muted-foreground xl:text-[11px]">
                      <th className="whitespace-nowrap px-1.5 py-2 text-left">Data</th>
                      <th className="whitespace-nowrap px-1.5 py-2 text-center">NF</th>
                      <th className="whitespace-nowrap px-1.5 py-2 text-center">Produto</th>
                      <th className="whitespace-nowrap px-1.5 py-2 text-center">Marca</th>
                      <th className="whitespace-nowrap px-1.5 py-2 text-center">Cliente</th>
                      <th className="whitespace-nowrap px-1.5 py-2 text-center">{resumoMode === 'receitas' ? 'Receita' : 'Valor devolvido'}</th>
                      {resumoMode === 'receitas' && <>
                        <th className="whitespace-nowrap px-1.5 py-2 text-center">Custo</th>
                        <th className="whitespace-nowrap px-1.5 py-2 text-center">Lucro</th>
                        <th className="whitespace-nowrap px-1.5 py-2 text-center">% Margem</th>
                      </>}
                      <th className="whitespace-nowrap px-1.5 py-2 text-center">Vendedor</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resumoFiltrado.map((r, i) => (
                      <tr key={i} className="border-t border-border hover:bg-muted/40">
                        <td className="whitespace-nowrap px-1.5 py-1.5 text-left tabular-nums">{r.data ? new Date(r.data).toLocaleDateString('pt-BR') : '-'}</td>
                        <td className="truncate px-1.5 py-1.5 text-center tabular-nums">{r.num_nf || '-'}</td>
                        <td className="truncate px-1.5 py-1.5 text-center" title={r.descricao}>{r.descricao}</td>
                        <td className="truncate px-1.5 py-1.5 text-center text-muted-foreground" title={r.marca || undefined}>{r.marca || '-'}</td>
                        <td className="truncate px-1.5 py-1.5 text-center" title={r.cliente_razao || undefined}>{r.cliente_razao || '-'}</td>
                        <td className={cn("whitespace-nowrap px-1.5 py-1.5 text-center tabular-nums", resumoMode === 'devolucoes' && 'font-medium text-destructive')}>{formatCurrency(resumoMode === 'devolucoes' ? Math.abs(r.receita) : r.receita)}</td>
                        {resumoMode === 'receitas' && <>
                          <td className="whitespace-nowrap px-1.5 py-1.5 text-center tabular-nums text-destructive">{formatCurrency(r.custo)}</td>
                          <td className={cn("whitespace-nowrap px-1.5 py-1.5 text-center tabular-nums", r.lucro >= 0 ? 'text-success' : 'text-destructive')}>{formatCurrency(r.lucro)}</td>
                          <td className="whitespace-nowrap px-1.5 py-1.5 text-center tabular-nums">{r.margem.toFixed(1)}%</td>
                        </>}
                        <td className="truncate px-1.5 py-1.5 text-center text-muted-foreground" title={r.vendedor_nome || r.nome_interno || r.nome_externo || undefined}>{r.vendedor_nome || r.nome_interno || r.nome_externo || '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {resumoFiltrado.length === 0 && (
                  <p className="p-8 text-center text-sm text-muted-foreground">
                    {resumoMode === 'receitas'
                      ? 'Nenhuma receita encontrada no recorte atual.'
                      : 'Nenhuma devolução encontrada no recorte atual.'}
                  </p>
                )}
            </>}
          </ComercialDataViewport>
          {usarPreparado && <PaginacaoProdutos label="Paginação do resumo de notas fiscais" pagina={resumoPagina}
            total={totalNFs} onChange={setResumoPagina} />}
        </TabsContent>
      </>}
      </Tabs>
    </ComercialCompactPage>
  );
}
