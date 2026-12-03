import { useState, useRef, useEffect, useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Bot, Send, User, Lightbulb, MessageSquare, RefreshCw, TrendingUp, TrendingDown, AlertTriangle, Package, ShoppingCart, BarChart3, Brain, Sparkles, Save, Check, ChevronDown, ChevronUp, DollarSign, Tags, Factory, Boxes, FileText, FileDown, Download, Mic, MicOff, Zap } from 'lucide-react';
import { LoadingIndicator, LoadingState } from '@/components/common/LoadingState';
import { EstoqueRecord, GiroRecord } from '@/types/estoque';
import { supabase } from '@/integrations/supabase/client';
import { postAiJson } from '@/lib/aiApi';
import ReactMarkdown from 'react-markdown';
import { fetchPreparedStockAssistant, PreparedStockError } from '@/hooks/estoquePreparado';
import { useOrigemVigente } from '@/hooks/useOrigemVigente';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { resolveCodEmpresaBiParam } from '@/utils/filialEndpoint';
import { toast } from 'sonner';
import type { DocumentData } from '@/utils/documentGenerator';
import { EstoqueInsights } from './EstoqueInsights';
import { buildContext } from './estoque/assistantContext';
import { EstoqueDataViewport, EstoqueToolbar } from './estoque/EstoqueWorkspace';

interface Message {
  role: 'user' | 'assistant';
  content: string;
  document?: DocumentData;
  sourceLabel?: string;
  periodLabel?: string;
}

interface Insight {
  category: string;
  title: string;
  description: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
  details: string;
}

interface Props {
  giroData: GiroRecord[];
  estoqueData: EstoqueRecord[];
  now?: Date;
  preparada?: boolean;
  onProductAction?: (productCode: string) => void;
}

const CHAT_SOURCE_LABEL = 'estoque atual e movimentacoes';
const CHAT_PERIOD_LABEL = 'estoque atual e movimentacoes disponiveis dos ultimos 90 dias';
const ASSISTANT_SUGGESTIONS = [
  { label: 'Risco de ruptura', question: 'Quais produtos apresentam risco de ruptura?' },
  { label: 'Capital parado', question: 'Onde esta o maior capital parado no estoque?' },
  { label: 'Sem venda ha 90 dias', question: 'Quais produtos estao sem venda ha mais de 90 dias?' },
  { label: 'Atencao de compra semanal', question: 'Quais compras precisam de atencao nesta semana?' },
  { label: 'Transferir ou promover', question: 'Quais produtos sao candidatos a transferencia ou promocao?' },
  { label: 'Resumo diario', question: 'Apresente um resumo das principais decisoes de estoque de hoje.' },
] as const;

async function exportAssistantPdf(document: DocumentData) {
  const { generatePDF } = await import('@/utils/documentGenerator');
  await generatePDF(document);
}

async function exportAssistantDocx(document: DocumentData) {
  const { generateDOCX } = await import('@/utils/documentGenerator');
  await generateDOCX(document);
}

const SEVERITY_STYLES = {
  critical: 'border-red-500/30 bg-red-500/5',
  warning: 'border-amber-500/30 bg-amber-500/5',
  success: 'border-emerald-500/30 bg-emerald-500/5',
  info: 'border-blue-500/30 bg-blue-500/5',
};

const SEVERITY_ICON_STYLES = {
  critical: 'text-red-500 bg-red-500/15',
  warning: 'text-amber-500 bg-amber-500/15',
  success: 'text-emerald-500 bg-emerald-500/15',
  info: 'text-blue-500 bg-blue-500/15',
};

const CATEGORY_ICONS: Record<string, React.ReactNode> = {
  giro: <RefreshCw className="h-5 w-5" />,
  custo: <TrendingDown className="h-5 w-5" />,
  ruptura: <AlertTriangle className="h-5 w-5" />,
  excesso: <Package className="h-5 w-5" />,
  compra: <ShoppingCart className="h-5 w-5" />,
  performance: <TrendingUp className="h-5 w-5" />,
  abc: <BarChart3 className="h-5 w-5" />,
  default: <Lightbulb className="h-5 w-5" />,
};

const INSIGHT_CATEGORIES = [
  { id: 'todos', label: 'Todos', icon: <Lightbulb className="h-4 w-4" /> },
  { id: 'critical', label: 'Críticos', icon: <AlertTriangle className="h-4 w-4" /> },
  { id: 'compra', label: 'Compras', icon: <ShoppingCart className="h-4 w-4" /> },
  { id: 'giro', label: 'Vendas/Giro', icon: <RefreshCw className="h-4 w-4" /> },
  { id: 'custo', label: 'Custos', icon: <DollarSign className="h-4 w-4" /> },
  { id: 'performance', label: 'Marcas', icon: <Tags className="h-4 w-4" /> },
  { id: 'excesso', label: 'Excesso', icon: <Boxes className="h-4 w-4" /> },
  { id: 'ruptura', label: 'Rupturas', icon: <Factory className="h-4 w-4" /> },
  { id: 'abc', label: 'Curva ABC', icon: <BarChart3 className="h-4 w-4" /> },
];

// ==================== INSIGHTS TAB ====================
function InsightsTab({ estoqueData, giroData, now }: Props) {
  const [insights, setInsights] = useState<Insight[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [lastGenerated, setLastGenerated] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState('todos');
  const [expandedInsight, setExpandedInsight] = useState<number | null>(null);

  const generateInsights = async () => {
    if (isLoading) return;
    setIsLoading(true);
    try {
      const context = buildContext(estoqueData, giroData, now);
      const result = await postAiJson<{ insights?: Insight[] }>('assistente-estoque-insights', { context });
      setInsights(result.insights || []);
      setLastGenerated(new Date().toLocaleString('pt-BR'));
    } catch (error) {
      console.error('Erro ao gerar insights:', error);
      toast.error('Erro ao gerar insights');
    } finally {
      setIsLoading(false);
    }
  };

  const filteredInsights = activeCategory === 'todos'
    ? insights
    : activeCategory === 'critical'
      ? insights.filter(i => i.severity === 'critical')
      : insights.filter(i => i.category === activeCategory);

  const categoryCounts = INSIGHT_CATEGORIES.map(cat => ({
    ...cat,
    count: cat.id === 'todos'
      ? insights.length
      : cat.id === 'critical'
        ? insights.filter(i => i.severity === 'critical').length
        : insights.filter(i => i.category === cat.id).length,
  }));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Lightbulb className="h-4 w-4 text-amber-500" />
            Insights do Estoque
          </h3>
          {lastGenerated && (
            <p className="text-xs text-muted-foreground mt-0.5">Atualizado em {lastGenerated}</p>
          )}
        </div>
        <Button aria-busy={isLoading || undefined} variant="outline" size="sm" onClick={generateInsights} disabled={isLoading} className="min-w-32 gap-2">
          {isLoading ? <LoadingIndicator size="sm" /> : <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />}
          {insights.length > 0 ? 'Atualizar' : 'Gerar Insights'}
        </Button>
      </div>

      {insights.length === 0 && !isLoading ? (
        <div className="text-center py-8 space-y-2">
          <Lightbulb className="h-8 w-8 text-muted-foreground/30 mx-auto" />
          <p className="text-sm text-muted-foreground">Clique em "Gerar Insights" para analisar seu estoque</p>
          <p className="text-xs text-muted-foreground">A análise avalia giro, custos, fornecedores, rupturas e mais</p>
        </div>
      ) : isLoading && insights.length === 0 ? (
        <LoadingState
          className="bg-transparent py-8"
          message="Analisando insights do estoque"
          variant="content"
        />
      ) : (
        <>
          {/* Category filter chips */}
          <div className="flex flex-wrap gap-1.5">
            {categoryCounts.filter(c => c.count > 0 || c.id === 'todos').map(cat => (
              <button
                key={cat.id}
                onClick={() => setActiveCategory(cat.id)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors border ${
                  activeCategory === cat.id
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-600 dark:text-amber-400'
                    : 'bg-muted/50 border-border hover:bg-muted text-muted-foreground'
                }`}
              >
                {cat.icon}
                {cat.label}
                {cat.count > 0 && (
                  <Badge variant="secondary" className="h-4 min-w-4 px-1 text-[10px]">{cat.count}</Badge>
                )}
              </button>
            ))}
          </div>

          {/* Insights grid */}
          <div className="divide-y divide-border/70">
            {filteredInsights.map((insight, i) => (
              <article
                key={i}
                className={`operational-action-row cursor-pointer px-1 py-3 transition-colors duration-150 hover:bg-muted/30 ${SEVERITY_STYLES[insight.severity] || SEVERITY_STYLES.info}`}
                onClick={() => setExpandedInsight(expandedInsight === i ? null : i)}
              >
                <div className="space-y-2">
                  <div className="flex items-start gap-3">
                    <div className={`h-9 w-9 rounded-lg flex items-center justify-center shrink-0 ${SEVERITY_ICON_STYLES[insight.severity] || SEVERITY_ICON_STYLES.info}`}>
                      {CATEGORY_ICONS[insight.category] || CATEGORY_ICONS.default}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold leading-tight">{insight.title}</p>
                      <p className="text-xs text-muted-foreground mt-1">{insight.description}</p>
                    </div>
                    {insight.details && (
                      expandedInsight === i
                        ? <ChevronUp className="h-4 w-4 text-muted-foreground shrink-0" />
                        : <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
                    )}
                  </div>
                  {expandedInsight === i && insight.details && (
                    <div className="pl-12 text-xs text-muted-foreground leading-relaxed border-t border-border/50 pt-2 mt-2">
                      <ReactMarkdown>{insight.details}</ReactMarkdown>
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ==================== CHAT TAB ====================
function ChatTab({ estoqueData, giroData, now, preparada, contextoPreparado, customPrompt, codEmpresaBi, credits, onCreditUsed }: Props & { contextoPreparado?: string; customPrompt: string; codEmpresaBi: string; credits: { used: number; limit: number }; onCreditUsed: () => void | Promise<void> }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [failedConversation, setFailedConversation] = useState<Message[] | null>(null);
  const [creditWarning, setCreditWarning] = useState<string | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isActiveRef = useRef(true);

  useEffect(() => {
    if (messages.length > 0 && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      isActiveRef.current = false;
      if (timerRef.current) clearInterval(timerRef.current);
      if (mediaRecorderRef.current?.state === 'recording') {
        mediaRecorderRef.current.stop();
      }
    };
  }, []);

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream, { mimeType: 'audio/webm' });
      mediaRecorderRef.current = mediaRecorder;
      chunksRef.current = [];

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      mediaRecorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
        setRecordingTime(0);
        setIsRecording(false);

        const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
        if (blob.size < 1000) return; // too short

        setIsTranscribing(true);
        try {
          const formData = new FormData();
          formData.append('file', blob, 'audio.webm');

          const result = await postAiJson<{ text?: string }>('transcribe-audio', formData);
          if (result.text) {
            setInput(prev => prev ? `${prev} ${result.text}` : result.text);
          }
        } catch (err) {
          console.error('Erro transcrição:', err);
          toast.error('Erro ao transcrever áudio');
        } finally {
          setIsTranscribing(false);
        }
      };

      mediaRecorder.start(250);
      setIsRecording(true);
      setRecordingTime(0);
      timerRef.current = setInterval(() => setRecordingTime(t => t + 1), 1000);
    } catch (err) {
      console.error('Erro microfone:', err);
      toast.error('Não foi possível acessar o microfone');
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current?.state === 'recording') {
      mediaRecorderRef.current.stop();
    }
  };

  const formatTime = (s: number) => `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`;

  const sendMessage = async (suggestedQuestion?: string, retryConversation?: Message[]) => {
    const userMessage = suggestedQuestion?.trim() || input.trim();
    if ((!userMessage && !retryConversation) || isLoading) return;
    if (preparada && !contextoPreparado) {
      toast.error('Aguarde a atualização dos dados do estoque.');
      return;
    }

    // Check credit limit
    if (credits.used >= credits.limit) {
      toast.error('Limite de créditos atingido para este mês');
      return;
    }

    const conversation = retryConversation ?? [...messages, { role: 'user' as const, content: userMessage }];
    if (!retryConversation) {
      setInput('');
      setMessages(conversation);
    }
    setFailedConversation(null);
    setCreditWarning(null);
    setIsLoading(true);

    try {
      const context = contextoPreparado ?? buildContext(estoqueData, giroData, now);
      const result = await postAiJson<{ response: string; document?: DocumentData }>('assistente-estoque', {
        messages: conversation.map(({ role, content }) => ({ role, content })),
        context,
        customPrompt,
      });
      if (!isActiveRef.current) return;
      setMessages(prev => [...prev, { 
        role: 'assistant', 
        content: result.response,
        document: result.document || undefined,
        sourceLabel: CHAT_SOURCE_LABEL,
        periodLabel: CHAT_PERIOD_LABEL,
      }]);

    } catch (error: unknown) {
      if (!isActiveRef.current) return;
      console.error('Erro ao enviar mensagem:', error);
      setFailedConversation(conversation);
      setIsLoading(false);
      return;
    }

    setIsLoading(false);
    if (codEmpresaBi) {
      try {
        await supabase.rpc('increment_assistant_credit', { p_cod_empresa_bi: codEmpresaBi });
        await onCreditUsed();
      } catch (error: unknown) {
        console.error('Erro ao contabilizar credito do assistente:', error);
        setCreditWarning('Resposta entregue, mas o uso de credito nao foi atualizado.');
      }
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scrollRef} data-testid="stock-assistant-history" className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3">
        {messages.length === 0 && (
          <div className="mx-auto w-full max-w-4xl space-y-3 py-4">
            <p className="text-sm font-medium">Consultas rapidas</p>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {ASSISTANT_SUGGESTIONS.map(({ label, question }) => (
                <button key={label} aria-label={label} data-testid="stock-assistant-suggestion" onClick={() => sendMessage(question)}
                  className="min-h-10 border border-border bg-card px-3 py-2 text-left text-xs font-medium transition-colors hover:border-primary/50 hover:bg-accent">
                  {label}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">As respostas usam o estoque atual e as movimentacoes disponiveis.</p>
          </div>
        )}
        {messages.map((msg, i) => (
          <div key={i} className={`flex gap-3 ${msg.role === 'user' ? 'justify-end' : ''}`}>
            {msg.role === 'assistant' && (
              <div className="h-8 w-8 rounded-full bg-amber-500/20 flex items-center justify-center shrink-0">
                <Bot className="h-4 w-4 text-amber-500" />
              </div>
            )}
            <div className={`max-w-[80%] rounded-lg p-3 text-sm ${
              msg.role === 'user' ? 'bg-primary text-primary-foreground' : 'bg-muted'
            }`}>
              {msg.role === 'assistant' ? (
                <div className="space-y-3">
                  {msg.content && (
                    <div className="prose prose-sm dark:prose-invert max-w-none">
                      <ReactMarkdown>{msg.content}</ReactMarkdown>
                    </div>
                  )}
                  {msg.sourceLabel && msg.periodLabel && (
                    <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
                      <span>Fonte: {msg.sourceLabel}</span>
                      <span>Periodo: {msg.periodLabel}</span>
                    </div>
                  )}
                  {msg.document && (
                    <div className="border border-amber-500/30 bg-amber-500/5 rounded-lg p-3 space-y-2">
                      <div className="flex items-center gap-2">
                        <FileText className="h-4 w-4 text-amber-500" />
                        <span className="text-xs font-semibold">{msg.document.titulo}</span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {msg.document.itens?.length || 0} itens
                        {msg.document.total_valor ? ` · R$ ${msg.document.total_valor.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}` : ''}
                      </p>
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" className="gap-1.5 text-xs h-7" onClick={() => void exportAssistantPdf(msg.document!)}>
                          <FileDown className="h-3 w-3" /> PDF
                        </Button>
                        <Button size="sm" variant="outline" className="gap-1.5 text-xs h-7" onClick={() => void exportAssistantDocx(msg.document!)}>
                          <Download className="h-3 w-3" /> Word
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              ) : msg.content}
            </div>
            {msg.role === 'user' && (
              <div className="h-8 w-8 rounded-full bg-primary/20 flex items-center justify-center shrink-0">
                <User className="h-4 w-4 text-primary" />
              </div>
            )}
          </div>
        ))}
        {failedConversation && !isLoading && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border border-red-500/30 bg-red-500/5 px-3 py-2">
            <p className="text-sm text-red-700 dark:text-red-300">Nao foi possivel concluir esta pergunta.</p>
            <Button size="sm" type="button" variant="outline" onClick={() => sendMessage(undefined, failedConversation)}>
              <RefreshCw className="mr-2 h-3.5 w-3.5" /> Tentar novamente
            </Button>
          </div>
        )}
        {creditWarning && (
          <p className="text-xs text-amber-700 dark:text-amber-300" role="status">{creditWarning}</p>
        )}
        {isLoading && (
          <LoadingState
            className="self-start rounded-lg bg-muted p-3"
            message="Analisando dados do estoque"
            size="sm"
            variant="inline"
          />
        )}
      </div>

      <div data-testid="stock-assistant-composer" className="shrink-0 border-t border-border bg-background px-3 py-3">
        {isRecording && (
          <div className="flex items-center gap-3 mb-3 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/20">
            <div className="h-2.5 w-2.5 rounded-full bg-red-500" />
            <span className="text-xs font-medium text-red-600 dark:text-red-400">Gravando {formatTime(recordingTime)}</span>
            <Button size="sm" variant="ghost" className="ml-auto h-7 text-xs gap-1.5 text-red-600" onClick={stopRecording}>
              <MicOff className="h-3.5 w-3.5" /> Parar
            </Button>
          </div>
        )}
        {isTranscribing && (
          <LoadingState
            className="mb-3 rounded-lg bg-muted px-3 py-2"
            message="Transcrevendo áudio"
            size="sm"
            variant="inline"
          />
        )}
        <form onSubmit={(e) => { e.preventDefault(); sendMessage(); }} className="flex gap-2">
          <Input
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder="Pergunte sobre seu estoque..."
            className="flex-1"
            disabled={isLoading || isRecording}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                sendMessage();
              }
            }}
          />
          <Button
            type="button"
            size="icon"
            variant={isRecording ? 'destructive' : 'outline'}
            onClick={isRecording ? stopRecording : startRecording}
            disabled={isLoading || isTranscribing}
            title={isRecording ? 'Parar gravação' : 'Gravar áudio'}
          >
            {isRecording ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
          </Button>
          <Button aria-busy={isLoading || undefined} aria-label="Enviar pergunta" type="submit" size="icon" disabled={isLoading || !input.trim() || isRecording}>
            {isLoading ? <LoadingIndicator size="sm" /> : <Send aria-hidden="true" className="h-4 w-4" />}
          </Button>
        </form>
      </div>
    </div>
  );
}

// ==================== BRAIN TAB ====================
function BrainTab({ codEmpresaBi }: { codEmpresaBi: string }) {
  const [prompt, setPrompt] = useState('');
  const [savedPrompt, setSavedPrompt] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [isLoadingPrompt, setIsLoadingPrompt] = useState(true);
  const [aiRequest, setAiRequest] = useState('');
  const [aiSuggestion, setAiSuggestion] = useState<{ suggested_prompt: string; explanation: string } | null>(null);
  const [isAiLoading, setIsAiLoading] = useState(false);

  // Load existing prompt
  useEffect(() => {
    if (!codEmpresaBi) {
      setIsLoadingPrompt(false);
      return;
    }
    async function load() {
      try {
        const { data } = await supabase
          .from('estoque_assistant_config')
          .select('custom_prompt')
          .eq('cod_empresa_bi', codEmpresaBi)
          .maybeSingle();

        if (data?.custom_prompt) {
          setPrompt(data.custom_prompt);
          setSavedPrompt(data.custom_prompt);
        }
      } catch (e) {
        console.error('Erro ao carregar prompt:', e);
      } finally {
        setIsLoadingPrompt(false);
      }
    }
    load();
  }, [codEmpresaBi]);

  const savePrompt = async () => {
    setIsSaving(true);
    try {
      const { data: existing } = await supabase
        .from('estoque_assistant_config')
        .select('id')
        .eq('cod_empresa_bi', codEmpresaBi)
        .maybeSingle();

      if (existing) {
        await supabase
          .from('estoque_assistant_config')
          .update({ custom_prompt: prompt })
          .eq('cod_empresa_bi', codEmpresaBi);
      } else {
        await supabase
          .from('estoque_assistant_config')
          .insert({ cod_empresa_bi: codEmpresaBi, custom_prompt: prompt });
      }
      setSavedPrompt(prompt);
      toast.success('Prompt salvo com sucesso!');
    } catch (e) {
      console.error('Erro ao salvar:', e);
      toast.error('Erro ao salvar prompt');
    } finally {
      setIsSaving(false);
    }
  };

  const askAiHelp = async () => {
    if (!aiRequest.trim() || isAiLoading) return;
    setIsAiLoading(true);
    setAiSuggestion(null);

    try {
      const result = await postAiJson<{ suggested_prompt: string; explanation: string }>('assistente-estoque-brain', {
        currentPrompt: prompt,
        userRequest: aiRequest.trim(),
      });
      setAiSuggestion(result);
    } catch (error) {
      console.error('Erro:', error);
      toast.error('Erro ao consultar assistente');
    } finally {
      setIsAiLoading(false);
    }
  };

  const applySuggestion = () => {
    if (aiSuggestion?.suggested_prompt) {
      setPrompt(aiSuggestion.suggested_prompt);
      setAiSuggestion(null);
      setAiRequest('');
      toast.info('Sugestão aplicada! Clique em "Salvar" para confirmar.');
    }
  };

  if (isLoadingPrompt) {
    return <LoadingState message="Carregando configuração do assistente" variant="content" />;
  }

  const hasChanges = prompt !== savedPrompt;

  return (
    <div className="space-y-6">
      {/* Prompt Editor */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <Brain className="h-4 w-4 text-purple-500" />
              Prompt do Assistente
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Personalize como o assistente se comporta e responde às suas perguntas
            </p>
          </div>
          <Button
            aria-busy={isSaving || undefined}
            size="sm"
            onClick={savePrompt}
            disabled={isSaving || !hasChanges}
            className="gap-2"
          >
            {isSaving ? <LoadingIndicator size="sm" /> : hasChanges ? <Save className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}
            {hasChanges ? 'Salvar' : 'Salvo'}
          </Button>
        </div>

        <Textarea
          value={prompt}
          onChange={e => setPrompt(e.target.value)}
          placeholder="Ex: Seja objetivo e direto nas respostas. Foque em ações práticas. Sempre sugira quantidades de compra baseadas no giro dos últimos 3 meses. Destaque produtos classe A com risco de ruptura..."
          className="min-h-[180px] text-sm font-mono resize-y"
        />
        <p className="text-[11px] text-muted-foreground">
          Este prompt será adicionado às instruções do assistente em todas as conversas e análises de insights.
        </p>
      </div>

      {/* AI Helper */}
      <Card className="border-purple-500/20 bg-purple-500/5">
        <CardContent className="p-4 space-y-3">
          <h4 className="text-sm font-semibold flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-purple-500" />
            Assistente de Prompt
          </h4>
          <p className="text-xs text-muted-foreground">
            Descreva o que deseja melhorar e receba uma sugestão de prompt otimizado
          </p>

          <div className="flex gap-2">
            <Input
              value={aiRequest}
              onChange={e => setAiRequest(e.target.value)}
              placeholder="Ex: quero respostas mais curtas e objetivas..."
              className="flex-1 text-sm"
              disabled={isAiLoading}
              onKeyDown={e => e.key === 'Enter' && askAiHelp()}
            />
            <Button
              aria-busy={isAiLoading || undefined}
              size="sm"
              variant="outline"
              onClick={askAiHelp}
              disabled={isAiLoading || !aiRequest.trim()}
              className="gap-2 shrink-0"
            >
              {isAiLoading ? <LoadingIndicator size="sm" /> : <Sparkles className="h-3.5 w-3.5" />}
              Sugerir
            </Button>
          </div>

          {aiSuggestion && (
            <div className="space-y-3 border border-purple-500/20 rounded-lg p-3 bg-background">
              <p className="text-xs font-medium text-purple-600 dark:text-purple-400">
                💡 {aiSuggestion.explanation}
              </p>
              <div className="bg-muted/50 rounded p-3 text-xs font-mono max-h-40 overflow-y-auto whitespace-pre-wrap">
                {aiSuggestion.suggested_prompt}
              </div>
              <div className="flex gap-2">
                <Button size="sm" onClick={applySuggestion} className="gap-2">
                  <Check className="h-3.5 w-3.5" />
                  Aplicar Sugestão
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setAiSuggestion(null)}>
                  Descartar
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ==================== MAIN COMPONENT ====================
export function EstoqueAssistantTab({ giroData, estoqueData, now, preparada, onProductAction }: Props) {
  const [customPrompt, setCustomPrompt] = useState('');
  const [credits, setCredits] = useState({ used: 0, limit: 5000 });
  const [pagina, setPagina] = useState(1);
  const [activeView, setActiveView] = useState<'chat' | 'insights'>('chat');
  const { codEmpresaAtiva, empresa, usuarioId } = useEmpresaAtiva();
  const { filialAtiva } = useFilialSelecionada();
  const codEmpresaBi = resolveCodEmpresaBiParam(empresa, filialAtiva) || codEmpresaAtiva || '';
  const consulta = useQuery({
    enabled: Boolean(preparada && codEmpresaBi && usuarioId),
    queryKey: ['estoque-assistente-preparado', codEmpresaBi, usuarioId, pagina],
    queryFn: ({ signal }) => fetchPreparedStockAssistant(codEmpresaBi, usuarioId!, pagina, signal),
    staleTime: 5_000, refetchInterval: 20_000, retry: false,
  });
  const origemAtual = useOrigemVigente(consulta.data?.origem_dados);
  const acessoNegado = consulta.error instanceof PreparedStockError && [401, 403].includes(consulta.error.status);
  const dadosPreparados = preparada && origemAtual && !acessoNegado ? consulta.data : undefined;
  const erroPreparado = consulta.isError || Boolean(consulta.data && !origemAtual && !consulta.isFetching);
  const creditsRequestRef = useRef({ company: codEmpresaBi, generation: 0, requestId: 0 });
  if (creditsRequestRef.current.company !== codEmpresaBi) {
    creditsRequestRef.current = {
      company: codEmpresaBi,
      generation: creditsRequestRef.current.generation + 1,
      requestId: creditsRequestRef.current.requestId,
    };
  }

  // Load custom prompt + credits
  useEffect(() => {
    let cancelled = false;
    setCustomPrompt('');
    setCredits({ used: 0, limit: 5000 });

    async function load() {
      if (!codEmpresaBi) return;

      const [configRes, creditRes] = await Promise.all([
        supabase.from('estoque_assistant_config').select('custom_prompt').eq('cod_empresa_bi', codEmpresaBi).maybeSingle(),
        supabase.from('estoque_assistant_credits').select('credits_used, credits_limit').eq('cod_empresa_bi', codEmpresaBi).maybeSingle(),
      ]);

      if (cancelled) return;
      if (configRes.data?.custom_prompt) {
        setCustomPrompt(configRes.data.custom_prompt);
      }
      if (creditRes.data) {
        setCredits({ used: creditRes.data.credits_used, limit: creditRes.data.credits_limit });
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [codEmpresaBi]);

  const refreshCredits = useCallback(async () => {
    if (!codEmpresaBi) return;
    const request = {
      company: codEmpresaBi,
      generation: creditsRequestRef.current.generation,
      requestId: creditsRequestRef.current.requestId + 1,
    };
    creditsRequestRef.current.requestId = request.requestId;
    const { data } = await supabase.from('estoque_assistant_credits').select('credits_used, credits_limit').eq('cod_empresa_bi', codEmpresaBi).maybeSingle();
    const activeRequest = creditsRequestRef.current;
    if (data
      && activeRequest.company === request.company
      && activeRequest.generation === request.generation
      && activeRequest.requestId === request.requestId) {
      setCredits({ used: data.credits_used, limit: data.credits_limit });
    }
  }, [codEmpresaBi]);

  const creditPercent = credits.limit > 0 ? Math.min((credits.used / credits.limit) * 100, 100) : 0;

  return (
    <section aria-label="Assistente de estoque" className="operational-assistant flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <Tabs className="flex min-h-0 flex-1 flex-col" onValueChange={(value) => setActiveView(value as 'chat' | 'insights')} value={activeView}>
        <EstoqueToolbar aria-label="Comandos do assistente de estoque" className="justify-between">
          <TabsList aria-label="Areas do assistente" className="flex h-full shrink-0 items-end justify-start gap-4 rounded-none bg-transparent p-0">
            <TabsTrigger className="h-full gap-2 rounded-none border-b-2 border-transparent bg-transparent px-1 py-0 shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none" value="chat">
              <MessageSquare className="h-4 w-4" /> Chat
            </TabsTrigger>
            <TabsTrigger className="h-full gap-2 rounded-none border-b-2 border-transparent bg-transparent px-1 py-0 shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none" value="insights">
              <Lightbulb className="h-4 w-4" /> Insights
            </TabsTrigger>
          </TabsList>

          <div className="ml-auto flex shrink-0 items-center gap-2 text-muted-foreground" aria-label={`${credits.used} de ${credits.limit} creditos usados`}>
            <div className="flex items-center gap-1.5">
              <Zap className="h-3.5 w-3.5 text-primary" />
              <span className="text-xs font-semibold">{credits.used}</span>
              <span className="text-xs text-muted-foreground">/ {credits.limit}</span>
            </div>
            <div className="h-1 w-14 overflow-hidden rounded-full bg-muted">
              <div
                className={`h-full rounded-full transition-colors ${creditPercent > 90 ? 'bg-red-500' : creditPercent > 70 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                style={{ width: `${creditPercent}%` }}
              />
            </div>
          </div>
        </EstoqueToolbar>

        <EstoqueDataViewport aria-label="Conteudo do assistente de estoque">
          <TabsContent className="m-0 min-h-0 flex-1 overflow-hidden data-[state=active]:flex data-[state=active]:flex-col data-[state=inactive]:hidden" forceMount value="chat">
            <ChatTab key={codEmpresaBi} estoqueData={estoqueData} giroData={giroData} now={now} preparada={preparada} contextoPreparado={dadosPreparados?.contexto} customPrompt={customPrompt} codEmpresaBi={codEmpresaBi} credits={credits} onCreditUsed={refreshCredits} />
          </TabsContent>
          <TabsContent className="m-0 min-h-0 flex-1 overflow-y-auto px-3 py-2 data-[state=inactive]:hidden" forceMount value="insights">
            {preparada && !dadosPreparados ? (
              erroPreparado ? (
                <div className="space-y-2 py-3">
                  <p role="alert" className="text-sm">Não foi possível obter dados atuais do estoque.</p>
                  <Button size="sm" variant="outline" onClick={() => { void consulta.refetch(); }}>Tentar novamente</Button>
                </div>
              ) : <LoadingState message="Carregando insights do estoque" variant="content" />
            ) : <>
              <EstoqueInsights data={estoqueData} giroData={giroData} insightsPreparados={dadosPreparados?.itens}
                now={now} onProductAction={onProductAction} />
              {dadosPreparados && dadosPreparados.total > dadosPreparados.tamanho && (
                <nav aria-label="Páginas dos insights" className="flex items-center justify-end gap-2 py-2 text-xs">
                  <Button size="sm" variant="outline" disabled={dadosPreparados.pagina <= 1}
                    onClick={() => setPagina(dadosPreparados.pagina - 1)}>Anterior</Button>
                  <span>{dadosPreparados.pagina} de {Math.ceil(dadosPreparados.total / dadosPreparados.tamanho)}</span>
                  <Button size="sm" variant="outline" disabled={dadosPreparados.pagina * dadosPreparados.tamanho >= dadosPreparados.total}
                    onClick={() => setPagina(dadosPreparados.pagina + 1)}>Próxima</Button>
                </nav>
              )}
            </>}
          </TabsContent>
        </EstoqueDataViewport>
      </Tabs>
    </section>
  );
}
