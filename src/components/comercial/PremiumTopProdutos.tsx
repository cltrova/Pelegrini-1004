import { useMemo, useState, useEffect, type ReactNode } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription,
} from '@/components/ui/sheet';
import {
  Trophy, X, Search, TrendingUp, Package, DollarSign, Crown, Medal, Award,
  ExternalLink, Calendar, User, FileText, BarChart3, ArrowUpRight,
  Sparkles, AlertTriangle, Lightbulb, Target, RefreshCw,
} from 'lucide-react';
import { formatCurrency, formatNumber } from '@/utils/formatters';
import { cn } from '@/lib/utils';
import { postAiJson } from '@/lib/aiApi';
import { toast } from 'sonner';
import type { TopProdutoAgg, ResumoVendaLinha } from '@/types/comercialProdutos';
import type { ProdutoDetalhesPreparados } from '@/hooks/useProdutosPreparados';
import { LoadingIndicator, LoadingState } from '@/components/common/LoadingState';

interface AIInsight {
  title: string;
  produto: string | null;
  value: string;
  insight: string;
  type: 'oportunidade' | 'alerta' | 'destaque' | 'risco';
}

interface PremiumTopProdutosProps {
  produtos: TopProdutoAgg[];
  resumoVendas?: ResumoVendaLinha[];
  mode?: 'receitas' | 'devolucoes';
  selectedMarca: string | null;
  onSelectMarca: (marca: string | null) => void;
  onHoverMarca?: (marca: string | null) => void;
  showInsights?: boolean;
  onDetalhePreparado?: (codigo: string | null) => void;
  detalhePreparado?: ProdutoDetalhesPreparados;
  erroDetalhePreparado?: boolean;
  headerActions?: ReactNode;
  rankingPreparado?: {
    pagina: number;
    tamanho: number;
    somaReceita: number;
    somaQuantidade: number;
    busca: string;
    pesquisar: (text: string) => void;
    status: ReactNode;
  };
}

const PAGE_SIZE = 20;

export function PremiumTopProdutos({
  produtos, resumoVendas = [], mode = 'receitas', selectedMarca, onSelectMarca, showInsights = true,
  onDetalhePreparado, detalhePreparado, erroDetalhePreparado, rankingPreparado, headerActions,
}: PremiumTopProdutosProps) {
  const isDevolucao = mode === 'devolucoes';
  const [busca, setBusca] = useState('');
  const [mostrar, setMostrar] = useState(PAGE_SIZE);
  const [produtoDetalhe, setProdutoDetalhe] = useState<TopProdutoAgg | null>(null);
  const mudarProduto = (produto: TopProdutoAgg | null) => {
    setProdutoDetalhe(produto);
    onDetalhePreparado?.(produto ? String(produto.cod_produto) : null);
  };

  const filtrados = useMemo(() => {
    if (rankingPreparado) return produtos;
    const base = selectedMarca
      ? produtos.filter(p => (p.marca || '').toUpperCase().trim() === selectedMarca.toUpperCase().trim())
      : produtos;
    if (!busca.trim()) return base;
    const q = busca.toLowerCase();
    return base.filter(p =>
      p.descricao.toLowerCase().includes(q) ||
      String(p.cod_produto).toLowerCase().includes(q) ||
      (p.marca || '').toLowerCase().includes(q)
    );
  }, [produtos, selectedMarca, busca, rankingPreparado]);

  const totalReceita = rankingPreparado?.somaReceita ?? filtrados.reduce((a, p) => a + p.faturamento, 0);
  const totalQtd = rankingPreparado?.somaQuantidade ?? filtrados.reduce((a, p) => a + p.quantidade, 0);
  const ticketMedio = filtrados.length > 0 ? totalReceita / filtrados.length : 0;
  const maxFat = filtrados.length > 0 ? Math.max(...filtrados.slice(0, 50).map(p => Math.abs(p.faturamento))) : 1;

  const visiveis = rankingPreparado ? filtrados : filtrados.slice(0, mostrar);
  const rankOffset = rankingPreparado ? rankingPreparado.pagina * rankingPreparado.tamanho : 0;

  // ============= IA INSIGHTS =============
  const [aiInsights, setAiInsights] = useState<AIInsight[]>([]);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiUsedFallback, setAiUsedFallback] = useState(false);

  // Assinatura estável do dataset atual (qtd produtos + receita arredondada + marca)
  const datasetSignature = useMemo(() => {
    const marcaKey = selectedMarca || '__all__';
    return `${marcaKey}::${filtrados.length}::${Math.round(totalReceita)}`;
  }, [selectedMarca, filtrados.length, totalReceita]);

  const cacheKey = `produtos-insights-cache::${datasetSignature}`;

  const buildFallbackInsights = (): AIInsight[] => {
    if (filtrados.length === 0) return [];
    const ordenados = [...filtrados].sort((a, b) => b.faturamento - a.faturamento);
    const top1 = ordenados[0];
    const top5Receita = ordenados.slice(0, 5).reduce((a, p) => a + p.faturamento, 0);
    const concentracao = totalReceita > 0 ? (top5Receita / totalReceita) * 100 : 0;

    const ticketDeCadaProduto = ordenados.map(p => ({
      ...p,
      ticket: p.quantidade > 0 ? p.faturamento / p.quantidade : 0,
    }));
    const premium = [...ticketDeCadaProduto].sort((a, b) => b.ticket - a.ticket)[0];

    const escopo = selectedMarca ? `da marca ${selectedMarca}` : 'do ranking';

    return [
      {
        title: selectedMarca ? `Líder em ${selectedMarca}` : 'Produto líder',
        produto: top1?.descricao || null,
        value: formatCurrency(top1?.faturamento || 0, true),
        insight: `Maior faturamento ${escopo}. Representa ${totalReceita > 0 ? ((top1.faturamento / totalReceita) * 100).toFixed(1) : 0}% do total.`,
        type: 'destaque',
      },
      {
        title: 'Concentração Top 5',
        produto: null,
        value: `${concentracao.toFixed(1)}%`,
        insight: concentracao > 60
          ? `Receita muito concentrada no Top 5 ${escopo} — diversifique o mix para reduzir risco.`
          : `Distribuição saudável de receita ${escopo}.`,
        type: concentracao > 60 ? 'risco' : 'oportunidade',
      },
      {
        title: 'Ticket premium',
        produto: premium?.descricao || null,
        value: formatCurrency(premium?.ticket || 0, true),
        insight: `Maior ticket por unidade ${escopo}. Avalie ampliar mix premium similar.`,
        type: 'oportunidade',
      },
    ];
  };

  const fetchInsights = async (force = false) => {
    if (filtrados.length === 0) return;

    // Cache hit: usa sem chamar a IA
    if (!force) {
      try {
        const cached = sessionStorage.getItem(cacheKey);
        if (cached) {
          const parsed = JSON.parse(cached) as AIInsight[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            setAiInsights(parsed);
            setAiUsedFallback(false);
            return;
          }
        }
      } catch { /* ignore */ }
    }

    setAiLoading(true);
    try {
      const payload = filtrados.slice(0, 60).map(p => ({
        cod_produto: p.cod_produto,
        descricao: p.descricao,
        marca: p.marca,
        faturamento: p.faturamento,
        quantidade: p.quantidade,
      }));
      const data = await postAiJson<{ insights?: AIInsight[]; error?: string }>('produtos-insights', {
        produtos: payload,
        marcaFoco: selectedMarca,
      });
      if (data?.error) throw new Error(data.error);
      if (Array.isArray(data?.insights) && data.insights.length > 0) {
        setAiInsights(data.insights);
        setAiUsedFallback(false);
        try { sessionStorage.setItem(cacheKey, JSON.stringify(data.insights)); } catch { /* ignore quota */ }
      } else {
        throw new Error('Resposta vazia');
      }
    } catch (e: unknown) {
      console.error('produtos-insights error', e);
      setAiInsights(buildFallbackInsights());
      setAiUsedFallback(true);
      toast.error('Análise remota indisponível; mostrando os cálculos locais.');
    } finally {
      setAiLoading(false);
    }
  };

  useEffect(() => {
    if (!showInsights) return;
    if (filtrados.length === 0) {
      setAiInsights([]);
      return;
    }
    // Tenta cache primeiro (instantâneo) e só chama IA se não houver cache para essa assinatura
    let usedCache = false;
    try {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) {
        const parsed = JSON.parse(cached) as AIInsight[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          setAiInsights(parsed);
          setAiUsedFallback(false);
          usedCache = true;
        }
      }
    } catch { /* ignore */ }

    if (!usedCache) {
      // Mostra fallback imediato e dispara IA em background uma única vez por assinatura
      setAiInsights(buildFallbackInsights());
      setAiUsedFallback(true);
      fetchInsights(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasetSignature, showInsights]);



  // Detalhes do produto selecionado (via resumoVendas)
  const detalhesProduto = useMemo(() => {
    if (!produtoDetalhe) return null;
    if (onDetalhePreparado) return detalhePreparado ?? null;
    const cod = String(produtoDetalhe.cod_produto);
    const tipo = isDevolucao ? 'DEVOLUCAO' : 'PEDIDO';
    const linhas = resumoVendas.filter(l => String(l.cod_produto) === cod && l.tipo === tipo);
    const receitaAssinada = linhas.reduce((a, l) => a + l.receita, 0);
    const custoAssinado = linhas.reduce((a, l) => a + l.custo, 0);
    const lucroAssinado = linhas.reduce((a, l) => a + l.lucro, 0);
    const receita = isDevolucao ? Math.abs(receitaAssinada) : receitaAssinada;
    const custo = isDevolucao ? Math.abs(custoAssinado) : custoAssinado;
    const lucro = isDevolucao ? 0 : lucroAssinado;
    const margem = !isDevolucao && receita > 0 ? (lucro / receita) * 100 : 0;

    // Top clientes
    const porCliente = new Map<string, { nome: string; receita: number; pedidos: number }>();
    linhas.forEach(l => {
      const key = l.cliente_razao || `Cliente ${l.cliente_codigo}` || '—';
      const cur = porCliente.get(key) || { nome: key, receita: 0, pedidos: 0 };
      cur.receita += isDevolucao ? Math.abs(l.receita) : l.receita;
      cur.pedidos += 1;
      porCliente.set(key, cur);
    });
    const topClientes = Array.from(porCliente.values()).sort((a, b) => b.receita - a.receita).slice(0, 5);

    // Por mês
    const porMes = new Map<string, number>();
    linhas.forEach(l => {
      const d = new Date(l.data);
      if (isNaN(d.getTime())) return;
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      porMes.set(key, (porMes.get(key) || 0) + (isDevolucao ? Math.abs(l.receita) : l.receita));
    });
    const evolucaoMensal = Array.from(porMes.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([mes, valor]) => ({ mes, valor }));

    // Últimas NFs
    const ultimasNFs = [...linhas]
      .sort((a, b) => (b.data || '').localeCompare(a.data || ''))
      .slice(0, 8);

    return {
      receita, custo, lucro, margem,
      pedidos: linhas.length,
      topClientes, evolucaoMensal, ultimasNFs,
    };
  }, [produtoDetalhe, resumoVendas, isDevolucao, onDetalhePreparado, detalhePreparado]);

  return (
    <div className="min-w-0 max-w-full space-y-4 animate-fade-in">
      {/* Insights estratégicos da IA — substitui totalizadores repetidos */}
      {showInsights && <>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="h-8 w-8 rounded-lg bg-primary/10 border border-primary/30 flex items-center justify-center">
            <Sparkles className="h-4 w-4 text-primary" />
          </div>
          <div>
            <h3 className="text-sm font-bold leading-tight">Insights da IA</h3>
            <p className="text-[11px] text-muted-foreground">
              {aiUsedFallback ? 'Calculados pelos dados' : 'Análise gerada por IA'}
              {selectedMarca && <> · marca <span className="text-primary font-semibold">{selectedMarca}</span></>}
            </p>
          </div>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => fetchInsights(true)}
          disabled={aiLoading || filtrados.length === 0}
          className="h-8 gap-1.5 text-xs"
        >
          {aiLoading
            ? <LoadingIndicator size="sm" className="h-3.5 w-3.5" />
            : <RefreshCw className="h-3.5 w-3.5" />}
          {aiLoading ? 'Gerando…' : 'Atualizar'}
        </Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {aiInsights.length === 0 && aiLoading && (
          <LoadingState message="Carregando insights de produtos" variant="content" className="min-h-32 sm:col-span-3" />
        )}
        {aiInsights.length === 0 && !aiLoading && (
          <Card className="sm:col-span-3 border-dashed border-border/60">
            <CardContent className="p-6 text-center text-sm text-muted-foreground">
              Sem produtos no recorte atual para gerar insights.
            </CardContent>
          </Card>
        )}
        {aiInsights.map((ins, i) => (
          <InsightCard key={i} insight={ins} />
        ))}
      </div>
      </>}


      {/* Card principal premium */}
      <Card className="commercial-table-frame border-border/60 overflow-hidden bg-card">
        <header className={cn('relative border-b border-border/50 bg-card', headerActions ? 'px-2 py-1.5' : 'p-5')}>
          <div className={cn('flex', headerActions ? 'flex-wrap items-center justify-between gap-2' : 'flex-col gap-3 sm:flex-row sm:items-center sm:justify-between')}>
            <div className="flex items-center gap-3">
              <div className="h-11 w-11 rounded-lg bg-primary/10 border border-primary/30 flex items-center justify-center">
                <Trophy className="h-5 w-5 text-primary" />
              </div>
              <div>
                <h3 className="font-bold text-lg leading-tight">{isDevolucao ? 'Ranking de Devoluções' : 'Ranking de Receitas'}</h3>
                <p className="text-xs text-muted-foreground">
                  Clique no nome do produto para ver o detalhamento completo
                  {selectedMarca && <> · marca <span className="text-primary font-semibold">{selectedMarca}</span></>}
                </p>
              </div>
            </div>
            <div className={cn('flex min-w-0 items-center gap-2', headerActions ? 'basis-full flex-wrap justify-end lg:flex-1' : 'w-full sm:w-auto')}>
              <div className={cn('relative', headerActions ? 'min-w-0 flex-[1_1_9rem]' : 'flex-1 sm:w-72')}>
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  aria-label="Buscar no ranking"
                  placeholder="Buscar produto, código ou marca..."
                  value={rankingPreparado?.busca ?? busca}
                  onChange={e => {
                    if (rankingPreparado) rankingPreparado.pesquisar(e.target.value);
                    else { setBusca(e.target.value); setMostrar(PAGE_SIZE); }
                  }}
                  className={cn('bg-background pl-9', headerActions ? 'h-8 text-xs' : 'h-9 text-sm')}
                />
              </div>
              {selectedMarca && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onSelectMarca(null)}
                  className="h-9 gap-1.5 text-xs"
                >
                  <X className="h-3 w-3" /> {selectedMarca}
                </Button>
              )}
              {headerActions}
            </div>
          </div>
        </header>

        <CardContent className="p-0">
          {rankingPreparado?.status ?? (visiveis.length === 0 ? (
            <div className="text-center py-16 text-sm text-muted-foreground">
              Nenhum produto encontrado.
            </div>
          ) : (
            <div className="divide-y divide-border/40">
              {/* Header da lista (desktop) */}
              <div className="commercial-products-column-grid hidden md:grid grid-cols-[56px_1fr_120px_180px_90px] gap-4 px-5 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground bg-muted/40">
                <div>Rank</div>
                <div className="commercial-products-primary-column">Produto</div>
                <div className="text-right">{isDevolucao ? 'Qtd devolvida' : 'Qtd vendida'}</div>
                <div className="text-right">{isDevolucao ? 'Valor devolvido' : 'Receita'}</div>
                <div className="text-right">Share</div>
              </div>

              {visiveis.map((p, i) => {
                const rank = rankOffset + i + 1;
                const share = totalReceita > 0 ? (p.faturamento / totalReceita) * 100 : 0;
                const barPct = (Math.abs(p.faturamento) / maxFat) * 100;
                const isTop3 = rank <= 3;
                const rankIcon = rank === 1 ? <Crown className="h-3.5 w-3.5" />
                  : rank === 2 ? <Medal className="h-3.5 w-3.5" />
                  : rank === 3 ? <Award className="h-3.5 w-3.5" />
                  : null;

                return (
                  <div
                    key={String(p.cod_produto) + i}
                    className={cn(
                      "group px-5 py-3.5 transition-colors relative hover:bg-muted/30",
                      isTop3 && "bg-muted/20",
                    )}
                  >
                    {/* Layout desktop: grid */}
                    <div className="commercial-products-column-grid hidden md:grid grid-cols-[56px_1fr_120px_180px_90px] gap-4 items-center">
                      {/* Rank com ícone para top 3 */}
                      <div className="flex items-center justify-center">
                        <div className={cn(
                          "h-9 w-9 rounded-lg flex items-center justify-center text-sm font-bold tabular-nums border border-border/60",
                          rank === 1 && "bg-amber-500/10 text-amber-600 border-amber-500/35",
                          rank === 2 && "bg-slate-500/10 text-slate-500 border-slate-500/30",
                          rank === 3 && "bg-orange-500/10 text-orange-600 border-orange-500/35",
                          !isTop3 && "bg-muted/70 text-muted-foreground border border-border/60",
                        )}>
                          {rankIcon || rank}
                        </div>
                      </div>

                      {/* Produto - título clicável */}
                      <div className="commercial-products-primary-column min-w-0">
                        <button
                          onClick={() => mudarProduto(p)}
                          className="group/title w-full text-left"
                        >
                          <span className={cn(
                            "font-medium text-sm truncate inline-flex items-center gap-1.5",
                            "text-foreground hover:text-primary transition-colors",
                            "underline-offset-4 hover:underline decoration-primary/40 decoration-1",
                          )} title={`Ver detalhes de ${p.descricao}`}>
                            {p.descricao}
                            <ArrowUpRight className="h-3 w-3 opacity-0 group-hover/title:opacity-100 transition-opacity shrink-0" />
                          </span>
                        </button>
                        <div className="mt-0.5 flex items-center justify-start gap-2">
                          <span className="text-[11px] text-muted-foreground font-mono">#{p.cod_produto}</span>
                          {p.marca && (
                            <button
                              onClick={(e) => { e.stopPropagation(); onSelectMarca(selectedMarca === p.marca ? null : p.marca!); }}
                              className={cn(
                                "text-[11px] px-1.5 py-0.5 rounded-md border transition-colors",
                                selectedMarca === p.marca
                                  ? "bg-primary/15 border-primary/40 text-primary font-semibold"
                                  : "bg-muted/40 border-border/60 text-muted-foreground hover:border-primary/40 hover:text-primary"
                              )}
                            >
                              {p.marca}
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Qtd */}
                      <div className="text-right tabular-nums text-sm font-medium">
                        {formatNumber(p.quantidade)}
                      </div>

                      {/* Faturamento + barra premium */}
                      <div className="text-right">
                        <div className="font-bold text-sm tabular-nums">{formatCurrency(p.faturamento, true)}</div>
                        <div className="h-1.5 mt-1.5 rounded-full bg-muted/60 overflow-hidden">
                          <div
                            className={cn(
                              "h-full rounded-full transition-[width] duration-700",
                              isTop3
                                ? "bg-amber-500"
                                : "bg-primary"
                            )}
                            style={{ width: `${barPct}%` }}
                          />
                        </div>
                      </div>

                      {/* Share */}
                      <div className="text-right">
                        <Badge
                          variant="secondary"
                          className={cn(
                            "tabular-nums text-xs font-semibold",
                            share > 5 && "bg-primary/15 text-primary border-primary/30"
                          )}
                        >
                          {share.toFixed(1)}%
                        </Badge>
                      </div>
                    </div>

                    {/* Layout mobile */}
                    <div className="md:hidden flex items-start gap-3">
                      <div className={cn(
                        "h-9 w-9 rounded-lg flex items-center justify-center text-sm font-bold shrink-0 border border-border/60",
                        rank === 1 && "bg-amber-500/10 text-amber-600 border-amber-500/35",
                        rank === 2 && "bg-slate-500/10 text-slate-500 border-slate-500/30",
                        rank === 3 && "bg-orange-500/10 text-orange-600 border-orange-500/35",
                        !isTop3 && "bg-muted/70 text-muted-foreground border border-border/60",
                      )}>
                        {rankIcon || rank}
                      </div>
                      <div className="flex-1 min-w-0">
                        <button
                          onClick={() => mudarProduto(p)}
                          className="text-left w-full"
                        >
                          <span className="font-medium text-sm leading-tight text-foreground hover:text-primary inline-flex items-center gap-1">
                            {p.descricao}
                            <ArrowUpRight className="h-3 w-3 shrink-0" />
                          </span>
                        </button>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                          #{p.cod_produto}{p.marca ? ` · ${p.marca}` : ''}
                        </div>
                        <div className="flex items-center justify-between mt-2 gap-2">
                          <span className="text-xs text-muted-foreground">
                            {formatNumber(p.quantidade)} un.
                          </span>
                          <span className="font-bold text-sm tabular-nums">
                            {formatCurrency(p.faturamento, true)}
                          </span>
                          <Badge variant="secondary" className="tabular-nums text-[10px]">
                            {share.toFixed(1)}%
                          </Badge>
                        </div>
                        <div className="h-1.5 mt-1.5 rounded-full bg-muted/60 overflow-hidden">
                          <div
                            className={cn(
                              "h-full transition-[width] duration-700",
                              isTop3 ? "bg-amber-500" : "bg-primary"
                            )}
                            style={{ width: `${barPct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ))}

          {/* Footer */}
          {!rankingPreparado && filtrados.length > mostrar && (
            <div className="p-3 border-t border-border/50 flex items-center justify-between bg-muted/20">
              <span className="text-xs text-muted-foreground">
                Mostrando {visiveis.length} de {formatNumber(filtrados.length)} produtos
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setMostrar(m => m + PAGE_SIZE)}
                className="h-8 text-xs"
              >
                Mostrar mais 20
              </Button>
            </div>
          )}
          {!rankingPreparado?.status && filtrados.length > 0 && (rankingPreparado || filtrados.length <= mostrar) && (
            <div className="p-3 border-t border-border/50 text-xs text-muted-foreground text-center bg-muted/20">
              {formatNumber(filtrados.length)} produtos exibidos · {isDevolucao ? 'Total devolvido' : 'Receita total'} {formatCurrency(totalReceita, true)} · {formatNumber(totalQtd)} unidades
            </div>
          )}
        </CardContent>
      </Card>

      {/* DRAWER LATERAL - detalhes do produto */}
      <Sheet open={!!produtoDetalhe} onOpenChange={(open) => !open && mudarProduto(null)}>
        <SheetContent className="commercial-overlay commercial-detail-panel w-full overflow-y-auto sm:max-w-2xl">
          {produtoDetalhe && (
            <>
              <SheetHeader className="pb-4 border-b border-border/50">
                <div className="flex items-start gap-3">
                  <div className="h-12 w-12 rounded-lg bg-primary/10 border border-primary/30 flex items-center justify-center shrink-0">
                    <Package className="h-6 w-6 text-primary" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <SheetTitle className="text-left text-base leading-tight">{produtoDetalhe.descricao}</SheetTitle>
                    <SheetDescription className="flex items-center gap-2 mt-1 text-xs">
                      <span className="font-mono">#{produtoDetalhe.cod_produto}</span>
                      {produtoDetalhe.marca && (
                        <>
                          <span>·</span>
                          <button
                            onClick={() => { onSelectMarca(produtoDetalhe.marca!); mudarProduto(null); }}
                            className="text-primary hover:underline font-medium inline-flex items-center gap-1"
                          >
                            {produtoDetalhe.marca}
                            <ExternalLink className="h-2.5 w-2.5" />
                          </button>
                        </>
                      )}
                      {produtoDetalhe.categoria && <span>· {produtoDetalhe.categoria}</span>}
                    </SheetDescription>
                  </div>
                </div>
              </SheetHeader>

              <div className="space-y-5 py-5">
                {/* KPIs do produto */}
                <div className={cn('grid grid-cols-2 gap-2', isDevolucao ? 'sm:grid-cols-3' : 'sm:grid-cols-4')}>
                  <DetalheKPI
                    label={isDevolucao ? 'Valor devolvido' : 'Receita'}
                    value={formatCurrency(produtoDetalhe.faturamento, true)}
                    color="primary"
                  />
                  <DetalheKPI
                    label={isDevolucao ? 'Quantidade devolvida' : 'Quantidade'}
                    value={formatNumber(produtoDetalhe.quantidade)}
                    color="success"
                  />
                  <DetalheKPI
                    label={isDevolucao ? 'Devoluções' : 'Pedidos'}
                    value={formatNumber(detalhesProduto?.pedidos || produtoDetalhe.pedidos || 0)}
                    color="accent"
                  />
                  {!isDevolucao && <DetalheKPI
                    label="Margem"
                    value={`${(detalhesProduto?.margem || 0).toFixed(1)}%`}
                    color={(detalhesProduto?.margem || 0) > 20 ? 'success' : (detalhesProduto?.margem || 0) > 10 ? 'warning' : 'destructive'}
                  />}
                </div>

                {/* Margem detalhada */}
                {!isDevolucao && detalhesProduto && detalhesProduto.receita > 0 && (
                  <div className="p-3 rounded-lg border border-border/60 bg-muted/20">
                    <div className="text-[11px] uppercase font-semibold text-muted-foreground tracking-wide mb-2 flex items-center gap-1.5">
                      <BarChart3 className="h-3 w-3" /> Rentabilidade
                    </div>
                    <div className="grid grid-cols-3 gap-3 text-sm">
                      <div>
                        <div className="text-[11px] text-muted-foreground">Receita</div>
                        <div className="font-semibold tabular-nums">{formatCurrency(detalhesProduto.receita, true)}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-muted-foreground">Custo</div>
                        <div className="font-semibold tabular-nums text-muted-foreground">{formatCurrency(detalhesProduto.custo, true)}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-muted-foreground">Lucro</div>
                        <div className={cn(
                          "font-semibold tabular-nums",
                          detalhesProduto.lucro >= 0 ? "text-success" : "text-destructive"
                        )}>
                          {formatCurrency(detalhesProduto.lucro, true)}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Top Clientes */}
                {detalhesProduto && detalhesProduto.topClientes.length > 0 && (
                  <div>
                    <h4 className="text-[11px] uppercase font-semibold text-muted-foreground tracking-wide mb-2 flex items-center gap-1.5">
                      <User className="h-3 w-3" /> {isDevolucao ? 'Top 5 clientes com devoluções' : 'Top 5 clientes que compraram'}
                    </h4>
                    <div className="space-y-1.5">
                      {detalhesProduto.topClientes.map((c, i) => {
                        const maxC = detalhesProduto.topClientes[0].receita || 1;
                        const pct = (c.receita / maxC) * 100;
                        return (
                          <div key={i} className="p-2.5 rounded-md border border-border/50 bg-muted/10">
                            <div className="flex items-center justify-between gap-2 mb-1">
                              <span className="text-sm font-medium truncate">{c.nome}</span>
                              <span className="text-sm font-bold tabular-nums shrink-0">{formatCurrency(c.receita, true)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground mb-1">
                              <span>{c.pedidos} {isDevolucao ? (c.pedidos === 1 ? 'devolução' : 'devoluções') : (c.pedidos === 1 ? 'compra' : 'compras')}</span>
                            </div>
                            <div className="h-1 rounded-full bg-muted overflow-hidden">
                              <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Evolução mensal */}
                {detalhesProduto && detalhesProduto.evolucaoMensal.length > 1 && (
                  <div>
                    <h4 className="text-[11px] uppercase font-semibold text-muted-foreground tracking-wide mb-2 flex items-center gap-1.5">
                      <TrendingUp className="h-3 w-3" /> Evolução mensal de {isDevolucao ? 'devoluções' : 'receita'}
                    </h4>
                    <div className="p-3 rounded-lg border border-border/60 bg-muted/10">
                      <Sparkline data={detalhesProduto.evolucaoMensal.map(e => e.valor)} />
                      <div className="flex justify-between text-[10px] text-muted-foreground mt-1.5">
                        <span>{formatMes(detalhesProduto.evolucaoMensal[0].mes)}</span>
                        <span>{formatMes(detalhesProduto.evolucaoMensal[detalhesProduto.evolucaoMensal.length - 1].mes)}</span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Últimas NFs */}
                {detalhesProduto && detalhesProduto.ultimasNFs.length > 0 && (
                  <div>
                    <h4 className="text-[11px] uppercase font-semibold text-muted-foreground tracking-wide mb-2 flex items-center gap-1.5">
                      <FileText className="h-3 w-3" /> Últimas movimentações
                    </h4>
                    <div className="rounded-md border border-border/50 overflow-hidden">
                      <table className="w-full text-xs">
                        <thead className="bg-muted/40 text-[10px] uppercase text-muted-foreground">
                          <tr>
                            <th className="text-left px-2.5 py-1.5 font-semibold">Data</th>
                            <th className="text-left px-2.5 py-1.5 font-semibold">NF</th>
                            <th className="text-left px-2.5 py-1.5 font-semibold">Cliente</th>
                            <th className="text-right px-2.5 py-1.5 font-semibold">Valor</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detalhesProduto.ultimasNFs.map((l, i) => (
                            <tr key={i} className="border-t border-border/40 hover:bg-muted/20">
                              <td className="px-2.5 py-1.5 tabular-nums text-muted-foreground">
                                <span className="inline-flex items-center gap-1">
                                  <Calendar className="h-2.5 w-2.5" />
                                  {l.data ? new Date(l.data).toLocaleDateString('pt-BR') : '—'}
                                </span>
                              </td>
                              <td className="px-2.5 py-1.5 font-mono">{l.num_nf || '—'}</td>
                              <td className="px-2.5 py-1.5 truncate max-w-[180px]">{l.cliente_razao || '—'}</td>
                              <td className={cn(
                                "px-2.5 py-1.5 text-right tabular-nums font-semibold",
                                l.tipo === 'DEVOLUCAO' && "text-destructive"
                              )}>
                                {formatCurrency(isDevolucao ? Math.abs(l.receita) : l.receita, true)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {onDetalhePreparado && !detalhesProduto && (
                  erroDetalhePreparado
                    ? <p role="alert" className="py-4 text-sm text-muted-foreground">Detalhamento por NF indisponível.</p>
                    : <LoadingState message="Carregando detalhes do produto" variant="content" surface={false} />
                )}
                {!onDetalhePreparado && !detalhesProduto?.ultimasNFs.length && resumoVendas.length === 0 && (
                  <p className="text-xs text-muted-foreground text-center py-6">
                    Detalhamento por NF não disponível neste período.
                  </p>
                )}
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
function DetalheKPI({
  label, value, color,
}: { label: string; value: string; color: 'primary' | 'success' | 'accent' | 'warning' | 'destructive' }) {
  return (
    <div className={cn(
      "p-2.5 rounded-lg border bg-card",
      color === 'primary' && "border-primary/30",
      color === 'success' && "border-success/30",
      color === 'accent' && "border-accent/30",
      color === 'warning' && "border-warning/30",
      color === 'destructive' && "border-destructive/30",
    )}>
      <div className="text-[10px] uppercase font-semibold text-muted-foreground tracking-wide">{label}</div>
      <div className={cn(
        "text-base font-bold tabular-nums truncate",
        color === 'primary' && "text-primary",
        color === 'success' && "text-success",
        color === 'accent' && "text-foreground",
        color === 'warning' && "text-warning",
        color === 'destructive' && "text-destructive",
      )}>
        {value}
      </div>
    </div>
  );
}

function Sparkline({ data }: { data: number[] }) {
  if (data.length < 2) return null;
  const max = Math.max(...data);
  const min = Math.min(...data);
  const range = max - min || 1;
  const w = 100;
  const h = 32;
  const points = data.map((v, i) => {
    const x = (i / (data.length - 1)) * w;
    const y = h - ((v - min) / range) * h;
    return `${x},${y}`;
  }).join(' ');

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-10" preserveAspectRatio="none">
      <polyline
        points={points}
        fill="none"
        stroke="hsl(var(--primary))"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function formatMes(ym: string) {
  const [y, m] = ym.split('-');
  const meses = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  return `${meses[Number(m) - 1]}/${y.slice(2)}`;
}

function InsightCard({ insight }: { insight: AIInsight }) {
  const cfg = {
    oportunidade: { icon: Lightbulb, iconBg: 'bg-primary/10 text-primary border-primary/30', border: 'border-primary/30', label: 'Oportunidade' },
    destaque:     { icon: Trophy,    iconBg: 'bg-success/10 text-success border-success/30', border: 'border-success/30', label: 'Destaque' },
    alerta:       { icon: AlertTriangle, iconBg: 'bg-warning/10 text-warning border-warning/30', border: 'border-warning/30', label: 'Alerta' },
    risco:        { icon: Target,    iconBg: 'bg-destructive/10 text-destructive border-destructive/30', border: 'border-destructive/30', label: 'Risco' },
  }[insight.type] ?? { icon: Sparkles, iconBg: 'bg-accent/10 text-accent-foreground border-accent/30', border: 'border-accent/30', label: 'Insight' };
  const Icon = cfg.icon;
  return (
    <Card className={cn('overflow-hidden relative bg-card transition-colors hover:bg-muted/30', cfg.border)}>
      <CardContent className="p-4 relative z-10 flex flex-col gap-2 h-full">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className={cn('h-9 w-9 rounded-lg border flex items-center justify-center shrink-0', cfg.iconBg)}>
              <Icon className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] uppercase font-semibold tracking-wide text-muted-foreground">{cfg.label}</p>
              <p className="text-sm font-bold leading-tight truncate">{insight.title}</p>
            </div>
          </div>
        </div>
        <p className="text-lg font-bold tabular-nums truncate">{insight.value}</p>
        {insight.produto && (
          <p className="text-[11px] text-muted-foreground truncate" title={insight.produto}>
            {insight.produto}
          </p>
        )}
        <p className="text-xs text-foreground/80 leading-snug line-clamp-3">{insight.insight}</p>
      </CardContent>
    </Card>
  );
}
