import { useEffect, useRef, useState } from 'react';
import { Barcode, ChartLine, Boxes, CheckCheck, CircleUserRound, ClipboardCheck, Clock3, Filter, Medal, ChartPie, PackageCheck, PackageOpen, ScanBarcode, Store, Truck } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Navigate } from 'react-router-dom';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { consultar, dataLocal, numero, zero, type Painel, type Periodo } from './expedicaoDados';
import { empresaExpedicao } from '@/lib/empresaExpedicao';
import './expedicao.css';

const etapas = {
  a_separar: 'A separar',
  separando: 'Em separação',
  separado: 'Separado',
  conferido: 'Conferido',
  faturado: 'Faturado',
  ocorrencias: 'Ocorrências',
} as const;
type Etapa = keyof typeof etapas;
type Pedido = {
  codigo: number;
  cliente: string;
  vendedor: string;
  etapa: Etapa;
  ocorrencia: string | null;
  urgente: boolean;
  entrega: string | null;
  inclusao: string | null;
  faturamento: string | null;
  nota: string | null;
  movimento: string | null;
  transportadora: boolean;
  responsavel: string | null;
  itens: [number, number][];
};
type Detalhe = { total: number; pedidos: Pedido[] };
const porPagina = 25;

function data(valor: string | null, hora = false) {
  if (!valor) return '—';
  const [ano, mes, dia] = valor.slice(0, 10).split('-');
  const horario = valor.slice(11, 16);
  return `${dia}/${mes}/${ano}${hora && horario && horario !== '00:00' ? ` ${horario}` : ''}`;
}

function Barra({ valor, maximo }: { valor: number; maximo: number }) {
  return <span className="expedicao__bar" aria-hidden="true"><i style={{ width: `${maximo ? 100 * valor / maximo : 0}%` }} /></span>;
}

const medalhas = ['Ouro', 'Prata', 'Bronze'] as const;

const fluxo = [
  { etapa: 'a_separar', Icone: Clock3, descricao: 'Na fila de separação' },
  { etapa: 'separando', Icone: ScanBarcode, descricao: 'Coleta em andamento' },
  { etapa: 'separado', Icone: PackageCheck, descricao: 'Prontos para conferência' },
  { etapa: 'conferido', Icone: ClipboardCheck, descricao: 'Conferência concluída' },
] as const;
const percentagem = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 });
function faturamentosPorPeriodo(painel: Painel, fim: string) {
  const { granularidade, serieInicio, movimentos } = painel;
  const prefixo = granularidade === 'ano' ? 4 : granularidade === 'mes' ? 7 : 10;
  const dia = new Date(serieInicio.slice(0, prefixo) + (prefixo === 4 ? '-01-01' : prefixo === 7 ? '-01' : '') + 'T00:00:00Z');
  const pontos: { dia: string; quantidade: number; etiqueta: string; eixo: string }[] = [];
  const limite = new Date(fim + 'T00:00:00Z');
  while (dia <= limite) {
    const chave = dia.toISOString().slice(0, prefixo);
    const mes = chave.slice(5, 7);
    const etiqueta = granularidade === 'dia' ? data(chave) : granularidade === 'mes' ? `${mes}/${chave.slice(0, 4)}` : chave;
    pontos.push({ dia: chave, quantidade: movimentos[chave] ?? 0, etiqueta, eixo: granularidade === 'dia' ? chave.slice(-2) : granularidade === 'mes' ? etiqueta : chave });
    if (granularidade === 'dia') dia.setUTCDate(dia.getUTCDate() + 1);
    else if (granularidade === 'mes') dia.setUTCMonth(dia.getUTCMonth() + 1);
    else dia.setUTCFullYear(dia.getUTCFullYear() + 1);
  }
  return pontos;
}

export default function ExpedicaoPage() {
  const { filialAtiva } = useFilialSelecionada();
  const { codEmpresaAtiva, isLoading, usuarioId } = useEmpresaAtiva();
  const empresa = empresaExpedicao(codEmpresaAtiva, filialAtiva);
  const hoje = dataLocal.format(new Date());
  const [periodo, setPeriodo] = useState<Periodo | null>(null);
  const aplicado = periodo ?? { inicio: hoje, fim: hoje };
  const [rascunho, setRascunho] = useState<Periodo>(aplicado);
  const [erroPeriodo, setErroPeriodo] = useState(false);
  const [detalhe, setDetalhe] = useState<{ titulo: string; id: string; periodo: Periodo } | null>(null);
  const [busca, setBusca] = useState('');
  const [buscaAplicada, setBuscaAplicada] = useState('');
  const [pagina, setPagina] = useState(1);
  const [etapaEmFoco, setEtapaEmFoco] = useState<Etapa | null>(null);
  const grafico = useRef<HTMLDivElement>(null);
  const [larguraGrafico, setLarguraGrafico] = useState(0);
  const filtros = useRef<HTMLDialogElement>(null);
  const lista = useRef<HTMLDialogElement>(null);
  const fila = useQuery({
    queryKey: ['expedicao-periodo', usuarioId, empresa, aplicado.inicio, aplicado.fim],
    enabled: !!empresa && !!usuarioId,
    queryFn: ({ signal }) => consultar<Painel>(empresa!, usuarioId!, signal, aplicado),
    staleTime: 90_000, refetchInterval: aplicado.fim === hoje ? 120_000 : false, retry: false,
  });
  const listaConsulta = useQuery({
    queryKey: ['expedicao-detalhe', usuarioId, empresa, detalhe, buscaAplicada, pagina],
    enabled: !!empresa && !!usuarioId && !!detalhe,
    queryFn: ({ signal }) => consultar<Detalhe>(empresa!, usuarioId!, signal, detalhe!.periodo, detalhe!.id, buscaAplicada, pagina),
    staleTime: 30_000, retry: false,
  });
  const temGrafico = Boolean(fila.data);
  useEffect(() => {
    const area = grafico.current;
    if (!temGrafico || !area) return;
    const observer = new ResizeObserver(([entry]) => setLarguraGrafico(entry.contentRect.width));
    observer.observe(area);
    return () => observer.disconnect();
  }, [temGrafico]);
  if (!isLoading && !empresa) return <Navigate to="/operacional/estoque" replace />;
  const metricas = fila.data?.metricas ?? {};
  const totais = metricas.pedidos ?? zero;
  const operacao = fluxo.map(config => ({ ...config, ...(metricas[config.etapa] ?? zero) }));
  const ocorrencias = metricas.ocorrencias?.pedidos ?? 0;
  const faturados = metricas.faturado?.pedidos ?? 0;
  const saidas = [
    { id: 'com_transportadora', titulo: 'Com transportadora', Icone: Truck },
    { id: 'sem_transportadora', titulo: 'Sem transportadora', Icone: Store },
  ];
  const equipe = Object.entries(metricas).filter(([id]) => id.startsWith('equipe:'))
    .map(([id, valores]) => ({ id, nome: id.slice(7), ...valores }))
    .sort((a, b) => b.pedidos - a.pedidos || a.nome.localeCompare(b.nome));
  const kpis = [
    { id: 'pedidos', titulo: 'Pedidos', valor: totais.pedidos, Icone: Boxes, explicacao: 'Pedidos do período. Os faturados entram pela data de faturamento.' },
    { id: 'sku', titulo: 'SKU', valor: totais.sku, Icone: Barcode, explicacao: 'Produtos distintos nos pedidos do período.' },
    { id: 'unidades', titulo: 'Unidades', valor: totais.unidades, Icone: PackageOpen, explicacao: 'Quantidade pedida nos abertos e atendida nos faturados.' },
    { id: 'separados', titulo: 'Separados', valor: metricas.separados?.pedidos ?? 0, Icone: CheckCheck, explicacao: 'Pedidos separados, conferidos ou faturados.' },
  ];
  const pedidosPorEtapa = [
    ...fluxo.map(({ etapa }) => etapa),
    'faturado' as const,
    ...(ocorrencias ? ['ocorrencias' as const] : []),
  ].map(etapa => ({ etapa, titulo: etapas[etapa], quantidade: metricas[etapa]?.pedidos ?? 0 }));
  const etapaDestacada = pedidosPorEtapa.find(item => item.etapa === etapaEmFoco);
  let acumulado = 0;
  const segmentos = pedidosPorEtapa.filter(item => item.quantidade > 0).map(item => {
    const inicio = acumulado;
    const tamanho = item.quantidade / totais.pedidos * 100;
    acumulado += tamanho;
    return { ...item, inicio, tamanho };
  });
  const faturamento = fila.data ? faturamentosPorPeriodo(fila.data, aplicado.fim) : [];
  const maior = Math.max(1, ...faturamento.map(item => item.quantidade));
  const pontos = faturamento.map((item, indice) => ({
    ...item,
    x: (indice + .5) / faturamento.length * 1000,
    y: 184 - 152 * item.quantidade / maior,
  }));
  const larguraRotulo = fila.data?.granularidade === 'dia' ? 28 : 64;
  const intervalosEixo = Math.min(pontos.length - 1, Math.max(1, Math.floor(larguraGrafico / larguraRotulo) - 1));
  const rotulosEixo = new Set(Array.from({ length: intervalosEixo + 1 }, (_, i) =>
    intervalosEixo > 0 ? Math.round(i * (pontos.length - 1) / intervalosEixo) : 0));
  const linha = pontos.map(({ x, y }) => `${x},${y}`).join(' ');
  const ultimaPagina = Math.max(1, Math.ceil((listaConsulta.data?.total ?? 0) / porPagina));
  const tituloSerie = fila.data?.granularidade === 'ano' ? 'Faturamentos por ano'
    : fila.data?.granularidade === 'mes' ? 'Faturamentos por mês' : 'Faturamentos por dia';

  function abrir(titulo: string, id: string, periodoDetalhe = aplicado) {
    setDetalhe({ titulo, id, periodo: periodoDetalhe });
    setBusca('');
    setBuscaAplicada('');
    setPagina(1);
    lista.current?.showModal();
  }

  return (
    <section className="expedicao" aria-label="Expedição">
      <div className="expedicao__filtro">
        <button type="button" aria-label="Filtros" title="Filtros" data-ativo={!!periodo}
          onClick={() => { setErroPeriodo(false); setRascunho(aplicado); filtros.current?.querySelector('form')?.reset(); filtros.current?.showModal(); }}><Filter size={14} aria-hidden="true" /></button>
      </div>
      {(isLoading || fila.isLoading) && <p role="status">Carregando dados da expedição…</p>}
      {fila.isError && !fila.data && <p className="expedicao__alert" role="alert">Expedição indisponível para este período. <button type="button" onClick={() => void fila.refetch()}>Tentar novamente</button></p>}
      {fila.data && <>
        {(fila.data.desatualizado || fila.isError) && <p className="expedicao__alert" role="status">Exibindo a última leitura disponível do RSYS.</p>}
        <section className="expedicao__kpis" aria-label="Resumo da expedição">
          {kpis.map(({ id, titulo, valor, Icone, explicacao }) => <button type="button" key={titulo} className="expedicao__kpi"
            title={explicacao} onClick={() => abrir(titulo, id)}>
            <span>{titulo} <small aria-hidden="true">ⓘ</small></span><strong>{numero.format(valor)}</strong><Icone size={17} />
          </button>)}
        </section>
        <div className="expedicao__middle">
          <section className="expedicao__panel" aria-label="Fluxo operacional">
            <header><h2>Operação</h2><div className="expedicao__acoes">
              {ocorrencias > 0 && <button type="button" onClick={() => abrir('Ocorrências', 'ocorrencias')}>Ocorrências ({ocorrencias})</button>}
            </div></header>
            <div className="expedicao__fluxo">
              {operacao.map(({ etapa, Icone, descricao, pedidos: quantidade, sku, unidades }) => (
                <button key={etapa} type="button" className="expedicao__stage" data-etapa={etapa} onClick={() => abrir(etapas[etapa], etapa)}>
                  <span className="expedicao__stage-heading">
                    <span className="expedicao__stage-icon"><Icone size={17} aria-hidden="true" /></span>
                    <span><strong>{etapas[etapa]}</strong><small>{descricao}</small></span>
                  </span>
                  <Icone className="expedicao__stage-mark" aria-hidden="true" />
                  <span className="expedicao__stage-count"><strong>{numero.format(quantidade)}</strong><small>{quantidade === 1 ? 'pedido' : 'pedidos'}</small></span>
                  <span className="expedicao__stage-detail">
                    <span><b>{numero.format(sku)}</b> SKU</span><span><b>{numero.format(unidades)}</b> un.</span>
                  </span>
                  <Barra valor={quantidade} maximo={totais.pedidos} />
                </button>
              ))}
            </div>
          </section>
          <section className="expedicao__panel" aria-label="Saídas">
            <header><h2>Saídas</h2></header>
            <button className="expedicao__saida-title" type="button" onClick={() => abrir('Faturados', 'faturado')}>Faturados <strong>{numero.format(faturados)}</strong></button>
            <div className="expedicao__saidas">
              {saidas.map(({ id, titulo, Icone }) => {
                const contagem = metricas[id] ?? zero;
                return <button className="expedicao__saida" key={titulo} type="button" onClick={() => abrir(titulo, id)}>
                  <span><Icone size={16} /> {titulo}</span><strong>{numero.format(contagem.pedidos)}</strong>
                  <small>{numero.format(contagem.sku)} SKU · {numero.format(contagem.unidades)} unidades</small>
                </button>;
              })}
            </div>
          </section>
        </div>
        <div className="expedicao__bottom">
          <section className="expedicao__panel" aria-label="Responsáveis">
            <header><h2>Equipe</h2><CircleUserRound size={16} /></header>
            {equipe.length ? <ol className="expedicao__equipe">
              {equipe.map((item, indice) => <li key={item.nome} data-medalha={medalhas[indice]}>
                <span className="expedicao__rank" title={medalhas[indice]}>
                  {medalhas[indice] && <Medal size={14} aria-hidden="true" />}
                  <span>{indice + 1}<span className="sr-only">{medalhas[indice] ? `º lugar · ${medalhas[indice]}` : 'º lugar'}</span></span>
                </span>
                <button type="button" onClick={() => abrir(item.nome, item.id)}>{item.nome}<Barra valor={item.pedidos} maximo={equipe[0].pedidos} /></button>
                <div>{([[item.pedidos, 'pedidos'], [item.sku, 'SKU'], [item.unidades, 'un.']] as const).map(([valor, label]) => <span key={label}><b>{numero.format(valor)}</b>{label}</span>)}</div>
              </li>)}
            </ol> : <p className="expedicao__empty">Nenhum responsável pela separação registrado no período.</p>}
          </section>
          <section className="expedicao__panel" aria-labelledby="exp-etapas">
            <header><h2 id="exp-etapas">Pedidos por etapa</h2><ChartPie size={16} /></header>
            <div className="expedicao__donut-wrap">
              <div className="expedicao__donut" data-destaque={!!etapaDestacada}>
                <svg viewBox="0 0 120 120" aria-hidden="true" onPointerLeave={() => setEtapaEmFoco(null)}>
                  <circle className="expedicao__donut-track" cx="60" cy="60" r="47" />
                  <g transform="rotate(-90 60 60)">
                    {segmentos.map(({ etapa, titulo, inicio, tamanho }) => (
                      <circle key={etapa} className="expedicao__donut-segmento" data-ativo={etapaEmFoco === etapa}
                        cx="60" cy="60" r="47" pathLength="100" stroke={`var(--exp-etapa-${etapa})`}
                        strokeDasharray={`${tamanho} 100`} strokeDashoffset={-inicio}
                        onPointerEnter={() => setEtapaEmFoco(etapa)} onClick={() => abrir(titulo, etapa)} />
                    ))}
                  </g>
                </svg>
                <div className="expedicao__donut-centro" aria-hidden="true">
                  <strong>{numero.format(etapaDestacada?.quantidade ?? totais.pedidos)}</strong>
                  <span>{etapaDestacada?.titulo ?? 'pedidos'}</span>
                  {etapaDestacada && <small>{percentagem.format(totais.pedidos ? etapaDestacada.quantidade / totais.pedidos : 0)}</small>}
                </div>
              </div>
            </div>
            <ol className="expedicao__etapa-chart">
              {pedidosPorEtapa.map(({ etapa, titulo, quantidade }) => {
                const proporcao = percentagem.format(totais.pedidos ? quantidade / totais.pedidos : 0);
                return <li key={etapa}>
                  <button type="button" data-ativo={etapaEmFoco === etapa} aria-label={`${titulo}, ${quantidade} pedidos, ${proporcao} do total`}
                    onPointerEnter={() => setEtapaEmFoco(etapa)} onPointerLeave={() => setEtapaEmFoco(null)}
                    onFocus={() => setEtapaEmFoco(etapa)} onBlur={() => setEtapaEmFoco(null)} onClick={() => abrir(titulo, etapa)}>
                    <i aria-hidden="true" style={{ backgroundColor: `var(--exp-etapa-${etapa})` }} />
                    <span>{titulo}</span><strong>{numero.format(quantidade)}</strong>
                  </button>
                </li>;
              })}
            </ol>
          </section>
          <section className="expedicao__panel expedicao__faturamento" aria-labelledby="exp-dia">
            <header><h2 id="exp-dia">{tituloSerie}</h2><ChartLine size={16} /></header>
            {pontos.length > 0 && <>
              <div className="expedicao__day-chart">
                <div ref={grafico} className="expedicao__timeline" data-denso={pontos.length * 9 > larguraGrafico}>
                  <svg className="expedicao__plot" viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
                    <defs><linearGradient id="exp-faturamento-preenchimento" x2="0%" y2="100%">
                      <stop offset="0%" stopColor="currentColor" stopOpacity=".28" />
                      <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
                    </linearGradient></defs>
                    {[32, 70, 108, 146, 184].map(y => <line key={y} x1="0" x2="1000" y1={y} y2={y} />)}
                    <polygon points={`${pontos[0].x},184 ${linha} ${pontos[pontos.length - 1].x},184`} fill="url(#exp-faturamento-preenchimento)" />
                    <polyline points={linha} fill="none" vectorEffect="non-scaling-stroke" />
                  </svg>
                  <ol aria-label="Períodos de faturamento">
                    {pontos.map(({ dia, quantidade, etiqueta: rotulo, eixo, x, y }, indice) => {
                      const etiqueta = `${rotulo} · ${numero.format(quantidade)} pedidos faturados`;
                      const centro = x * larguraGrafico / 1000;
                      const margem = Math.min(80, larguraGrafico / 3);
                      const borda = centro < margem ? 'inicio' : larguraGrafico - centro < margem ? 'fim' : undefined;
                      return <li key={dia}><button type="button" aria-label={etiqueta} aria-current={hoje.startsWith(dia) ? 'date' : undefined}
                        onClick={() => abrir(`Faturados em ${rotulo}`, `serie:${dia}`, { inicio: fila.data.serieInicio, fim: aplicado.fim })}>
                        <span className="expedicao__day-track" aria-hidden="true">
                          <i style={{ top: `${y / 2}%` }}>
                            <span className="expedicao__point-value">{numero.format(quantidade)}</span>
                            <span className="expedicao__day-tip" data-abaixo={y < 65}
                              data-borda={borda}>
                              <span>{rotulo}</span>
                              <strong>{numero.format(quantidade)} {quantidade === 1 ? 'pedido faturado' : 'pedidos faturados'}</strong>
                            </span>
                          </i>
                        </span>
                        <span className="expedicao__day-label" aria-hidden="true"
                          data-extremo={pontos.length > 1 && (indice === 0 ? 'inicio' : indice === pontos.length - 1 ? 'fim' : undefined)}>
                          {rotulosEixo.has(indice) ? eixo : ''}
                        </span>
                      </button></li>;
                    })}
                  </ol>
                </div>
              </div>
            </>}
          </section>
        </div>
      </>}
      <dialog className="expedicao__dialog" ref={filtros} aria-labelledby="exp-filtros">
        <form method="dialog" onSubmit={event => {
          if ((event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') !== 'aplicar') return;
          event.preventDefault();
          const campos = new FormData(event.currentTarget);
          const inicio = String(campos.get('inicio') ?? '');
          const fim = String(campos.get('fim') ?? '');
          if (!inicio || !fim || inicio > fim) { setErroPeriodo(true); return; }
          setPeriodo(inicio === hoje && fim === hoje ? null : { inicio, fim });
          filtros.current?.close();
        }}>
          <h2 id="exp-filtros">Filtros do relatório</h2>
          <div className="expedicao__datas">
            <label>Data inicial<input required type="date" name="inicio" min="1753-01-01" max={hoje} value={rascunho.inicio}
              onChange={event => { setErroPeriodo(false); setRascunho({ ...rascunho, inicio: event.target.value }); }} /></label>
            <label>Data final<input required type="date" name="fim" min="1753-01-01" max={hoje} value={rascunho.fim}
              onChange={event => { setErroPeriodo(false); setRascunho({ ...rascunho, fim: event.target.value }); }} /></label>
          </div>
          {erroPeriodo && <p role="alert">A data inicial deve ser anterior ou igual à data final.</p>}
          <footer><button type="button" onClick={() => {
            setErroPeriodo(false);
            setPeriodo(null);
            filtros.current?.close();
          }}>Limpar filtros</button>
            <button value="cancelar" formNoValidate>Cancelar</button>
            <button value="aplicar">Aplicar</button></footer>
        </form>
      </dialog>
      <dialog className="expedicao__dialog expedicao__dialog--lista" ref={lista} aria-labelledby="exp-detalhe" onClose={() => setDetalhe(null)}>
        <header><h2 id="exp-detalhe">{detalhe?.titulo}</h2><form method="dialog"><button>Fechar</button></form></header>
        <form className="expedicao__busca" onSubmit={event => { event.preventDefault(); setBuscaAplicada(busca); setPagina(1); }}>
          <label>Buscar pedido, cliente, vendedor ou NF<input type="search" value={busca} maxLength={120} onChange={e => setBusca(e.target.value)} /></label>
          <button>Buscar</button>
        </form>
        <div className="expedicao__table" role="region" aria-label="Tabela de pedidos" tabIndex={0}>
          <table><thead><tr><th>Pedido</th><th>Cliente</th><th>Vendedor</th><th>Etapa</th><th>Prazo</th><th>Faturamento / NF</th></tr></thead>
            <tbody>{(listaConsulta.data?.pedidos ?? []).map(p => <tr key={p.codigo}>
              <th scope="row">{p.codigo}{p.urgente && !p.faturamento && <small>Urgente</small>}</th><td>{p.cliente}</td><td>{p.vendedor}</td>
              <td>{p.ocorrencia ?? etapas[p.etapa]}</td><td>{data(p.entrega)}</td><td>{data(p.faturamento, true)}{p.nota && <small>NF {p.nota}</small>}</td>
            </tr>)}</tbody></table>
          {listaConsulta.isLoading && <p role="status">Carregando pedidos…</p>}
          {listaConsulta.isError && <p role="alert">Não foi possível carregar os pedidos.</p>}
          {listaConsulta.data?.total === 0 && <p>Nenhum pedido encontrado.</p>}
        </div>
        <footer><span>{listaConsulta.data ? `${listaConsulta.data.total} pedido(s) · ${pagina} / ${ultimaPagina}` : `Página ${pagina}`}</span>
          <button type="button" disabled={pagina === 1} onClick={() => setPagina(pagina - 1)}>Anterior</button>
          <button type="button" disabled={!listaConsulta.data || pagina >= ultimaPagina} onClick={() => setPagina(pagina + 1)}>Próxima</button></footer>
      </dialog>
    </section>
  );
}
