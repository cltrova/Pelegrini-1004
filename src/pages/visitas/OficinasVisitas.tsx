import { useEffect, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { ArrowRight, Filter, RefreshCw, Search, Wrench } from 'lucide-react';
import { ComercialDataViewport } from '@/components/comercial/compact';
import { LoadingState } from '@/components/common/LoadingState';
import { WorkspaceIconButton } from '@/components/enterprise/WorkspaceToolbar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useViewportPageSize } from './useViewportPageSize';
import { RolagemVisitas } from './RolagemVisitas';
import { cn } from '@/lib/utils';
import { formatCnpjDisplay, formatPeriod } from '@/utils/formatters';
import { proximoOffset, TAMANHO_LOTE_VISITAS, type CarregarOficinas, type DadosOficina, type SessaoVisitas, type StatusOficina } from './visitasApi';

const statusLabels = {
  visitada: 'Com visita registrada',
  sem_visita: 'Sem visita registrada',
  a_conferir: 'A conferir',
} satisfies Record<StatusOficina, string>;
const filtrosStatus = { todas: 'Todas', ...statusLabels };
const statusVisiveis = ['todas', 'visitada', 'sem_visita'] as const;
const filtrosVazios = { busca: '', uf: '', cidade: '', bairro: '' };

type Props = {
  usuario: string;
  filial: SessaoVisitas['filiais'][number];
  carregar: CarregarOficinas;
  acoesContainer: HTMLDivElement | null;
  onSelecionar?: (dados: DadosOficina) => void;
  ambiente?: boolean;
};

export function OficinasVisitas({ usuario, filial, carregar, acoesContainer, onSelecionar, ambiente = false }: Props) {
  const { viewport, pageSize } = useViewportPageSize(Boolean(onSelecionar) && !ambiente, 68, 52);
  const porPagina = ambiente ? TAMANHO_LOTE_VISITAS : pageSize;
  const [textoBusca, setTextoBusca] = useState('');
  const [status, setStatus] = useState<(typeof statusVisiveis)[number]>('todas');
  const [cidadeRascunho, setCidadeRascunho] = useState<string | null>(null);
  const [bairroSelecionado, setBairroSelecionado] = useState('');
  const [filtros, setFiltros] = useState(filtrosVazios);
  const [pagina, setPagina] = useState(0);
  const query = useInfiniteQuery({
    queryKey: ['oficinas-visitas', ambiente ? 'rolagem' : onSelecionar ? 'busca' : 'gerencia', usuario, filial, status, filtros, pagina, porPagina],
    initialPageParam: pagina * porPagina,
    getNextPageParam: (ultima: Awaited<ReturnType<CarregarOficinas>>, _paginas, offset) =>
      ambiente ? proximoOffset(offset, ultima.oficinas.length, ultima.total) : undefined,
    retry: false,
    placeholderData: keepPreviousData,
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams({ ...filial, limit: String(porPagina), offset: String(pageParam) });
      if (!onSelecionar) params.set('status', status);
      for (const [key, value] of Object.entries(filtros)) if (value) params.set(key, value);
      return carregar(params, signal);
    },
    select: ({ pages }) => ({
      catalogo: pages[0].catalogo,
      bairros: pages[0].bairros ?? [],
      total: pages[pages.length - 1].total,
      oficinas: Array.from(new Map(pages.flatMap((lote) => lote.oficinas.map((oficina) => [oficina.id, oficina] as const))).values()),
    }),
  });
  useEffect(() => { setPagina(0); }, [porPagina]);
  const catalogo = query.data?.catalogo;
  const cidadeSelecionada = (cidadeRascunho === null || cidadeRascunho === catalogo?.cidade) ? catalogo?.cidade ?? '' : '';
  const bairros = cidadeSelecionada ? query.data?.bairros ?? [] : [];
  const total = query.data?.total ?? 0;
  const paginas = Math.ceil(total / porPagina);
  const carregando = query.isPending || query.isPlaceholderData;

  useEffect(() => {
    if (!ambiente && query.isSuccess && !carregando) setPagina((atual) => Math.min(atual, Math.max(paginas - 1, 0)));
  }, [ambiente, carregando, paginas, query.isSuccess]);

  function aplicar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const valor = (campo: string) => String(form.get(campo) ?? '').trim();
    setPagina(0);
    setFiltros({
      busca: textoBusca.trim(),
      uf: valor('uf'),
      cidade: cidadeSelecionada,
      bairro: bairros.includes(bairroSelecionado) ? bairroSelecionado : '',
    });
  }

  function buscar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPagina(0);
    setFiltros((atual) => ({ ...atual, busca: textoBusca.trim() }));
  }

  function limpar() {
    setPagina(0);
    setFiltros(filtrosVazios);
    setTextoBusca('');
    setCidadeRascunho(null);
    setBairroSelecionado('');
  }

  return (
    <Collapsible asChild>
      <section aria-label="Busca de oficinas" data-vazio={!carregando && query.data && total === 0 || undefined}
        data-quantidade={!carregando && query.data && total > 0 ? Math.min(query.data.oficinas.length, 6) : undefined}
        className="flex min-h-0 min-w-0 flex-1 flex-col">
        {acoesContainer && createPortal(
          <div role="group" aria-label="Ações de oficinas" className="flex items-center gap-1.5">
            <CollapsibleTrigger asChild>
              <WorkspaceIconButton label="Filtros" disabled={!catalogo}
                active={Boolean(filtros.uf || filtros.cidade || filtros.bairro)}>
                <Filter aria-hidden="true" />
              </WorkspaceIconButton>
            </CollapsibleTrigger>
            <WorkspaceIconButton label="Atualizar oficinas" aria-busy={query.isFetching || undefined}
              disabled={query.isFetching} onClick={() => void query.refetch()}>
              <RefreshCw aria-hidden="true" className={query.isFetching ? 'motion-safe:animate-spin' : undefined} />
            </WorkspaceIconButton>
          </div>,
          acoesContainer,
        )}
        {catalogo && (
          <CollapsibleContent asChild forceMount>
            <form aria-label="Filtros de oficinas" onSubmit={aplicar} onReset={limpar}
              className="grid max-h-[45dvh] shrink-0 grid-cols-[4.5rem_minmax(0,1fr)] gap-2 overflow-y-auto border-b bg-card px-3 py-2 data-[state=closed]:hidden sm:grid-cols-[5rem_minmax(0,11rem)_minmax(0,13rem)_auto] sm:items-end sm:justify-end sm:px-4">
              <div className="space-y-1">
                <Label htmlFor="oficina-uf">UF</Label>
                <select id="oficina-uf" name="uf" className="h-8 w-full rounded-sm border bg-background px-2 text-sm">
                  <option value={catalogo.uf}>{catalogo.uf}</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="oficina-cidade">Cidade</Label>
                <select id="oficina-cidade" name="cidade" value={cidadeSelecionada}
                  onChange={(event) => {
                    setCidadeRascunho(event.target.value);
                    setBairroSelecionado('');
                  }}
                  className="h-8 w-full rounded-sm border bg-background px-2 text-sm">
                  <option value="">Selecione a cidade</option>
                  <option value={catalogo.cidade}>{catalogo.cidade}</option>
                </select>
              </div>
              <div className="col-span-2 min-w-0 space-y-1 sm:col-span-1">
                <Label htmlFor="oficina-bairro">Bairro</Label>
                <select id="oficina-bairro" name="bairro" value={bairros.includes(bairroSelecionado) ? bairroSelecionado : ''}
                  onChange={(event) => setBairroSelecionado(event.target.value)}
                  disabled={!bairros.length} className="h-8 w-full rounded-sm border bg-background px-2 text-sm disabled:text-muted-foreground">
                  <option value="">{bairros.length ? 'Todos os bairros' : cidadeSelecionada ? 'Nenhum bairro disponível' : 'Selecione a cidade primeiro'}</option>
                  {bairros.map((bairro) => <option key={bairro} value={bairro}>{bairro}</option>)}
                </select>
              </div>
              <div className="col-span-2 flex justify-end gap-2 sm:col-span-1">
                <Button type="reset" variant="ghost" size="sm" className="h-8">Limpar</Button>
                <Button type="submit" size="sm" className="h-8">Aplicar</Button>
              </div>
            </form>
          </CollapsibleContent>
        )}
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-1.5 sm:px-4">
          <form aria-label="Pesquisar oficinas" onSubmit={buscar} className="flex w-full min-w-0 items-center gap-1.5 sm:w-80">
            <Label htmlFor="oficina-busca" className="sr-only">Nome ou CNPJ</Label>
            <Input id="oficina-busca" type="search" name="busca" maxLength={200} className="h-8 min-w-0 text-base md:text-sm"
              placeholder="Nome, razão social ou CNPJ" value={textoBusca} onChange={(event) => setTextoBusca(event.target.value)} />
            <Button type="submit" variant="outline" size="sm" className="h-8 gap-1.5 px-2.5 text-xs [&_svg]:size-3.5">
              <Search aria-hidden="true" />Buscar
            </Button>
          </form>
          {!onSelecionar && (
            <div role="group" aria-label="Situação da visita"
              className="inline-grid min-w-0 max-w-full grid-cols-[auto_repeat(2,minmax(0,1fr))] gap-0.5 rounded-md border bg-muted/60 p-0.5">
              {statusVisiveis.map((opcao) => (
                <Button key={opcao} type="button" size="sm" variant="ghost" aria-pressed={status === opcao}
                  className="h-auto min-h-8 whitespace-normal rounded-sm border border-transparent px-2 py-1 text-xs leading-tight text-muted-foreground hover:bg-background/70 hover:text-foreground focus-visible:z-10 focus-visible:ring-offset-0 aria-pressed:border-primary/25 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm sm:min-h-7 sm:px-2.5"
                  onClick={() => { setStatus(opcao); setPagina(0); }}>
                  {filtrosStatus[opcao]}
                </Button>
              ))}
            </div>
          )}
          {catalogo && (
            <span className="text-xs text-muted-foreground sm:ml-auto">
              {catalogo.cidade} · {catalogo.uf} · <a className="underline-offset-2 hover:underline focus:underline"
                href={catalogo.fonte} target="_blank" rel="noreferrer">Receita Federal · {formatPeriod(catalogo.competencia)}</a>
            </span>
          )}
        </div>
        <div ref={viewport} className="flex min-h-0 flex-1 flex-col">
        <ComercialDataViewport key={ambiente ? JSON.stringify(filtros) : undefined}
          ariaLabel="Resultados da busca de oficinas"
          className={cn('flex-1 px-3 sm:px-4', ambiente ? 'pb-2' : 'py-2')}>
          {carregando && <LoadingState message="Carregando oficinas" variant="content" className="min-h-full" />}
          {query.isError && !query.isFetchNextPageError && <p role="alert" className="rounded-sm border bg-card p-3 text-sm text-destructive">{query.error.message}</p>}
          {!carregando && query.data && (total === 0 ? (
            ambiente ? (
              <div className="visitas-vazio" role="status">
                <span className="visitas-vazio__icone" aria-hidden="true"><Wrench /></span>
                <h2>Nenhuma oficina encontrada</h2>
                <p>Confira a busca ou os filtros para encontrar uma oficina.</p>
                {(textoBusca || Object.values(filtros).some(Boolean)) && <Button type="button" variant="outline" onClick={limpar}>Limpar busca</Button>}
              </div>
            ) : <p className="rounded-sm border bg-card p-3 text-sm text-muted-foreground">Nenhuma oficina encontrada com os filtros selecionados.</p>
          ) : (
            <table className={cn('w-full text-sm', onSelecionar && 'oficinas-visitador', !onSelecionar && 'min-w-[39rem]')}>
              <caption className="sr-only">{onSelecionar ? 'Oficinas para preencher o relatório' : 'Oficinas e histórico da filial'}</caption>
              <thead className="sticky top-0 z-10 bg-card text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 text-left font-medium">Oficina</th>
                  {(onSelecionar ? ['CNPJ', 'Bairro'] : ['CNPJ', 'Bairro', 'Situação', 'Última visita']).map((label) => (
                    <th key={label} scope="col" className={cn('whitespace-nowrap px-3 py-2 text-center font-medium',
                      onSelecionar && label === 'Bairro' && 'hidden sm:table-cell')}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {query.data.oficinas.map((oficina) => (
                  <tr key={oficina.id} className="border-b hover:bg-muted/40">
                    <td className="break-words px-3 py-2 text-left">
                      {onSelecionar ? (
                        <button type="button" title={oficina.nome} aria-label={`Preencher relatório para ${oficina.nome}`}
                          className="rounded-sm text-left font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => onSelecionar({
                            nome_cliente: oficina.nome_cadastrado || oficina.nome,
                            cnpj: formatCnpjDisplay(oficina.cnpj),
                            bairro: oficina.bairro,
                            cidade: `${query.data.catalogo.cidade} - ${query.data.catalogo.uf}`,
                          })}>
                          {oficina.nome}<ArrowRight aria-hidden="true" className="ml-1 inline-block size-3.5" />
                        </button>
                      ) : <div className="font-medium">{oficina.nome}</div>}
                      {oficina.origem === 'historico' && <span className="block text-xs text-muted-foreground">
                        {onSelecionar ? 'Nos meus relatórios' : 'Só no histórico'}
                      </span>}
                      {oficina.razao_social && oficina.razao_social !== oficina.nome && (
                        <span title={oficina.razao_social} className="block text-xs text-muted-foreground">{oficina.razao_social}</span>
                      )}
                      {oficina.nome_cadastrado && oficina.nome_cadastrado !== oficina.razao_social && (
                        <span className="block text-xs text-muted-foreground">No relatório · {oficina.nome_cadastrado}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-center tabular-nums">{formatCnpjDisplay(oficina.cnpj) || '—'}</td>
                    <td className={cn('px-3 py-2 text-center', onSelecionar && 'hidden sm:table-cell')}>{oficina.bairro || '—'}</td>
                    {!onSelecionar && (
                      <>
                        <td className="whitespace-nowrap px-3 py-2 text-center">
                          {oficina.status ? (
                            <Badge variant={oficina.status === 'sem_visita' ? 'secondary' : 'outline'}
                              title={oficina.status === 'a_conferir' ? 'Possível vínculo com um relatório sem CNPJ confirmado' : undefined}
                              className={oficina.status === 'visitada'
                                ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400'
                                : oficina.status === 'a_conferir' ? 'border-amber-500/40 text-amber-700 dark:text-amber-400' : undefined}>
                              {statusLabels[oficina.status]}
                            </Badge>
                          ) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-center tabular-nums">
                          {oficina.ultima_visita ? oficina.ultima_visita.split('-').reverse().join('/') : '—'}
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
          {ambiente && query.data && total > 0 && (
            <RolagemVisitas disponivel={query.hasNextPage && !query.isFetching}
              buscando={query.isFetchingNextPage} erro={query.isFetchNextPageError} carregar={query.fetchNextPage} />
          )}
        </ComercialDataViewport>
        </div>
        {query.data && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-xs text-muted-foreground sm:px-4">
            <span role="status">{total === 1 ? '1 resultado' : `${total.toLocaleString('pt-BR')} resultados`}</span>
            {!ambiente && paginas > 1 && (
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" size="sm" disabled={query.isFetching || pagina === 0} onClick={() => setPagina(pagina - 1)}>Anterior</Button>
                <span>Página {pagina + 1} de {paginas}</span>
                <Button type="button" variant="outline" size="sm" disabled={query.isFetching || pagina + 1 >= paginas} onClick={() => setPagina(pagina + 1)}>Próxima</Button>
              </div>
            )}
          </div>
        )}
      </section>
    </Collapsible>
  );
}
