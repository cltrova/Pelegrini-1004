import { useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useComercialData } from '@/hooks/useComercialData';
import type { useHistoricoGeograficoPreparado } from '@/hooks/useHistoricoGeograficoPreparado';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { isCliente1004 } from '@/config/cliente1004';
import type { ComercialFilters } from '@/types/comercial';
import { commercialInsights, geoHistoryPeriod, preparedCommercialInsights } from '@/components/comercial/geografia/geoCommercialInsights';
import { Evolution, Opportunities } from '@/components/comercial/geografia/GeoInsights';
import { defaultGeoFilters, type Opportunity } from '@/components/comercial/geografia/geografiaApi';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { GeoMap } from '@/components/comercial/geografia/GeoMap';
import { GeoRanking } from '@/components/comercial/geografia/GeoRanking';
import { normalizeState } from '@/components/comercial/geografia/geoMapData';
import { geoLevelLabels, geoPeriod, geoValue, normalizedGeoText, type GeoItem, type GeoLevel } from '@/components/comercial/geografia/geografiaApi';
import {
  carregarMunicipiosComercial, localizarClientes, rankingGeografico, recortarClientes, totaisGeograficos,
  type ClienteGeoComercial, type ClienteLocalizado, type MetricaGeoComercial, type SelecaoGeoComercial,
} from '@/components/comercial/geografia/geoComercialData';
import '@/components/comercial/geografia/geoTypography.css';
import './GeografiaGerencialPage.css';

interface Props {
  clientes: readonly ClienteGeoComercial[];
  periodo?: { inicio: string; fim: string };
  filtros: ReactNode;
  carregando: boolean;
  erro: boolean;
  onRetryComercial: () => void;
  toolbarTarget?: HTMLDivElement | null;
  filters?: ComercialFilters;
  preparado?: ReturnType<typeof useHistoricoGeograficoPreparado>;
}

const niveis = Object.entries(geoLevelLabels) as [GeoLevel, string][];
const porPagina = 50;

function ClientesDaLocalidade({ rows, showLastPurchase = false }: { rows: ClienteLocalizado[]; showLastPurchase?: boolean }) {
  const [busca, setBusca] = useState('');
  const [maximo, setMaximo] = useState(porPagina);
  const termo = normalizedGeoText(busca);
  const filtrados = rows.filter(({ cliente }) =>
    normalizedGeoText([cliente.razao, cliente.fantasia, cliente.cidade, cliente.uf].filter(Boolean).join(' ')).includes(termo));

  return (
    <div className="geo-local-records">
      <div className="geo-local-records-tools">
        <Input type="search" aria-label="Buscar clientes da localidade" placeholder="Buscar cliente"
          value={busca} onChange={event => { setBusca(event.target.value); setMaximo(porPagina); }} />
        <span className="text-xs tabular-nums text-muted-foreground" role="status">
          {geoValue(filtrados.length)} {filtrados.length === 1 ? 'cliente' : 'clientes'}
        </span>
      </div>
      <div className="geo-local-table" tabIndex={0} role="region" aria-label="Clientes da localidade">
        <table className="pelegrini-table w-full min-w-[21rem] text-xs">
          <thead>
            <tr><th>Cliente</th><th>Cidade/UF</th><th>{showLastPurchase ? 'Última compra' : 'Faturamento líquido'}</th></tr>
          </thead>
          <tbody>
            {filtrados.slice(0, maximo).map(({ cliente, locais }) => (
              <tr key={cliente.codigo}>
                <td>{cliente.fantasia || cliente.razao}</td>
                <td>{locais.cidade.label}{locais.cidade.uf ? ` / ${locais.cidade.uf}` : ''}</td>
                <td className="whitespace-nowrap text-right tabular-nums">{showLastPurchase ? cliente.ultimaCompra?.split('-').reverse().join('/') || '—' : geoValue(cliente.faturamentoLiquido, true)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {filtrados.length === 0 && <p className="geo-inline-empty">Nenhum cliente neste recorte.</p>}
      </div>
      {filtrados.length > maximo && (
        <Button type="button" variant="outline" size="sm" className="self-center"
          onClick={() => setMaximo(atual => atual + porPagina)}>Carregar mais</Button>
      )}
    </div>
  );
}

export default function ClientesGeografiaComercial({
  clientes, periodo, filtros, carregando, erro, onRetryComercial, toolbarTarget, filters, preparado,
}: Props) {
  const { codEmpresaAtiva } = useEmpresaAtiva();
  const defaults = defaultGeoFilters();
  const period = useMemo(() => periodo ?? { inicio: defaults.start!, fim: defaults.end }, [periodo, defaults.start, defaults.end]);
  const historyPeriod = geoHistoryPeriod(period);
  const inicioHistorico = preparado?.data?.primeiroDia ?? historyPeriod.inicio;
  const history = useComercialData({ ...filters, anos: [], meses: [], periodo: historyPeriod }, {
    enabled: !preparado && !carregando && !erro,
    keepPreviousData: false,
    consultarDevolucoes: false,
  });
  const dadosHistorico = preparado ?? history;
  const [opportunity, setOpportunity] = useState<Opportunity | null>(null);
  const [nivel, setNivel] = useState<GeoLevel>('regiao');
  const [metrica, setMetrica] = useState<MetricaGeoComercial>('venda');
  const [selecao, setSelecao] = useState<SelecaoGeoComercial>({});
  const [destaque, setDestaque] = useState<string | null>(null);
  const [detalhes, setDetalhes] = useState<GeoItem | null>(null);
  const retornoFoco = useRef<HTMLElement | SVGElement | null>(null);
  const primeiroNivel = useRef<HTMLButtonElement>(null);
  const catalogo = useQuery({
    queryKey: ['geografia', 'catalogo-comercial-ibge'],
    queryFn: carregarMunicipiosComercial,
    enabled: nivel === 'cidade' || !!selecao.cidade?.length,
    staleTime: Infinity,
    retry: false,
  });
  const localizados = useMemo(() => localizarClientes(clientes, catalogo.data), [clientes, catalogo.data]);
  const contexto = useMemo(() => recortarClientes(localizados, selecao, nivel), [localizados, selecao, nivel]);
  const recorte = useMemo(() => recortarClientes(localizados, selecao), [localizados, selecao]);
  const totais = useMemo(() => totaisGeograficos(recorte), [recorte]);
  const itens = useMemo(() => rankingGeografico(contexto, nivel, metrica), [contexto, nivel, metrica]);
  const marcados = (selecao[nivel] ?? []).map(item => item.key);
  const ufsMarcadas = selecao.uf ?? [];
  const ufDoMapa = ufsMarcadas.length === 1 ? normalizeState(ufsMarcadas[0].key) : undefined;
  const monetario = metrica === 'venda';
  const rotuloMetrica = monetario ? 'Faturamento líquido' : 'Compradores';
  const periodoTexto = periodo ? geoPeriod({ start: periodo.inicio, end: periodo.fim }) : 'Período filtrado em Clientes';
  const carregandoCidades = nivel === 'cidade' && catalogo.isPending;
  const clientesDetalhe = useMemo(() => detalhes ? contexto.filter(row => row.locais[nivel].key === detalhes.key) : [],
    [contexto, detalhes, nivel]);
  const totaisDetalhe = useMemo(() => totaisGeograficos(clientesDetalhe), [clientesDetalhe]);
  const ibgeDetalhe = nivel === 'cidade' && detalhes && /^\d{7}$/.test(detalhes.key) ? detalhes.key : undefined;

  const insights = useMemo(() => preparado
    ? preparedCommercialInsights(preparado.data, period, selecao, nivel, catalogo.data)
    : commercialInsights(history.pedidos ?? [], period, selecao, nivel, isCliente1004(codEmpresaAtiva), catalogo.data),
    [preparado, history.pedidos, period, selecao, nivel, codEmpresaAtiva, catalogo.data]);
  const counts = dadosHistorico.isLoading || dadosHistorico.error
    ? { semCompra: null, inativos90: null, inativos180: null, declines: [] } : insights.counts;

  function alternarLocal(item: GeoItem, combinar: boolean) {
    const cadastrado = itens.find(local => local.key === item.key) ?? item;
    setSelecao(atual => {
      const locais = atual[nivel] ?? [];
      if (locais.some(local => local.key === item.key)) {
        return { ...atual, [nivel]: locais.filter(local => local.key !== item.key) };
      }
      return { ...atual, [nivel]: combinar ? [...locais, cadastrado] : [cadastrado] };
    });
  }

  function abrirDetalhes(item: GeoItem) {
    retornoFoco.current = document.activeElement as HTMLElement | SVGElement | null;
    setDetalhes(item);
  }

  return (
    <section className="geo-page geo-commercial" aria-label="Inteligência geográfica">
      {toolbarTarget && createPortal(filtros, toolbarTarget)}
      {toolbarTarget === undefined && <div className="geo-standalone-filter">{filtros}</div>}
      <div className="geo-controls geo-commercial-controls">
        <div className="geo-segment" role="group" aria-label="Nível geográfico">
          {niveis.map(([valor, rotulo], i) => (
            <button type="button" ref={i === 0 ? primeiroNivel : undefined} key={valor} aria-pressed={nivel === valor} onClick={() => {
              setNivel(valor);
              setDestaque(null);
            }}>{rotulo}</button>
          ))}
        </div>
        <label className="geo-select">
          <span>Métrica</span>
          <select aria-label="Métrica" value={metrica} onChange={event => setMetrica(event.target.value as MetricaGeoComercial)}>
            <option value="venda">Faturamento líquido</option>
            <option value="compradores">Compradores</option>
          </select>
        </label>
        {nivel === 'uf' && ufDoMapa && (
          <Button type="button" variant="outline" size="sm" className="h-8"
            onClick={() => { setNivel('cidade'); setDestaque(null); }}>Ver cidades de {ufDoMapa}</Button>
        )}
      </div>
      <div className="geo-commercial-recap" aria-label="Totais do recorte" aria-live="polite">
        <span>Faturamento líquido <strong>{carregando || erro || carregandoCidades ? '—' : geoValue(totais.venda, true)}</strong></span>
        <span>Compradores <strong>{carregando || erro || carregandoCidades ? '—' : geoValue(totais.compradores)}</strong></span>
      </div>
      {Object.values(selecao).some(items => items.length > 0) && (
        <div className="geo-applied" aria-label="Filtros geográficos aplicados">
          {niveis.flatMap(([level, label]) => (selecao[level] ?? []).map(item => (
            <button key={`${level}:${item.key}`} type="button" aria-label={`Remover ${item.label}`}
              onClick={() => setSelecao(atual => ({ ...atual, [level]: (atual[level] ?? []).filter(local => local.key !== item.key) }))}>
              <span>{label} · {item.label}</span><X size={13} aria-hidden="true" />
            </button>
          )))}
        </div>
      )}

      {carregando ? (
        <LoadingState message="Carregando a distribuição geográfica" variant="content" className="geo-page-state" />
      ) : erro ? (
        <ErrorState title="Não foi possível carregar a distribuição geográfica"
          message="A consulta de clientes do Comercial está indisponível." className="geo-page-state" onRetry={onRetryComercial} />
      ) : (
        <div className="geo-commercial-content" role="region" aria-label="Distribuição geográfica dos clientes">
          {catalogo.isError && nivel === 'cidade' && (
            <p className="geo-panel-note" role="status">Os geocódigos estão indisponíveis. Consulte as cidades pelo ranking.</p>
          )}
          <div className="geo-commercial-grid">
            <section className="geo-panel geo-panel--mapa" aria-label="Mapa">
              <GeoMap level={nivel} items={carregandoCidades ? [] : itens} selected={marcados}
                highlighted={destaque} state={ufDoMapa} onSelect={alternarLocal} onHighlight={setDestaque}
                onDetails={abrirDetalhes} metricLabel={rotuloMetrica} formatValue={value => geoValue(value, monetario)} />
            </section>
            {carregandoCidades ? (
              <LoadingState message="Carregando municípios do IBGE" variant="content" className="geo-page-state" />
            ) : (
              <GeoRanking key={nivel} level={nivel} monetary={monetario} locations={itens}
                selected={marcados} active={destaque} onActive={setDestaque} onSelect={alternarLocal} onDetails={abrirDetalhes} />
            )}
            <Evolution data={insights.series} loading={dadosHistorico.isLoading} failed={!!dadosHistorico.error} />
            <Opportunities summary={{ opportunities: counts }} onOpen={category => setOpportunity(category ?? 'semCompra')}
              onDetails={item => { setSelecao(current => ({...current, [nivel]: [item]})); setOpportunity('semCompra'); }}
              note={dadosHistorico.error ? 'Histórico indisponível para calcular oportunidades.' :
                'Base: clientes com compras no histórico de ' + geoPeriod({start: inicioHistorico, end: historyPeriod.fim})} />
          </div>
        </div>
      )}
      <Sheet open={!!opportunity} onOpenChange={open => { if (!open) setOpportunity(null); }}>
        <SheetContent className="geo-detail-sheet">
          <SheetHeader className="geo-detail-heading"><SheetTitle>Clientes · {opportunity === 'inativos90' ? 'Inativos há mais de 90 dias' : opportunity === 'inativos180' ? 'Inativos há mais de 180 dias' : 'Sem compra no período'}</SheetTitle>
            <SheetDescription>{periodoTexto} · Histórico consultado a partir de {inicioHistorico.split('-').reverse().join('/')}</SheetDescription></SheetHeader>
          <ClientesDaLocalidade rows={opportunity ? insights.opportunities[opportunity] : []} showLastPurchase />
        </SheetContent>
      </Sheet>
      <Sheet open={!!detalhes} onOpenChange={open => { if (!open) setDetalhes(null); }}>
        <SheetContent className="geo-detail-sheet" onCloseAutoFocus={event => {
          event.preventDefault();
          const alvo = retornoFoco.current;
          (alvo?.isConnected ? alvo : primeiroNivel.current)?.focus();
        }}>
          {detalhes && (
            <>
              <SheetHeader className="geo-detail-heading">
                <SheetTitle>{detalhes.label}</SheetTitle>
                <SheetDescription>{periodoTexto}</SheetDescription>
              </SheetHeader>
              <div className="geo-commercial-recap">
                <span>Faturamento líquido <strong>{geoValue(clientesDetalhe.length ? totaisDetalhe.venda : null, true)}</strong></span>
                <span>Compradores <strong>{geoValue(clientesDetalhe.length ? totaisDetalhe.compradores : null)}</strong></span>
                {ibgeDetalhe && <span>Código IBGE <strong>{ibgeDetalhe}</strong></span>}
              </div>
              <ClientesDaLocalidade key={detalhes.key} rows={clientesDetalhe} />
            </>
          )}
        </SheetContent>
      </Sheet>
    </section>
  );
}
