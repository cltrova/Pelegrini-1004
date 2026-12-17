import { useMemo, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import {
  DollarSign, Target, TrendingUp, TrendingDown, Users, ReceiptText,
  Trophy, AlertTriangle, Sparkles, MapPin, Calendar, Percent, Package
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { formatCurrency, formatNumber, formatPercent } from '@/utils/formatters';
import { postAiJson } from '@/lib/aiApi';
import ReactMarkdown from 'react-markdown';
import { LoadingIndicator } from '@/components/common/LoadingState';
import type { Pedido, Devolucao } from '@/types/comercial';
import type { DetalheVendedorPreparado } from '@/hooks/useProdutosPreparados';

import './VendedorDetailsDialog.css';

interface VendedorRow {
  codigo: string | number;
  nome: string;
  metaMensal: number;
  faturamentoMesAtual: number;
  valorPendente: number;
  valorTotal: number;
  percentualMetaFaturado: number;
  percentualMetaTotal: number;
  diferenca: number;
  status: 'acima' | 'proximo' | 'abaixo';
  metaDiaria: number;
  metaEsperada: number;
  ticketMedio?: number;
}

type PedidoDetalhe = Pick<Pedido, 'tipo' | 'valor_devolucao_real' | 'valor_real' | 'valor_liquido'
  | 'valor_liquido_coluna' | 'valor_bruto' | 'cliente_fantasia' | 'cliente_razao' | 'cliente_uf' | 'data_faturamento'>
  & Partial<Pick<Pedido, 'vendedor_codigo' | 'cliente_codigo' | 'data_pedido'>>
  & { valor_total?: number };

interface Props {
  vendedor: VendedorRow | null;
  ranking: number;
  pedidos: PedidoDetalhe[];
  devolucoes: Devolucao[];
  indicadoresRsys?: { meta?: number; metaCarregando: boolean; aberto?: number; abertoCarregando: boolean };
  detalhePreparado?: { dados?: DetalheVendedorPreparado; falhou: boolean; tentarNovamente: () => void };
  diasUteisNoMes: number;
  diasUteisDecorridos: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function VendedorDetailsDialog({
  vendedor: linha, ranking, pedidos, devolucoes, indicadoresRsys, detalhePreparado,
  diasUteisNoMes, diasUteisDecorridos, open, onOpenChange,
}: Props) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiInsights, setAiInsights] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  const vendedor = useMemo<VendedorRow | null>(() => {
    if (!linha || !indicadoresRsys) return linha;
    const metaMensal = indicadoresRsys.meta ?? 0;
    const metaDiaria = diasUteisNoMes > 0 ? metaMensal / diasUteisNoMes : 0;
    const metaEsperada = metaDiaria * diasUteisDecorridos;
    const valorPendente = indicadoresRsys.aberto ?? 0;
    const valorTotal = linha.faturamentoMesAtual + valorPendente;
    const percentualMetaFaturado = metaMensal > 0 ? linha.faturamentoMesAtual / metaMensal * 100 : 0;
    return {
      ...linha, metaMensal, metaDiaria, metaEsperada, valorPendente, valorTotal, percentualMetaFaturado,
      percentualMetaTotal: metaMensal > 0 ? valorTotal / metaMensal * 100 : 0,
      diferenca: linha.faturamentoMesAtual - metaEsperada,
      status: percentualMetaFaturado >= 100 ? 'acima' : percentualMetaFaturado >= 90 ? 'proximo' : 'abaixo',
    };
  }, [linha, indicadoresRsys, diasUteisNoMes, diasUteisDecorridos]);

  const resumo = useMemo(() => {
    if (!vendedor) return null;
    if (detalhePreparado) return detalhePreparado.dados ?? null;
    const pedidosV = pedidos.filter(p => String(p.vendedor_codigo) === String(vendedor.codigo));
    const devsV = devolucoes.filter(d => String(d.vendedor_codigo) === String(vendedor.codigo));

    const pedidosOnly = pedidosV.filter(p => p.tipo !== 'DEVOLUCAO');
    // Devoluções: o pipeline unifica tudo em `pedidos` com tipo=DEVOLUCAO.
    // Se o array unificado tiver devoluções, usamos ele; senão, caímos no array legado `devsV`.
    const devsUnificadas = pedidosV.filter(p => p.tipo === 'DEVOLUCAO');
    const totalDevolucoes = devsUnificadas.length > 0
      ? devsUnificadas.reduce((s, d) => s + Math.abs(Number(d.valor_devolucao_real ?? d.valor_real ?? d.valor_liquido ?? d.valor_total ?? 0)), 0)
      : devsV.reduce((s, d) => s + Math.abs(d.valor_total || d.valor_liquido || 0), 0);
    const qtdPedidos = pedidosOnly.length;
    const qtdDevolucoes = devsUnificadas.length > 0 ? devsUnificadas.length : devsV.length;

    // Valor por linha: prioriza valor_liquido (faturado), mas cai para valor_real/valor_liquido_coluna/valor_bruto
    // quando o pedido ainda não foi faturado (sem data_faturamento), evitando Top 5 zerado.
    const valorLinha = (p: PedidoDetalhe) => {
      const v = Math.abs(p.valor_liquido || 0);
      if (v > 0) return v;
      return Math.abs(p.valor_real || p.valor_liquido_coluna || p.valor_bruto || 0);
    };

    // Clientes únicos
    const clientesMap = new Map<string, { nome: string; uf?: string; valor: number; pedidos: number }>();
    for (const p of pedidosOnly) {
      const key = String(p.cliente_codigo ?? '').trim();
      if (!key) continue;
      const nome = p.cliente_fantasia || p.cliente_razao || `Cliente ${key}`;
      const cur = clientesMap.get(key) || { nome, uf: p.cliente_uf, valor: 0, pedidos: 0 };
      cur.valor += valorLinha(p);
      cur.pedidos += 1;
      clientesMap.set(key, cur);
    }
    const topClientes = Array.from(clientesMap.values()).sort((a, b) => b.valor - a.valor).slice(0, 5);
    const qtdClientes = clientesMap.size;

    // UFs
    const ufMap = new Map<string, number>();
    for (const p of pedidosOnly) {
      const uf = p.cliente_uf || '—';
      ufMap.set(uf, (ufMap.get(uf) || 0) + valorLinha(p));
    }
    const topUFs = Array.from(ufMap.entries()).map(([uf, valor]) => ({ uf, valor })).sort((a, b) => b.valor - a.valor).slice(0, 5);

    // Faturado por dia (top dias)
    const diaMap = new Map<string, number>();
    for (const p of pedidosOnly) {
      const data = (p.data_faturamento || p.data_pedido || '').toString().substring(0, 10);
      if (!data) continue;
      diaMap.set(data, (diaMap.get(data) || 0) + valorLinha(p));
    }
    const diasAtivos = diaMap.size;
    const melhorDia = Array.from(diaMap.entries()).sort((a, b) => b[1] - a[1])[0] ?? null;
    return { qtdPedidos, qtdDevolucoes, topClientes, qtdClientes, topUFs, diasAtivos, melhorDia, totalDevolucoes };
  }, [vendedor, pedidos, devolucoes, detalhePreparado]);

  const stats = useMemo(() => {
    if (!vendedor || !resumo) return null;
    const ticket = resumo.qtdPedidos > 0 ? vendedor.faturamentoMesAtual / resumo.qtdPedidos : 0;
    const taxaDevolucao = vendedor.faturamentoMesAtual > 0 ? (resumo.totalDevolucoes / vendedor.faturamentoMesAtual) * 100 : 0;
    const mediaDiaria = diasUteisDecorridos > 0 ? vendedor.faturamentoMesAtual / diasUteisDecorridos : 0;
    const projecaoFimMes = mediaDiaria * diasUteisNoMes;
    const gapMeta = vendedor.metaMensal - vendedor.faturamentoMesAtual;
    const diasRestantes = Math.max(0, diasUteisNoMes - diasUteisDecorridos);
    const ritmoNecessario = diasRestantes > 0 ? gapMeta / diasRestantes : 0;

    return {
      ...resumo, ticket, taxaDevolucao, mediaDiaria, projecaoFimMes, gapMeta, diasRestantes, ritmoNecessario,
    };
  }, [vendedor, resumo, diasUteisNoMes, diasUteisDecorridos]);

  const gerarInsightsIA = async () => {
    if (!vendedor || !stats) return;
    setAiLoading(true);
    setAiError(null);
    setAiInsights(null);
    try {
      const contexto = {
        vendedor: {
          nome: vendedor.nome,
          ranking,
          meta_mensal: indicadoresRsys && indicadoresRsys.meta === undefined ? null : Math.round(vendedor.metaMensal),
          faturado: Math.round(vendedor.faturamentoMesAtual),
          valor_em_aberto: indicadoresRsys && indicadoresRsys.aberto === undefined ? null : Math.round(vendedor.valorPendente),
          atingimento_pct: +vendedor.percentualMetaFaturado.toFixed(1),
          status: vendedor.status,
          ticket_medio: Math.round(stats.ticket),
          qtd_pedidos: stats.qtdPedidos,
          qtd_clientes: stats.qtdClientes,
          qtd_devolucoes: stats.qtdDevolucoes,
          total_devolucoes: Math.round(stats.totalDevolucoes),
          taxa_devolucao_pct: +stats.taxaDevolucao.toFixed(2),
          media_diaria: Math.round(stats.mediaDiaria),
          projecao_fim_mes: Math.round(stats.projecaoFimMes),
          gap_meta: Math.round(stats.gapMeta),
          dias_restantes: stats.diasRestantes,
          ritmo_necessario_dia: Math.round(stats.ritmoNecessario),
          top_clientes: stats.topClientes.map(c => ({ nome: c.nome, uf: c.uf, valor: Math.round(c.valor), pedidos: c.pedidos })),
          top_estados: stats.topUFs.map(u => ({ uf: u.uf, valor: Math.round(u.valor) })),
        },
      };
      const prompt = `Analise este vendedor de forma MUITO RESUMIDA e direto ao ponto. Responda em markdown com 3 seções curtas:

1. **📊 Diagnóstico** — 1 frase com status (faturado, % meta, gap, ritmo/dia necessário).
2. **⚠️ Riscos** — no máximo 2 bullets de 1 linha cada, só os pontos mais críticos.
3. **🎯 Ações** — no máximo 3 bullets de 1 linha cada, práticos para bater a meta.

Sem introduções, sem rodeios, sem repetir dados óbvios. Use números apenas quando essenciais.`;

      const data = await postAiJson<{ reply?: string }>('comercial-ai-chat', {
        messages: [{ role: 'user', content: prompt }],
        contexto,
      });
      setAiInsights(data?.reply || 'Sem resposta.');
    } catch (e: unknown) {
      setAiError(e instanceof Error ? e.message : String(e));
    } finally {
      setAiLoading(false);
    }
  };

  if (!vendedor) return null;
  const temMeta = !indicadoresRsys || vendedor.metaMensal > 0;
  const metaFormatada = temMeta ? formatCurrency(vendedor.metaMensal)
    : indicadoresRsys?.metaCarregando ? 'Consultando…'
    : indicadoresRsys?.meta === 0 ? 'Meta não localizada' : 'Indisponível';
  const abertoFormatado = !indicadoresRsys || indicadoresRsys.aberto !== undefined
    ? formatCurrency(vendedor.valorPendente) : indicadoresRsys.abertoCarregando ? 'Consultando…' : 'Indisponível';
  if (!stats && !detalhePreparado) return null;
  const statusLabel = {
    acima: 'Acima da meta',
    proximo: 'Próximo da meta',
    abaixo: 'Abaixo da meta',
  }[vendedor.status];
  const percentual = vendedor.percentualMetaFaturado;
  const progressoVisual = Math.max(0, Math.min(100, percentual));
  const toneAtingimento = percentual >= 100 ? 'positive' : percentual >= 80 ? 'warning' : 'negative';
  const temValorEmAberto = !indicadoresRsys || indicadoresRsys.aberto !== undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="commercial-vendedor-dialog"
        closeLabel="Fechar detalhes do vendedor"
        onOpenAutoFocus={event => {
          if (!titleRef.current) return;
          event.preventDefault();
          titleRef.current.focus({ preventScroll: true });
        }}
      >
        <DialogHeader className="vendedor-dialog-header">
          <div className="vendedor-dialog-rank" data-podium={ranking <= 3 ? ranking : undefined} aria-label={'Posição ' + ranking + ' no ranking'}>
            #{ranking}
          </div>
          <DialogTitle ref={titleRef} tabIndex={-1} className="vendedor-dialog-title">{vendedor.nome}</DialogTitle>
          <DialogDescription className="sr-only">Desempenho do vendedor no período selecionado</DialogDescription>
          {temMeta && <span className="vendedor-dialog-status" data-status={vendedor.status}>{statusLabel}</span>}
        </DialogHeader>

        <div className="vendedor-dialog-body" role="region" aria-label="Indicadores do vendedor" tabIndex={0}>
          {(stats || indicadoresRsys) && (
            <dl className="vendedor-dialog-grid vendedor-dialog-overview">
              <KPI icon={DollarSign} label="Faturado" value={formatCurrency(vendedor.faturamentoMesAtual)} tone="positive" />
              <KPI icon={Target} label="Meta" value={metaFormatada} tone="primary" unavailable={!temMeta} />
              <KPI icon={Percent} label="Atingimento" value={temMeta ? formatPercent(percentual) : '—'} tone={toneAtingimento} unavailable={!temMeta} />
              <KPI icon={ReceiptText} label="Em aberto" value={abertoFormatado} tone="warning" unavailable={!temValorEmAberto} />
            </dl>
          )}

          {stats ? (
            <>
              {temMeta && (
                <section className="vendedor-dialog-panel vendedor-dialog-goal">
                  <div className="vendedor-dialog-section-header">
                    <h3><Target aria-hidden="true" /> Progresso da meta</h3>
                    <div className="vendedor-dialog-numbers vendedor-dialog-goal-total">
                      <strong>{formatCurrency(vendedor.faturamentoMesAtual)}</strong>
                      <span> / {formatCurrency(vendedor.metaMensal)}</span>
                    </div>
                  </div>
                  <Progress
                    className="vendedor-dialog-meter"
                    value={progressoVisual}
                    aria-label="Progresso da meta"
                    aria-valuenow={progressoVisual}
                    aria-valuetext={formatPercent(percentual)}
                  />
                  <dl className="vendedor-dialog-grid vendedor-dialog-goal-metrics">
                    <KPI label="Meta diária" value={formatCurrency(vendedor.metaDiaria)} />
                    <KPI label="Meta esperada hoje" value={formatCurrency(vendedor.metaEsperada)} />
                    <KPI label="Diferença" value={formatCurrency(vendedor.diferenca)} tone={vendedor.diferenca < 0 ? 'negative' : 'positive'} />
                    <KPI label="Projeção fim do mês" value={formatCurrency(stats.projecaoFimMes)} />
                  </dl>
                </section>
              )}

              <section className="vendedor-dialog-panel">
                <div className="vendedor-dialog-section-header">
                  <h3><Package aria-hidden="true" /> Operação no período</h3>
                </div>
                <dl className="vendedor-dialog-grid vendedor-dialog-operation">
                  <KPI icon={ReceiptText} label="Pedidos" value={String(stats.qtdPedidos)} />
                  <KPI icon={Users} label="Clientes" value={String(stats.qtdClientes)} />
                  <KPI icon={TrendingUp} label="Ticket médio" value={formatCurrency(stats.ticket)} />
                  <KPI icon={Calendar} label="Dias ativos" value={stats.diasAtivos + ' / ' + diasUteisDecorridos} />
                  <KPI icon={TrendingDown} label="Devoluções" value={formatCurrency(stats.totalDevolucoes)} tone="negative" />
                  <KPI icon={Percent} label="Taxa de devolução" value={formatNumber(stats.taxaDevolucao, 2) + '%'} tone={stats.taxaDevolucao > 5 ? 'negative' : 'positive'} />
                  <KPI icon={TrendingUp} label="Média/dia útil" value={formatCurrency(stats.mediaDiaria)} />
                  <KPI icon={AlertTriangle} label="Ritmo p/ meta" value={temMeta && stats.ritmoNecessario > 0 ? formatCurrency(stats.ritmoNecessario) + '/d' : '—'} tone="warning" />
                </dl>
              </section>

              <div className="vendedor-dialog-breakdown" data-with-states={stats.topUFs.length > 0}>
                <section className="vendedor-dialog-panel">
                  <div className="vendedor-dialog-section-header">
                    <h3><Trophy aria-hidden="true" /> Top 5 clientes</h3>
                  </div>
                  {stats.topClientes.length === 0 ? (
                    <p className="vendedor-dialog-muted">Sem pedidos no período.</p>
                  ) : (
                    <ol className="vendedor-dialog-list">
                      {stats.topClientes.map((cliente, index) => {
                        const participacao = vendedor.faturamentoMesAtual > 0 ? cliente.valor / vendedor.faturamentoMesAtual * 100 : null;
                        return (
                          <li key={index} className="vendedor-dialog-client">
                            <span className="vendedor-dialog-numbers vendedor-dialog-position" aria-hidden="true">{index + 1}</span>
                            <div className="vendedor-dialog-client-data">
                              <strong>{cliente.nome}</strong>
                              <span>{cliente.uf || '—'} · {cliente.pedidos} {cliente.pedidos === 1 ? 'pedido' : 'pedidos'}</span>
                            </div>
                            <div className="vendedor-dialog-numbers vendedor-dialog-client-value">
                              <strong>{formatCurrency(cliente.valor)}</strong>
                              {participacao !== null && <span>{formatPercent(participacao)}</span>}
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </section>

                {stats.topUFs.length > 0 && (
                  <section className="vendedor-dialog-panel">
                    <div className="vendedor-dialog-section-header">
                      <h3><MapPin aria-hidden="true" /> Distribuição por estado</h3>
                    </div>
                    <dl className="vendedor-dialog-list">
                      {stats.topUFs.map(({ uf, valor }) => (
                        <div className="vendedor-dialog-state" key={uf}>
                          <dt>{uf}</dt>
                          <dd className="vendedor-dialog-numbers">{formatCurrency(valor)}</dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                )}
              </div>

              <section className="vendedor-dialog-panel">
                <div className="vendedor-dialog-section-header">
                  <h3><Sparkles aria-hidden="true" /> Insights da IA</h3>
                  <Button variant="outline" size="sm" onClick={gerarInsightsIA} disabled={aiLoading}>
                    {aiLoading ? <><LoadingIndicator size="sm" className="h-3.5 w-3.5 mr-2" /> Analisando...</> : <><Sparkles className="h-3.5 w-3.5 mr-2" /> {aiInsights ? 'Gerar novamente' : 'Gerar análise'}</>}
                  </Button>
                </div>
                {aiError && <p className="vendedor-dialog-message" role="alert">{aiError}</p>}
                {aiInsights && (
                  <div className="prose prose-sm dark:prose-invert max-w-none">
                    <ReactMarkdown>{aiInsights}</ReactMarkdown>
                  </div>
                )}
              </section>
            </>
          ) : (
            <div className="vendedor-dialog-panel vendedor-dialog-feedback">
              {detalhePreparado?.falhou ? (
                <>
                  <p className="vendedor-dialog-message" role="alert">Não foi possível carregar o detalhe do vendedor.</p>
                  <Button variant="outline" size="sm" onClick={detalhePreparado.tentarNovamente}>Tentar novamente</Button>
                </>
              ) : (
                <p className="vendedor-dialog-muted" role="status">Carregando detalhe do vendedor…</p>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function KPI({
  icon: Icon, label, value, tone, unavailable = false,
}: {
  icon?: LucideIcon;
  label: string;
  value: string;
  tone?: 'primary' | 'positive' | 'warning' | 'negative';
  unavailable?: boolean;
}) {
  return (
    <div className="vendedor-dialog-metric" data-tone={unavailable ? undefined : tone} data-unavailable={unavailable}>
      <dt>{Icon && <Icon aria-hidden="true" />}{label}</dt>
      <dd className="vendedor-dialog-numbers">{value}</dd>
    </div>
  );
}
