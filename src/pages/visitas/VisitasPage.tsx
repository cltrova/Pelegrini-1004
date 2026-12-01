import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ChevronDown, FileText, Filter, LogOut, Moon, RefreshCw, Send, Sun, Trash2 } from 'lucide-react';
import { useTheme } from 'next-themes';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { ComercialDataViewport } from '@/components/comercial/compact';
import { EnterpriseBadge } from '@/components/enterprise/EnterpriseBadge';
import { WorkspaceIconButton, WorkspaceToolbar } from '@/components/enterprise/WorkspaceToolbar';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { getFilialPorId } from '@/config/filiaisEmpresa';
import { formatCalendarDate, formatCnpjDisplay } from '@/utils/formatters';
import { CidadeVisitaCampo } from './CidadeVisitaCampo';
import { OficinasVisitas } from './OficinasVisitas';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { VisitaWizard } from './VisitaWizard';
import { VisitasAmbiente } from './VisitasAmbiente';
import { camposAvaliacao as campos, dataDaVisitaHoje, formatarCampoCnpj, itensVisita as itens, type EstadoRascunho } from './visitaFormulario';
import './visitas-compact.css';
import { RolagemVisitas } from './RolagemVisitas';
import {
  buscarOficinas, enviarVisita, excluirVisita, listarVisitas, proximoOffset, TAMANHO_LOTE_VISITAS,
  type CarregarOficinas, type DadosOficina, type SessaoVisitas,
} from './visitasApi';

const dadosCliente = [
  { key: 'nome_cliente', label: 'Nome do cliente', required: true },
  { key: 'data_visita', label: 'Data da visita', required: true },
  { key: 'cnpj', label: 'CNPJ' },
  { key: 'cidade', label: 'Cidade' },
  { key: 'segmento', label: 'Segmento' },
  { key: 'diesel', label: 'Diesel' },
  { key: 'responsaveis_compras', label: 'Responsáveis por compras' },
  { key: 'funcao', label: 'Função' },
] as const;

const filtrosVazios = { cliente: '', visitador: '', inicio: '', fim: '' };
type FilialVisitas = SessaoVisitas['filiais'][number];
type OficinaSelecionada = DadosOficina & { versao: number };

function Formulario({ filial, oficina, onEnviado }: { filial: FilialVisitas; oficina: OficinaSelecionada | null; onEnviado: () => void }) {
  const [erro, setErro] = useState('');
  const [secao, setSecao] = useState('cliente');
  const formulario = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (oficina) {
      setSecao('cliente');
      formulario.current?.focus();
    }
  }, [oficina]);

  const mutation = useMutation({
    retry: false,
    mutationFn: async (form: FormData) => {
      const valor = (key: string) => String(form.get(key) ?? '').trim();
      if (!valor('nome_cliente')) throw new Error('Informe o nome do cliente.');
      const avaliacoes = Object.fromEntries(itens.map((item) => [
        item, campos.map((campo) => valor(`${item}:${campo}`)),
      ]));
      await enviarVisita({
        ...filial,
        nome_cliente: valor('nome_cliente'),
        data_visita: valor('data_visita'),
        cnpj: formatCnpjDisplay(valor('cnpj')),
        cidade: valor('cidade'),
        segmento: valor('segmento'),
        diesel: valor('diesel'),
        responsaveis_compras: valor('responsaveis_compras'),
        funcao: valor('funcao'),
        avaliacoes,
      });
    },
    onSuccess: onEnviado,
    onError: (error) => setErro(error instanceof Error ? error.message :
      'Não foi possível enviar o relatório. Seus dados continuam no formulário.'),
  });

  function enviar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutation.isPending) return;
    const invalido = Array.from(event.currentTarget.elements).find((campo) =>
      (campo instanceof HTMLInputElement || campo instanceof HTMLTextAreaElement) && !campo.validity.valid,
    ) as HTMLInputElement | HTMLTextAreaElement | undefined;
    if (invalido) {
      setSecao('cliente');
      setErro(invalido.name === 'nome_cliente' ? 'Informe o nome do cliente.' : 'Confira os campos obrigatórios.');
      requestAnimationFrame(() => invalido.focus());
      return;
    }
    setErro('');
    mutation.mutate(new FormData(event.currentTarget));
  }

  return (
    <form ref={formulario} tabIndex={-1} aria-label="Novo relatório de visita" onSubmit={enviar} noValidate className="visita-form">
      <fieldset disabled={mutation.isPending} className="visita-form-fields" data-secao={secao}>
        <div className="visita-secao-nav">
          <Label htmlFor="visita-secao">Seção do relatório</Label>
          <select id="visita-secao" value={secao} onChange={(event) => setSecao(event.target.value)}>
            <option value="cliente">Dados do cliente</option>
            {itens.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </div>
        <div className="visita-clientes rounded-sm border bg-card" data-secao-ativa={secao === 'cliente'}>
          {dadosCliente.map(({ key, label, ...field }) => {
            const preencheComOficina = key === 'nome_cliente' || key === 'cnpj' || key === 'cidade';
            const valorInicial = preencheComOficina ? oficina?.[key] : undefined;
            return (
              <div key={preencheComOficina && oficina ? `${key}-${oficina.versao}` : key} className="min-w-0 space-y-1.5">
                <Label htmlFor={key}>{label}</Label>
                {key === 'cidade' ? <CidadeVisitaCampo cidadeInicial={valorInicial} /> : (
                  <Input id={key} name={key} required={'required' in field}
                    type={key === 'data_visita' ? 'date' : 'text'}
                    defaultValue={key === 'data_visita' ? dataDaVisitaHoje() : valorInicial}
                    placeholder={key === 'cnpj' ? '00.000.000/0000-00' : undefined}
                    autoCapitalize={key === 'cnpj' ? 'characters' : undefined}
                    onChange={key === 'cnpj' ? formatarCampoCnpj : undefined}
                    maxLength={key === 'cnpj' ? 24 : 200} />
                )}
              </div>
            );
          })}
        </div>
        <div className="visita-avaliacoes" data-secao-ativa={secao !== 'cliente'}>
          {itens.map((item, i) => (
            <fieldset key={item} data-secao-ativa={secao === item} className="visita-avaliacao min-w-0 rounded-sm border bg-card">
              <legend className="ml-3 px-1 text-sm font-semibold">{item}</legend>
              <div className="visita-avaliacao-campos">
                {campos.map((campo, j) => (
                  <div key={campo} className="visita-avaliacao-campo">
                    <Label htmlFor={`avaliacao-${i}-${j}`}>{campo}</Label>
                    <Textarea id={`avaliacao-${i}-${j}`} name={`${item}:${campo}`} rows={2} maxLength={3000} className="visita-texto" />
                  </div>
                ))}
              </div>
            </fieldset>
          ))}
        </div>
        <div className="visita-form-footer">
          {erro && <p role="alert" className="text-xs text-destructive">{erro}</p>}
          <Button type="submit" disabled={mutation.isPending}><Send className="mr-2 h-4 w-4" />
            {mutation.isPending ? 'Enviando…' : 'Enviar relatório'}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

function Historico({ usuario, filial, carregar = listarVisitas, acoes, onNovo, acoesContainer }: {
  usuario: string;
  filial?: FilialVisitas;
  carregar?: typeof listarVisitas;
  acoes?: ReactNode;
  onNovo?: () => void;
  acoesContainer?: HTMLDivElement | null;
}) {
  const gerencial = !!filial;
  const porPagina = gerencial ? 20 : TAMANHO_LOTE_VISITAS;
  const [pagina, setPagina] = useState(0);
  const [filtros, setFiltros] = useState(filtrosVazios);
  const [selecionado, setSelecionado] = useState<{ id: string; nome: string } | null>(null);
  const queryClient = useQueryClient();
  const ativos = Object.values(filtros).filter(Boolean).length;
  const query = useInfiniteQuery({
    queryKey: ['relatorios-visitas', usuario, filial, filtros, pagina, porPagina],
    initialPageParam: pagina * porPagina,
    getNextPageParam: (ultima: Awaited<ReturnType<typeof listarVisitas>>, _paginas, offset) =>
      gerencial ? undefined : proximoOffset(offset, ultima.rows.length, ultima.total),
    gcTime: gerencial ? 0 : undefined,
    retry: false,
    refetchOnWindowFocus: gerencial,
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams({
        escopo: gerencial ? 'gerencia' : 'meus',
        offset: String(pageParam),
        limit: String(porPagina),
        ...filial,
      });
      for (const [key, value] of Object.entries(filtros)) {
        if (value) params.set(key, value);
      }
      return carregar(params, signal);
    },
    select: ({ pages }) => ({
      total: pages[pages.length - 1].total,
      rows: Array.from(new Map(pages.flatMap((lote) => lote.rows.map((relatorio) => [relatorio.id, relatorio] as const))).values()),
    }),
  });

  const exclusao = useMutation({
    mutationFn: excluirVisita,
    onSuccess: () => {
      setSelecionado(null);
      if (pagina > 0 && query.data && query.data.total - 1 <= pagina * porPagina) setPagina(pagina - 1);
      void queryClient.invalidateQueries({ queryKey: ['relatorios-visitas'] });
      void queryClient.invalidateQueries({ queryKey: ['oficinas-visitas'] });
    },
  });

  function buscar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const campo = (key: string) => String(form.get(key) ?? '').trim();
    setPagina(0);
    setFiltros({ cliente: campo('cliente'), visitador: campo('visitador'), inicio: campo('inicio'), fim: campo('fim') });
  }

  const controles = (
    <div role="group" aria-label="Ações dos relatórios" className="flex items-center gap-1.5">
      <CollapsibleTrigger asChild>
        <WorkspaceIconButton label="Filtros" active={ativos > 0} data-filtros-ativos={ativos > 0 || undefined}
          title={ativos > 0 ? 'Filtros ativos' : 'Filtros'}>
          <Filter aria-hidden="true" />
        </WorkspaceIconButton>
      </CollapsibleTrigger>
      <WorkspaceIconButton label="Atualizar relatórios" aria-busy={query.isFetching || undefined}
        disabled={query.isFetching} onClick={() => void query.refetch()}>
        <RefreshCw aria-hidden="true" className={query.isFetching ? 'motion-safe:animate-spin' : undefined} />
      </WorkspaceIconButton>
      {acoes}
    </div>
  );

  return (
    <Collapsible asChild>
      <section aria-label="Histórico de visitas" data-vazio={query.data && query.data.total === 0 || undefined}
        data-quantidade={query.data && query.data.rows.length > 0 ? Math.min(query.data.rows.length, 6) : undefined}
        className="flex min-h-0 min-w-0 flex-1 flex-col">
        {acoesContainer && createPortal(controles, acoesContainer)}
        {(query.data || acoesContainer === undefined) && (
          <section aria-label="Resumo dos relatórios" className="shrink-0 border-b px-3 py-2 sm:px-4">
            <WorkspaceToolbar actions={acoesContainer === undefined ? controles : undefined}>
              {query.data && (
                <p className="text-xs text-muted-foreground" role="status">
                  {query.data.total === 1 ? '1 relatório' : `${query.data.total} relatórios`}
                </p>
              )}
            </WorkspaceToolbar>
          </section>
        )}
        <CollapsibleContent asChild forceMount>
          <form aria-label="Filtros de visitas" onSubmit={buscar} onReset={() => { setPagina(0); setFiltros(filtrosVazios); }}
            className="pelegrini-disclosure max-h-[50dvh] shrink-0 space-y-2 overflow-y-auto border-b bg-card px-3 py-2 data-[state=closed]:hidden sm:px-4">
            <div className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <div className="min-w-0 space-y-1">
                <Label htmlFor="busca-cliente">Cliente</Label>
                <Input id="busca-cliente" name="cliente" type="search" maxLength={200} />
              </div>
              {gerencial && (
                <div className="min-w-0 space-y-1">
                  <Label htmlFor="busca-visitador">Visitador</Label>
                  <Input id="busca-visitador" name="visitador" type="search" maxLength={200} />
                </div>
              )}
              <div className="min-w-0 space-y-1">
                <Label htmlFor="busca-inicio">De</Label>
                <Input id="busca-inicio" name="inicio" type="date" />
              </div>
              <div className="min-w-0 space-y-1">
                <Label htmlFor="busca-fim">Até</Label>
                <Input id="busca-fim" name="fim" type="date" />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="reset" size="sm" variant="ghost">Limpar</Button>
              <Button type="submit" size="sm">Aplicar</Button>
            </div>
          </form>
        </CollapsibleContent>
        <div className="flex min-h-0 flex-1 flex-col">
        <ComercialDataViewport key={gerencial ? undefined : JSON.stringify(filtros)}
          ariaLabel="Resultados dos relatórios de visitas" className="space-y-2 px-3 py-3 sm:px-4">
          {query.isPending && <LoadingState message="Carregando relatórios" variant="content" className="min-h-full" />}
          {query.isError && !query.isFetchNextPageError && (
            <ErrorState title="Não foi possível carregar os relatórios." message={query.error.message} onRetry={() => void query.refetch()} />
          )}
          {query.data?.total === 0 && (
            onNovo ? (
              <div className="visitas-vazio" role="status">
                <span className="visitas-vazio__icone" aria-hidden="true"><FileText /></span>
                <h2>Nenhum relatório encontrado</h2>
                <p>{ativos ? 'Limpe os filtros para ver todos os relatórios.' : 'Seus relatórios de visitas serão disponibilizados aqui após o envio.'}</p>
                <Button type="button" onClick={onNovo}>Criar novo relatório</Button>
              </div>
            ) : <EmptyState title="Nenhum relatório encontrado." message={ativos ? 'Limpe os filtros para ver todos os relatórios.' : 'Os relatórios de visitas aparecem aqui após o envio.'} className="w-full" />
          )}
          {query.data?.rows.map((relatorio) => (
            <details key={relatorio.id} className="pelegrini-panel pelegrini-disclosure group min-w-0 border">
              <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-[inherit] px-3 py-2.5 transition-colors duration-200 hover:bg-muted/70 focus-visible:-outline-offset-2 [&::-webkit-details-marker]:hidden">
                <span className="min-w-0 space-y-0.5">
                  <strong title={relatorio.nome_cliente} className={gerencial ? "block break-words text-sm" : "block truncate text-sm"}>{relatorio.nome_cliente}</strong>
                  <span className={gerencial ? "block break-words text-xs text-muted-foreground" : "block truncate text-xs text-muted-foreground"}>
                    {[formatCalendarDate(relatorio.data_visita), relatorio.cidade, gerencial ? relatorio.visitador_nome : null]
                      .filter(Boolean).join(' · ')}
                  </span>
                </span>
                <ChevronDown aria-hidden="true" className="h-4 w-4 text-muted-foreground transition-transform duration-200 group-open:rotate-180" />
              </summary>
              <div className="pelegrini-disclosure-content space-y-3 border-t px-4 py-3">
                {!gerencial && (
                  <div className="flex justify-end">
                    <Button type="button" variant="outline" size="sm"
                      aria-label={`Excluir relatório de ${relatorio.nome_cliente}`}
                      onClick={() => { exclusao.reset(); setSelecionado({ id: relatorio.id, nome: relatorio.nome_cliente }); }}>
                      <Trash2 aria-hidden="true" className="mr-2 h-4 w-4" />Excluir relatório
                    </Button>
                  </div>
                )}
                <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  {dadosCliente.filter(({ key }) => key !== 'nome_cliente' && key !== 'data_visita').map(({ key, label }) => (
                    <div key={key} className="min-w-0">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="break-words">{(key === 'cnpj' ? formatCnpjDisplay(relatorio.cnpj) : relatorio[key]) || '—'}</dd>
                    </div>
                  ))}
                  {([
                    ['cep', 'CEP'], ['logradouro', 'Logradouro'], ['numero', 'Número'],
                    ['complemento', 'Complemento'], ['bairro', 'Bairro'],
                  ] as const).map(([campo, label]) => relatorio[campo] && (
                    <div key={campo} className="min-w-0">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="break-words">{relatorio[campo]}</dd>
                    </div>
                  ))}
                </dl>
                <div className="grid gap-3 md:grid-cols-2">
                  {itens.map((item) => {
                    const detalhes = relatorio.avaliacoes[item];
                    return (
                      <div key={item} className="min-w-0 rounded-sm border p-3 text-sm">
                        <h3 className="mb-2 font-semibold">{item}</h3>
                        <dl className="space-y-2">
                          {campos.map((campo, index) => {
                            const valor = Array.isArray(detalhes) ? detalhes[index] : null;
                            return (
                              <div key={campo}>
                                <dt className="text-muted-foreground">{campo}</dt>
                                <dd className="whitespace-pre-wrap break-words">{typeof valor === 'string' && valor ? valor : '—'}</dd>
                              </div>
                            );
                          })}
                        </dl>
                      </div>
                    );
                  })}
                </div>
              </div>
            </details>
          ))}
          {!gerencial && query.data && query.data.total > 0 && (
            <RolagemVisitas disponivel={query.hasNextPage && !query.isFetching}
              buscando={query.isFetchingNextPage} erro={query.isFetchNextPageError} carregar={query.fetchNextPage} />
          )}
        </ComercialDataViewport>
        </div>
          {gerencial && query.data && query.data.total > porPagina && (
            <div className="flex shrink-0 items-center justify-end gap-2 border-t px-3 py-2 text-xs">
              <Button variant="outline" size="sm" disabled={query.isFetching || pagina === 0} onClick={() => setPagina(pagina - 1)}>Anterior</Button>
              <span>Página {pagina + 1} de {Math.ceil(query.data.total / porPagina)}</span>
              <Button variant="outline" size="sm" disabled={query.isFetching || (pagina + 1) * porPagina >= query.data.total}
                onClick={() => setPagina(pagina + 1)}>Próxima</Button>
            </div>
          )}

        <AlertDialog open={!!selecionado} onOpenChange={aberto => {
          if (!aberto && !exclusao.isPending) setSelecionado(null);
        }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Excluir relatório?</AlertDialogTitle>
              <AlertDialogDescription>
                O relatório de {selecionado?.nome} será excluído permanentemente.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {exclusao.isError && <p role="alert" className="text-sm text-destructive">{exclusao.error.message}</p>}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={exclusao.isPending}>Cancelar</AlertDialogCancel>
              <Button type="button" variant="destructive" disabled={exclusao.isPending}
                onClick={() => { if (selecionado) exclusao.mutate(selecionado.id); }}>
                {exclusao.isPending ? 'Excluindo…' : 'Confirmar exclusão'}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </section>
    </Collapsible>
  );
}

const abrirDireto = (acao: () => void) => acao();
const ignorarRascunho = () => {};

export function AreaVisitas({
  usuario, filial, gerencial, carregar, carregarOficinas, acoes,
  visitador = '', onRascunho = ignorarRascunho, solicitarSaida = abrirDireto, enviando = false,
}: {
  usuario: string;
  filial: FilialVisitas;
  gerencial: boolean;
  carregar?: typeof listarVisitas;
  carregarOficinas?: CarregarOficinas;
  acoes?: ReactNode;
  visitador?: string;
  onRascunho?: (estado: EstadoRascunho) => void;
  solicitarSaida?: (acao: () => void) => void;
  enviando?: boolean;
}) {
  const [aba, setAba] = useState(gerencial ? 'relatorios' : 'novo');
  const [pausado, setPausado] = useState(() => document.hidden);
  const [enviado, setEnviado] = useState(false);
  const [acoesAba, setAcoesAba] = useState<HTMLDivElement | null>(null);
  const [oficina, setOficina] = useState<OficinaSelecionada | null>(null);
  const [versaoFormulario, setVersaoFormulario] = useState(0);
  const queryClient = useQueryClient();
  const transicao = useRef<{ skipTransition: () => void } | null>(null);
  const wizard = filial.filial_id === 'chevrolet';
  const { resolvedTheme, setTheme } = useTheme();
  const escuro = resolvedTheme !== 'light';
  useEffect(() => () => transicao.current?.skipTransition(), []);
  useEffect(() => {
    const atualizar = () => setPausado(document.hidden);
    document.addEventListener('visibilitychange', atualizar);
    return () => document.removeEventListener('visibilitychange', atualizar);
  }, []);

  function atualizarRelatorios() {
    void queryClient.invalidateQueries({ queryKey: ['relatorios-visitas'] });
    void queryClient.invalidateQueries({ queryKey: ['oficinas-visitas'] });
  }

  function transicionar(continuar: () => void) {
      if (!wizard || typeof document.startViewTransition !== 'function' ||
          document.hidden || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        continuar();
        return;
      }
      transicao.current?.skipTransition();
      const atual = document.startViewTransition(() => flushSync(continuar));
      transicao.current = atual;
      void atual.ready.catch(() => {});
      void atual.finished.catch(() => {}).finally(() => {
        if (transicao.current === atual) transicao.current = null;
      });
  }

  function mostrarHistorico() {
    transicionar(() => {
      setOficina(null);
      setVersaoFormulario(atual => atual + 1);
      setEnviado(true);
      setAba('historico');
    });
  }

  function trocarAba(tab: string) {
    const trocar = () => transicionar(() => {
      if (wizard && aba === 'novo') setOficina(null);
      setEnviado(false);
      setAba(tab);
    });
    if (wizard && aba === 'novo' && tab !== 'novo') solicitarSaida(trocar);
    else trocar();
  }

  if (gerencial) {
    if (!carregarOficinas) return <Historico usuario={usuario} filial={filial} carregar={carregar} acoes={acoes} />;
    return (
      <Tabs value={aba} onValueChange={setAba} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <WorkspaceToolbar className="visita-navegacao border-b px-3 py-2 sm:px-4"
          actions={<div ref={setAcoesAba} className="empty:hidden" />}>
          <TabsList aria-label="Relatórios de visitas" className="visita-abas flex h-auto w-full justify-start rounded-sm">
            <TabsTrigger className="flex-1" value="relatorios">Relatórios</TabsTrigger>
            <TabsTrigger className="flex-1" value="oficinas">Oficinas</TabsTrigger>
          </TabsList>
        </WorkspaceToolbar>
        <TabsContent value="relatorios" className="mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
          <Historico usuario={usuario} filial={filial} carregar={carregar} acoes={acoes}
            acoesContainer={aba === 'relatorios' ? acoesAba : null} />
        </TabsContent>
        <TabsContent value="oficinas" className="mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
          <OficinasVisitas usuario={usuario} filial={filial} carregar={carregarOficinas} acoesContainer={aba === 'oficinas' ? acoesAba : null} />
        </TabsContent>
      </Tabs>
    );
  }
  return (
    <Tabs className="flex min-h-0 flex-1 flex-col overflow-hidden" data-visitas-chevrolet={wizard || undefined}
      data-visitas-pausado={pausado || undefined}
      data-registro-chevrolet={wizard && aba === 'novo' || undefined} value={aba}
      activationMode={wizard ? 'manual' : 'automatic'} onValueChange={trocarAba}>
      {wizard && <VisitasAmbiente aba={aba} pausado={pausado} />}
      <WorkspaceToolbar className="visita-navegacao border-b px-3 py-2 sm:px-4" actions={<>
          <div ref={setAcoesAba} className="shrink-0 empty:hidden" />
          {wizard && <Button type="button" variant="outline" size="icon"
            aria-label={escuro ? 'Ativar modo claro' : 'Ativar modo escuro'}
            title={escuro ? 'Ativar modo claro' : 'Ativar modo escuro'}
            onClick={() => setTheme(escuro ? 'light' : 'dark')}>
            {escuro ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
          </Button>}
          {acoes}
      </>}>
        <TabsList aria-label="Área do visitador" className="visita-abas flex h-auto w-full justify-start rounded-sm">
          <TabsTrigger className="flex-1" value="novo">Novo relatório</TabsTrigger>
          <TabsTrigger className="flex-1" value="oficinas" disabled={enviando}>Oficinas</TabsTrigger>
          <TabsTrigger className="flex-1" value="historico" disabled={enviando}>Meus relatórios</TabsTrigger>
        </TabsList>
      </WorkspaceToolbar>
      <TabsContent value="novo" forceMount hidden={aba !== 'novo'}
        className={wizard ? 'mt-0 min-h-0 flex-1 overflow-y-auto' : 'visita-form-tab mt-0 min-h-0 flex-1 overflow-hidden px-3 py-2 sm:px-4'}>
        {wizard ? aba === 'novo' && (
          <VisitaWizard filial={filial} usuario={usuario} visitador={visitador} oficina={oficina} onRascunho={onRascunho}
            onRegistrada={atualizarRelatorios} onHistorico={mostrarHistorico} />
        ) : <Formulario key={versaoFormulario} filial={filial} oficina={oficina}
          onEnviado={() => { atualizarRelatorios(); mostrarHistorico(); }} />}
      </TabsContent>
      <TabsContent value="oficinas" className={`mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden ${wizard ? 'visitador-painel-tab' : ''}`}>
        <div className={wizard ? 'visitador-painel' : 'flex min-h-0 flex-1 flex-col'}>
        <OficinasVisitas usuario={usuario} filial={filial} carregar={buscarOficinas} acoesContainer={aba === 'oficinas' ? acoesAba : null} ambiente={wizard}
          onSelecionar={(dados) => transicionar(() => {
            setOficina((atual) => ({ ...dados, versao: (atual?.versao ?? 0) + 1 }));
            setAba('novo');
          })} />
        </div>
      </TabsContent>
      <TabsContent value="historico" className={`mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden ${wizard ? 'visitador-painel-tab' : ''}`}>
        <div className={wizard ? 'visitador-painel' : 'flex min-h-0 flex-1 flex-col'}>
        {enviado && (
          <div role="status" className="shrink-0 px-3 pt-2 sm:px-4">
            <EnterpriseBadge tone="positive" className="whitespace-normal text-xs">
              <CheckCircle2 aria-hidden="true" className="size-3.5 shrink-0" />
              Relatório enviado. Ele já está disponível para a gerência.
            </EnterpriseBadge>
          </div>
        )}
        <Historico usuario={usuario} acoesContainer={aba === 'historico' ? acoesAba : null} onNovo={() => trocarAba('novo')} />
        </div>
      </TabsContent>
    </Tabs>
  );
}

export default function VisitasPage({ sessao, logout, carregar, carregarOficinas, filialAtiva }: {
  sessao: SessaoVisitas;
  logout?: () => Promise<void>;
  carregar?: typeof listarVisitas;
  carregarOficinas?: CarregarOficinas;
  filialAtiva?: string;
}) {
  const gerencial = sessao.perfil === 'gerencial';
  const [filialEscolhida, setFilialEscolhida] = useState('');
  const filiais = sessao.filiais.filter(({ cod_empresa_bi, filial_id }) => getFilialPorId(cod_empresa_bi, filial_id));
  const filial = filiais.find((item) => item.filial_id === (filialAtiva ?? filialEscolhida)) ??
    (filialAtiva ? undefined : filiais[0]);
  const [erroSaida, setErroSaida] = useState(false);
  const [estadoRascunho, setEstadoRascunho] = useState<EstadoRascunho>('limpo');
  const [acaoPendente, setAcaoPendente] = useState<(() => void) | null>(null);
  const rascunho = useRef<EstadoRascunho>('limpo');
  const registrarRascunho = useCallback((estado: EstadoRascunho) => {
    rascunho.current = estado;
    setEstadoRascunho(estado);
  }, []);

  useEffect(() => {
    if (estadoRascunho === 'limpo') return;
    function proteger(event: BeforeUnloadEvent) {
      if (rascunho.current === 'limpo') return;
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', proteger);
    return () => window.removeEventListener('beforeunload', proteger);
  }, [estadoRascunho]);

  function solicitarSaida(acao: () => void) {
    if (rascunho.current === 'editado') setAcaoPendente(() => acao);
    else if (rascunho.current === 'limpo') acao();
  }

  function descartarESair() {
    setAcaoPendente(null);
    registrarRascunho('limpo');
    acaoPendente?.();
  }

  function encerrarSessao() {
    const tinhaRascunho = rascunho.current === 'editado';
    solicitarSaida(() => {
      setErroSaida(false);
      void logout?.().catch(() => {
        if (tinhaRascunho) registrarRascunho('editado');
        setErroSaida(true);
      });
    });
  }

  const enviando = estadoRascunho === 'enviando';
  const sair = logout && (
    <Button size="sm" variant="outline" disabled={enviando} onClick={encerrarSessao}>
      <LogOut aria-hidden="true" className="mr-2 h-4 w-4" />Sair
    </Button>
  );
  const acoes = logout && (
    <div className="flex flex-wrap items-center gap-2">
      {filial && filiais.length > 1 && (
        <select aria-label="Filial" className="h-9 rounded-sm border bg-background px-2 text-sm"
          value={filial.filial_id} disabled={enviando} onChange={(event) => {
            const proxima = event.currentTarget.value;
            solicitarSaida(() => setFilialEscolhida(proxima));
          }}>
          {filiais.map(({ cod_empresa_bi, filial_id }) => (
            <option key={filial_id} value={filial_id}>{getFilialPorId(cod_empresa_bi, filial_id)?.nome}</option>
          ))}
        </select>
      )}
      {sair}
    </div>
  );

  return (
    <section aria-label="Conteúdo dos relatórios de visitas"
      className={`flex min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background ${logout ? 'visitador-workspace h-dvh' : 'h-[calc(100dvh-5rem)] md:h-auto md:flex-1'}`}>
      {filial ? (
        <AreaVisitas key={`${sessao.id}:${sessao.perfil}:${filial.filial_id}`}
          usuario={sessao.id} filial={filial} gerencial={gerencial} carregar={carregar} carregarOficinas={carregarOficinas} acoes={acoes}
          visitador={sessao.nome} enviando={enviando} onRascunho={registrarRascunho} solicitarSaida={solicitarSaida} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <p role="alert" className="text-sm text-muted-foreground">Seu acesso a Visitas precisa ser liberado.</p>
          {sair}
        </div>
      )}
      {erroSaida && <p role="alert" className="shrink-0 px-3 py-2 text-sm text-destructive">Não foi possível encerrar a sessão. Tente de novo.</p>}
      <AlertDialog open={!!acaoPendente} onOpenChange={aberto => { if (!aberto) setAcaoPendente(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Descartar o relatório?</AlertDialogTitle>
            <AlertDialogDescription>O que você preencheu nesta visita será descartado ao sair.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Continuar editando</AlertDialogCancel>
            <AlertDialogAction onClick={descartarESair}>Descartar e sair</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
