import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw, SlidersHorizontal } from 'lucide-react';

import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { WorkspaceIconButton, WorkspaceToolbar } from '@/components/enterprise/WorkspaceToolbar';
import { ProdutividadeAtividades } from '@/components/operacional/ProdutividadeAtividades';
import { ProdutividadeDashboard, type ProdutividadeLinha, type ProdutividadeResumo } from '@/components/operacional/ProdutividadeDashboard';
import type { ProdutividadeColaborador } from '@/components/operacional/produtividadeColaborador';
import type { ProdutividadePeriodo } from '@/components/operacional/produtividadeExcel';
import { PelegriniTabs } from '@/components/pelegrini/PelegriniTabs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import type { Empresa } from '@/hooks/useEmpresaConfig';
import { supabase } from '@/integrations/supabase/client';
import { resolveCodEmpresaBiParam } from '@/utils/filialEndpoint';

import { origemVigente, useOrigemVigente } from '@/hooks/useOrigemVigente';

type Dados = {
  origem_dados: string;
  cod_empresa_bi: number;
  cod_empresas: number[];
  data_ini: string | null;
  data_fim: string | null;
  resumo: ProdutividadeResumo;
  por_dia_responsavel: ProdutividadeLinha[];
  guarda_por_dia: [string, number][];
};

type Filtros = ProdutividadePeriodo;
const overviewTab = 'produtividade-visao-geral';
const activityTab = 'produtividade-atividades';

function mesAtual(): Filtros {
  const hoje = new Date();
  const ano = hoje.getFullYear();
  const mes = hoje.getMonth();
  const prefixo = ano + '-' + String(mes + 1).padStart(2, '0') + '-';
  const ultimoDia = new Date(ano, mes + 1, 0).getDate();
  return { inicio: prefixo + '01', fim: prefixo + ultimoDia, filial: '2' };
}

function filtrosIniciais(): Filtros {
  return { inicio: '', fim: '', filial: '2' };
}

function formatDate(date: string) {
  return date.split('-').reverse().join('/');
}

const endpoint = '/api/operacional/preparado/produtividade';
const camposAtividade = [
  'data_atividade', 'identificacao_responsavel', 'nome_responsavel', 'pedidos_separados', 'unidades_separadas',
  'pedidos_conferidos', 'unidades_pedidos_marcados_conferidos', 'pedidos_com_leitura',
  'unidades_conferidas_registradas', 'notas_lancadas', 'unidades_guardadas',
] as const;

async function consultaFilial(inicio: string, fim: string, filial: string, signal?: AbortSignal) {
  if (!['2', '3'].includes(filial)) throw new Error('Selecione uma filial da Casa Chevrolet.');
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('Entre novamente para consultar a produtividade.');
  const headers = { Authorization: 'Bearer ' + data.session.access_token };
  const base = new URLSearchParams({ cod_empresa_bi: '10041', cod_empresa: filial });
  if (inicio || fim) { base.set('data_ini', inicio); base.set('data_fim', fim); }
  return async (extra: Record<string, string> = {}) => {
    const params = new URLSearchParams(base);
    for (const [key, value] of Object.entries(extra)) params.set(key, value);
    const response = await fetch(endpoint + '?' + params, { headers, cache: 'no-store', signal });
    if (response.status === 409) throw new SnapshotAlterado();
    if (!response.ok) throw new Error('Não foi possível consultar a produtividade (HTTP ' + response.status + ').');
    const result = await response.json();
    if (result.cod_empresa_bi !== 10041 || result.cod_empresas?.length !== 1 || result.cod_empresas[0] !== Number(filial))
      throw new Error('A resposta não corresponde à filial da Casa Chevrolet selecionada.');
    if (!result.origem_dados || !origemVigente(result.origem_dados)) throw new Error('Os dados de produtividade venceram.');
    return result;
  };
}

class SnapshotAlterado extends Error {}

export async function buscarProdutividade(_empresa: Empresa, inicio: string, fim: string, filial: string, signal?: AbortSignal): Promise<Dados> {
  const ler = await consultaFilial(inicio, fim, filial, signal);
  const result = await ler();
  if (!result.resumo || !Array.isArray(result.guarda_por_dia) || !Array.isArray(result.por_responsavel) ||
      result.por_responsavel.some((row: ProdutividadeLinha) => row.cod_empresa !== Number(filial) || row.cod_empresa_bi !== 10041))
    throw new Error('Resposta de produtividade inválida para a Casa Chevrolet.');
  return { ...result, por_dia_responsavel: result.por_responsavel };
}

async function buscarAtividades(inicio: string, fim: string, filial: string, signal?: AbortSignal) {
  const ler = await consultaFilial(inicio, fim, filial, signal);
  const limit = 2000;
  async function carregar() {
    const primeira = await ler({ visao: 'atividades', limit: String(limit) });
    const paginas = [primeira];
    for (let offset = limit; offset < primeira.total; offset += 4 * limit) {
      const lote = [];
      for (let pos = offset; pos < Math.min(primeira.total, offset + 4 * limit); pos += limit)
        lote.push(ler({ visao: 'atividades', offset: String(pos), limit: String(limit), versao: primeira.versao }));
      paginas.push(...await Promise.all(lote));
    }
    const linhas: ProdutividadeLinha[] = [];
    for (const pagina of paginas) {
      if (pagina.versao !== primeira.versao || pagina.total !== primeira.total ||
          JSON.stringify(pagina.campos) !== JSON.stringify(camposAtividade)) throw new Error('Página de atividades inválida.');
      for (const linha of pagina.linhas) {
        if (linha.length !== camposAtividade.length) throw new Error('Registro de produtividade incompleto.');
        const row = Object.fromEntries(camposAtividade.map((campo, i) => [campo, linha[i]]));
        linhas.push({ ...row, cod_empresa_bi: 10041, cod_empresa: Number(filial) } as ProdutividadeLinha);
      }
    }
    if (linhas.length !== primeira.total) throw new Error('Consulta de atividades incompleta.');
    return { linhas, origem_dados: String(primeira.origem_dados) };
  }
  try { return await carregar(); }
  catch (error) { if (error instanceof SnapshotAlterado) return carregar(); throw error; }
}

function selecionarProdutividadeEstoque(dados: Dados): Dados {
  const usuariosNotasAdministrativas = new Set([
    import.meta.env.VITE_PRODUTIVIDADE_USUARIO_NF_ADMIN_FILIAL_2,
    ...(import.meta.env.VITE_PRODUTIVIDADE_USUARIOS_NF_ADMIN_FILIAL_2 ?? '').split(','),
  ].map(id => id?.trim()).filter(Boolean));
  if (usuariosNotasAdministrativas.size === 0) return dados;

  let notasAdministrativas = 0;
  const por_dia_responsavel = dados.por_dia_responsavel.flatMap(row => {
    if (Number(row.cod_empresa) !== 2 || !usuariosNotasAdministrativas.has(row.identificacao_responsavel)) return [row];

    notasAdministrativas += Number(row.notas_lancadas) || 0;
    const temAtividadeEstoque = row.pedidos_separados > 0 || row.unidades_separadas > 0 ||
      row.pedidos_conferidos > 0 || row.unidades_pedidos_marcados_conferidos > 0 ||
      row.unidades_conferidas_registradas > 0 || row.unidades_guardadas > 0;
    return temAtividadeEstoque ? [{ ...row, notas_lancadas: 0 }] : [];
  });
  return {
    ...dados,
    por_dia_responsavel,
    resumo: {
      ...dados.resumo,
      notas_lancadas: Math.max(0, dados.resumo.notas_lancadas - notasAdministrativas),
    },
  };
}

function FiltrosProdutividade({ value, onApply }: { value: Filtros; onApply: (filtros: Filtros) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const defaults = filtrosIniciais();
  const hasPeriod = value.inicio !== defaults.inicio || value.fim !== defaults.fim;
  const activeCount = Number(hasPeriod) + Number(value.filial !== defaults.filial);
  const valid = (!draft.inicio && !draft.fim) || Boolean(draft.inicio && draft.fim && draft.inicio <= draft.fim);

  return (
    <Popover open={open} onOpenChange={next => {
      if (next) setDraft(value);
      setOpen(next);
    }}>
      <PopoverTrigger asChild>
        <WorkspaceIconButton active={activeCount > 0} label={activeCount ? `Filtros (${activeCount})` : 'Filtros'} title="Filtros">
          <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
        </WorkspaceIconButton>
      </PopoverTrigger>
      <PopoverContent aria-label="Filtros de produtividade" align="end" className="operational-overlay w-[min(92vw,24rem)] p-3">
        <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          if (!valid) return;
          onApply(draft);
          setOpen(false);
        }}>
          <Button type="button" variant="outline" size="sm" aria-pressed={!draft.inicio && !draft.fim}
            onClick={() => setDraft(current => ({ ...current, inicio: '', fim: '' }))}>Todo o histórico</Button>
          <Button type="button" variant="ghost" size="sm"
            onClick={() => setDraft({ ...mesAtual(), filial: draft.filial })}>Mês atual</Button>
          <div className="grid grid-cols-2 gap-2">
            <div className="min-w-0 space-y-1">
              <Label htmlFor="produtividade-inicio" className="text-xs">Data inicial</Label>
              <Input id="produtividade-inicio" type="date" value={draft.inicio} className="h-8 min-w-0 px-2 text-sm"
                onChange={event => setDraft(current => ({ ...current, inicio: event.target.value }))} />
            </div>
            <div className="min-w-0 space-y-1">
              <Label htmlFor="produtividade-fim" className="text-xs">Data final</Label>
              <Input id="produtividade-fim" type="date" value={draft.fim} className="h-8 min-w-0 px-2 text-sm"
                onChange={event => setDraft(current => ({ ...current, fim: event.target.value }))} />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="produtividade-filial" className="text-xs">Filial</Label>
            <select id="produtividade-filial" value={draft.filial} className="block h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
              onChange={event => setDraft(current => ({ ...current, filial: event.target.value }))}>
              <option value="2">Filial 2</option>
              <option value="3">Filial 3</option>
            </select>
          </div>
          {!valid && <p role="alert" className="text-xs text-destructive">Informe um período com data inicial anterior ou igual à final.</p>}
          <div className="flex justify-end gap-2 border-t pt-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setDraft({ ...filtrosIniciais(), filial: draft.filial })}>Limpar</Button>
            <Button type="submit" size="sm" disabled={!valid}>Aplicar</Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export default function ProdutividadePage() {
  const { empresa, isLoading, usuarioId } = useEmpresaAtiva();
  const { filialAtiva } = useFilialSelecionada();
  const companhia = resolveCodEmpresaBiParam(empresa, filialAtiva);
  const [filters, setFilters] = useState(filtrosIniciais);
  const [activeTab, setActiveTab] = useState(overviewTab);
  const [collaborator, setCollaborator] = useState<ProdutividadeColaborador | null>(null);
  const [activityActions, setActivityActions] = useState<HTMLDivElement | null>(null);
  const activityPanel = useRef<HTMLElement>(null);
  const focusActivity = useRef(false);
  const { inicio, fim, filial } = filters;
  const query = useQuery({
    queryKey: ['produtividade-chevrolet', empresa?.id, usuarioId, companhia, inicio, fim, filial],
    queryFn: ({ signal }) => buscarProdutividade(empresa!, inicio, fim, filial, signal),
    select: selecionarProdutividadeEstoque,
    enabled: !!empresa && companhia === '10041',
    staleTime: 0,
    refetchInterval: q => q.state.data?.origem_dados ? 15_000 : false,
    retry: false,
  });

  const atividades = useQuery({
    queryKey: ['produtividade-atividades', empresa?.id, usuarioId, companhia, inicio, fim, filial],
    queryFn: ({ signal }) => buscarAtividades(inicio, fim, filial, signal),
    enabled: !!empresa && companhia === '10041' && activeTab === activityTab,
    staleTime: 0, refetchInterval: 15_000, retry: false,
  });
  const vigente = useOrigemVigente(query.data?.origem_dados);
  const atividadesVigentes = useOrigemVigente(atividades.data?.origem_dados);
  const dados = vigente ? query.data : undefined;
  const registros = useMemo(() => atividades.data && dados
    ? selecionarProdutividadeEstoque({ ...dados, por_dia_responsavel: atividades.data.linhas }).por_dia_responsavel : undefined,
    [atividades.data, dados]);
  const detalhesCarregando = activeTab === activityTab && (!registros || !atividadesVigentes) && !atividades.isError;

  useEffect(() => {
    if (activeTab === activityTab && focusActivity.current) {
      activityPanel.current?.focus();
      focusActivity.current = false;
    }
  }, [activeTab]);

  function openCollaboratorActivity(person: ProdutividadeColaborador) {
    focusActivity.current = true;
    setCollaborator(person);
    setActiveTab(activityTab);
  }

  if (isLoading) return <LoadingState message="Carregando empresa" />;
  if (companhia !== '10041') {
    return <main className="p-4 text-sm text-muted-foreground" aria-label="Produtividade diária">Selecione a Casa Chevrolet para consultar a produtividade.</main>;
  }

  const periodo = !inicio && !fim ? 'Todo o histórico' : inicio === fim ? formatDate(inicio) : formatDate(inicio) + ' a ' + formatDate(fim);
  return (
    <main className="operational-dashboard flex h-full min-h-0 min-w-0 flex-col overflow-auto" aria-label="Produtividade diária">
      <WorkspaceToolbar
        className="px-2 pt-2 sm:px-3 max-md:pl-14 [&>div:first-child]:basis-28"
        actions={(
          <>
            <WorkspaceIconButton label="Atualizar dados" aria-busy={query.isFetching || undefined}
              disabled={query.isFetching} onClick={() => { void query.refetch(); if (activeTab === activityTab) void atividades.refetch(); }}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
            </WorkspaceIconButton>
            <div className="contents" ref={setActivityActions} />
            <FiltrosProdutividade value={filters} onApply={setFilters} />
          </>
        )}
      >
        <PelegriniTabs ariaLabel="Visões de produtividade" className="estoque-tabs"
          value={activeTab} onValueChange={setActiveTab}
          items={[
            { value: overviewTab, label: 'Visão geral' },
            { value: activityTab, label: 'Atividades por dia e responsável' },
          ]} />
      </WorkspaceToolbar>
      <p className="shrink-0 px-2 pt-1 text-xs font-medium tabular-nums text-foreground sm:px-3" aria-live="polite">{periodo}</p>
      {(query.isLoading || !vigente && !query.isError || detalhesCarregando && !!dados) && <LoadingState message="Carregando produtividade" variant="content" />}
      {query.isError && <ErrorState message={query.error instanceof Error ? query.error.message : 'Não foi possível consultar os dados.'} onRetry={() => query.refetch()} />}
      {activeTab === activityTab && atividades.isError && <ErrorState message="Não foi possível carregar as atividades." onRetry={() => atividades.refetch()} />}
      <section id={'pelegrini-tabpanel-' + overviewTab} aria-labelledby={'pelegrini-tab-' + overviewTab}
        role="tabpanel" tabIndex={0} hidden={activeTab !== overviewTab}
        className={activeTab === overviewTab ? 'flex flex-1 flex-col gap-2 p-2 outline-none sm:p-3' : 'hidden'}>
        {activeTab === overviewTab && dados && (
          <ProdutividadeDashboard key={[inicio, fim, filial].join('|')} rows={dados.por_dia_responsavel}
            guardaPorDia={dados.guarda_por_dia} resumo={dados.resumo} onCollaborator={openCollaboratorActivity} />
        )}
      </section>
      <section id={'pelegrini-tabpanel-' + activityTab} aria-labelledby={'pelegrini-tab-' + activityTab}
        ref={activityPanel} role="tabpanel" tabIndex={0} hidden={activeTab !== activityTab} className="p-2 outline-none sm:p-3">
        {activeTab === activityTab && dados && registros && atividadesVigentes && (
          <ProdutividadeAtividades rows={registros} periodo={{ inicio: dados.data_ini || inicio, fim: dados.data_fim || fim, filial }}
            collaborator={collaborator} onCollaboratorChange={setCollaborator} actionsContainer={activityActions} />
        )}
      </section>
    </main>
  );
}
