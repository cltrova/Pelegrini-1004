import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Network, Search, X } from 'lucide-react';
import { useTheme } from 'next-themes';
import { ZodError } from 'zod';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { GrafoCanvas } from '@/components/comercial/grafo-carteira/GrafoCanvas';
import { categorias, montarLayout, respostaGrafo, textoBusca, type DadosGrafo, type TipoNo } from '@/components/comercial/grafo-carteira/modelo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { useAuth } from '@/contexts/AuthContext';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { origemVigente, useOrigemVigente } from '@/hooks/useOrigemVigente';
import { tokenPortal } from '@/pages/visitas/portalSession';
import { resolveCotacoesFilial } from '@/utils/cotacoesFilial';
import { formatCurrency } from '@/utils/formatters';

const numero = new Intl.NumberFormat('pt-BR');
const dataBr = (data: string) => data.split('-').reverse().join('/');
const tipos = Object.keys(categorias) as TipoNo[];
const nomes = { cliente: 'Cliente', segmento: 'Segmento', cidade: 'Cidade', marca: 'Marca' } as const;
const tamanhoLista = 50;
const validade = 600_000;

function Detalhes({ id, dados, layout, onClose }: {
  id: string; dados: DadosGrafo; layout: ReturnType<typeof montarLayout>; onClose: () => void;
}) {
  const [limite, setLimite] = useState(tamanhoLista);
  const no = layout.nos.get(id);
  const cliente = dados.clientes.find(item => item.id === id);
  const grupo = dados.grupos.find(item => item.id === id);
  const linhas = [...(layout.vizinhos.get(id) ?? [])]
    .map(vizinho => layout.nos.get(vizinho))
    .filter(item => item !== undefined)
    .sort((a, b) => tipos.indexOf(a.tipo) - tipos.indexOf(b.tipo) || a.nome.localeCompare(b.nome, 'pt-BR'));
  if (!no || (!cliente && !grupo)) return null;

  return (
    <Sheet open onOpenChange={aberto => { if (!aberto) onClose(); }}>
      <SheetContent className="flex h-dvh w-[min(100%,29rem)] flex-col gap-4 overflow-hidden sm:max-w-lg motion-reduce:animate-none">
        <div className="shrink-0 pr-8">
          <SheetDescription>{nomes[no.tipo]}{cliente ? ` · Código ${cliente.codigo}` : ''}</SheetDescription>
          <SheetTitle className="mt-1 break-words text-xl">{no.nome}</SheetTitle>
        </div>
        <dl className="grid shrink-0 grid-cols-2 gap-2">
          <div className="rounded-md border border-border bg-card p-3">
            <dt className="text-xs text-muted-foreground">Faturamento líquido</dt>
            <dd className="mt-1 break-words text-lg font-semibold tabular-nums">{formatCurrency((cliente?.faturamentoCentavos ?? grupo?.faturamentoCentavos ?? 0) / 100)}</dd>
          </div>
          <div className="rounded-md border border-border bg-card p-3">
            <dt className="text-xs text-muted-foreground">{cliente ? 'Última compra' : 'Clientes conectados'}</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums">
              {cliente ? dataBr(cliente.ultimaCompra) : numero.format(grupo?.quantidadeClientes ?? 0)}
            </dd>
          </div>
        </dl>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <h3 className="mb-1 text-sm font-semibold">{cliente ? 'Vínculos' : 'Clientes'}</h3>
          <ul className="divide-y divide-border">
            {linhas.slice(0, limite).map(item => (
              <li key={item.id} className="flex items-start justify-between gap-3 py-2.5 text-sm">
                <span className="break-words font-medium [overflow-wrap:anywhere]">{item.nome}</span>
                {cliente && <span className="shrink-0 text-xs text-muted-foreground">{nomes[item.tipo]}</span>}
              </li>
            ))}
          </ul>
          {linhas.length > limite && <Button variant="outline" size="sm" className="mt-3" onClick={() => setLimite(atual => atual + tamanhoLista)}>Mostrar mais</Button>}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Carteira({ dados, filial }: { dados: DadosGrafo; filial: string }) {
  const layout = useMemo(() => montarLayout(dados), [dados]);
  const { resolvedTheme } = useTheme();
  const escura = resolvedTheme !== 'light';
  const [busca, setBusca] = useState('');
  const [pesquisando, setPesquisando] = useState(false);
  const [selecionado, setSelecionado] = useState<string | null>(null);
  const [detalhe, setDetalhe] = useState<string | null>(null);
  const [foco, setFoco] = useState<{ id: string } | null>(null);
  const indice = useMemo(() => dados.clientes.map(item => ({
    ...item, busca: textoBusca(`${item.nome} ${item.razaoSocial ?? ''} ${item.codigo}`),
  })), [dados.clientes]);
  const termo = textoBusca(busca);
  const resultados = useMemo(() => {
    if (!termo) return [];
    const palavras = termo.split(/\s+/);
    return indice.filter(item => palavras.every(palavra => item.busca.includes(palavra)))
      .sort((a, b) => Number(b.codigo === termo) - Number(a.codigo === termo)).slice(0, 8);
  }, [indice, termo]);
  const atual = selecionado ? layout.nos.get(selecionado) : undefined;

  useEffect(() => {
    function esc(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setSelecionado(null);
      setPesquisando(false);
    }
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);

  function centralizar(id: string, nome: string) {
    setSelecionado(id);
    setFoco({ id });
    setBusca(nome);
    setPesquisando(false);
  }

  return (
    <section className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <header className="relative z-10 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-3 py-2 sm:px-4">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-base font-semibold"><Network className="size-4 text-primary" aria-hidden="true" /> Grafo mapa da carteira</h1>
          <p className="text-xs text-muted-foreground">{filial} · {dataBr(dados.periodo.inicio)} a {dataBr(dados.periodo.fim)}</p>
        </div>
        <div className="relative w-full sm:w-72" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setPesquisando(false);
        }}>
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" aria-hidden="true" />
          <Input
            type="search" aria-label="Buscar cliente por nome ou código" placeholder="Buscar cliente por nome ou código"
            className="h-9 pl-8 text-sm"
            value={busca} onFocus={() => setPesquisando(true)}
            onChange={event => { setBusca(event.target.value); setPesquisando(true); }}
            onKeyDown={event => {
              if (event.key === 'Enter' && pesquisando && resultados[0]) {
                event.preventDefault();
                centralizar(resultados[0].id, resultados[0].nome);
              }
              if (event.key === 'ArrowDown' && resultados.length) {
                event.preventDefault();
                event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('li button')?.focus();
              }
            }}
          />
          {pesquisando && termo && (
            <div className="commercial-overlay absolute inset-x-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-md border border-border bg-popover shadow-sm">
              {resultados.length ? (
                <ul aria-label="Resultados da busca">
                  {resultados.map(item => (
                    <li key={item.id}>
                      <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                        onClick={() => centralizar(item.id, item.nome)}>
                        <span className="shrink-0 tabular-nums text-muted-foreground">{item.codigo}</span>
                        <span className="min-w-0 truncate">{item.nome}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p role="status" className="px-3 py-2 text-sm text-muted-foreground">Nenhum cliente encontrado</p>}
            </div>
          )}
        </div>
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col bg-background [background-image:radial-gradient(hsl(var(--muted-foreground)/0.17)_1px,transparent_1px)] [background-size:24px_24px]">
        <GrafoCanvas layout={layout} escura={escura} selecionado={selecionado} foco={foco} onSelecionar={setSelecionado} onDetalhar={setDetalhe} />
        <ul aria-label="Legenda do mapa" className="pointer-events-none absolute left-2 top-2 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border bg-card/95 px-2.5 py-1.5 text-xs text-muted-foreground sm:left-3 sm:top-3">
          {tipos.map(tipo => (
            <li key={tipo} className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full" style={{ background: categorias[tipo][escura ? 'cor' : 'clara'] }} />
              {categorias[tipo].nome}
            </li>
          ))}
        </ul>
        {atual && (
          <div className="absolute bottom-3 left-3 flex max-w-[calc(100%-4.5rem)] items-center gap-1 rounded-md border border-border bg-card/95 p-1">
            <Button variant="ghost" size="sm" className="min-w-0" onClick={() => setDetalhe(atual.id)} aria-label={`Abrir detalhes de ${atual.nome}`}>
              <span className="truncate">{atual.nome}</span><ArrowUpRight className="size-4 shrink-0" />
            </Button>
            <Button variant="ghost" size="icon" className="size-8 shrink-0" aria-label="Limpar seleção" onClick={() => setSelecionado(null)}><X className="size-4" /></Button>
          </div>
        )}
      </div>
      <footer className="flex shrink-0 flex-wrap justify-between gap-x-3 border-t border-border bg-card px-3 py-1.5 text-xs text-muted-foreground">
        <span>{numero.format(dados.clientes.length)} clientes · {numero.format(dados.conexoes.length)} conexões</span>
        <span className="hidden sm:inline">Arraste para mover · Clique para destacar · Duplo clique para detalhes</span>
      </footer>
      {detalhe && <Detalhes key={detalhe} id={detalhe} dados={dados} layout={layout} onClose={() => setDetalhe(null)} />}
    </section>
  );
}

export default function GrafoCarteiraPage() {
  const { user } = useAuth();
  const { codEmpresaAtiva, isLoading } = useEmpresaAtiva();
  const { filialAtiva, carregandoFilial } = useFilialSelecionada();
  const filial = resolveCotacoesFilial(codEmpresaAtiva, filialAtiva);
  const empresa = filial?.codigoEmpresaBi;
  const consulta = useQuery({
    queryKey: ['grafo-carteira', user?.id, empresa],
    enabled: Boolean(user?.id && empresa && !carregandoFilial),
    gcTime: 0,
    staleTime: 120_000,
    refetchInterval: 180_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const token = await tokenPortal(user?.id);
      const resposta = await fetch(`/api/comercial/preparado/grafo-carteira?cod_empresa_bi=${empresa}`, {
        signal, cache: 'no-store', headers: { Authorization: `Bearer ${token}` },
      });
      if (resposta.status === 401 || resposta.status === 403) throw new Error('Sua sessão não tem acesso à carteira desta empresa.');
      if (!resposta.ok || !resposta.headers.get('Content-Type')?.includes('application/json')) {
        throw new Error('A carteira do RSYS está temporariamente indisponível.');
      }
      const dados = respostaGrafo.parse(await resposta.json());
      if (dados.empresa !== empresa) throw new Error('A carteira recebida pertence a outra empresa.');
      const origem = resposta.headers.get('X-Data-As-Of');
      if (!origem || !origemVigente(origem, Date.now(), validade)) throw new Error('A carteira do RSYS está desatualizada.');
      return { dados, origem };
    },
  });
  const vigente = useOrigemVigente(consulta.data?.origem, validade);

  if (isLoading || carregandoFilial || (filial && consulta.isPending)) {
    return <LoadingState className="h-full min-h-0" message="Carregando grafo da carteira" />;
  }
  if (!filial) return <EmptyState className="h-full flex-1" title="Grafo indisponível para esta empresa" message="Selecione a Casa da Transmissão ou a Casa do Chevrolet." />;
  if (consulta.isError || !vigente) {
    const mensagem = consulta.error instanceof ZodError
      ? 'O RSYS retornou dados em um formato inesperado.'
      : consulta.error?.message ?? 'A carteira do RSYS está desatualizada.';
    return <ErrorState className="h-full flex-1" title="Não foi possível carregar o grafo da carteira"
      message={mensagem} onRetry={() => void consulta.refetch()} />;
  }
  if (!consulta.data?.dados.clientes.length) return <EmptyState className="h-full flex-1" title="Nenhuma compra nos últimos 12 meses" message={filial.nome} />;
  return <Carteira key={`${user?.id}:${empresa}`} dados={consulta.data.dados} filial={filial.nome} />;
}
