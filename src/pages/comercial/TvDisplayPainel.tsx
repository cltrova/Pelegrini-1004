import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, Check, ChevronRight, Medal } from 'lucide-react';
import type { useTvDisplayDados } from './tvDisplayDados';
import { TvDisplayGeografia } from './TvDisplayGeografia';

type Dados = ReturnType<typeof useTvDisplayDados>;
type Slide = keyof Dados | 'metas' | 'podio' | 'ranking';
type Estilo = 'moeda' | 'inteiro' | 'percentual';
const formatos: Record<Estilo, Intl.NumberFormat> = {
  moeda: new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }),
  inteiro: new Intl.NumberFormat('pt-BR'),
  percentual: new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 }),
};
const dataLonga = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'long', timeZone: 'America/Sao_Paulo' });
const dataCurta = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' });
const lerDia = (dia: string) => new Date(dia + 'T12:00:00Z');
const dividir = (a: number | undefined, b: number | undefined) => a !== undefined && b && b > 0 ? a / b : undefined;
const proporcao = (valor: number) => Math.max(0, Math.min(1, valor));

function Numero({ valor, estilo = 'inteiro' }: { valor?: number | null; estilo?: Estilo }) {
  const el = useRef<HTMLSpanElement>(null);
  const anterior = useRef<number>();
  const formato = formatos[estilo];
  const valido = typeof valor === 'number' && Number.isFinite(valor);
  const destino = valido ? formato.format(valor) : '—';

  useEffect(() => {
    const alvo = el.current;
    if (!alvo || typeof valor !== 'number' || !Number.isFinite(valor)) {
      anterior.current = undefined;
      return;
    }
    const de = anterior.current ?? 0;
    if (de === valor || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      anterior.current = valor;
      return;
    }
    let id = 0;
    const inicio = performance.now();
    const desenhar = (agora: number) => {
      const progresso = Math.min((agora - inicio) / 650, 1);
      const atual = de + (valor - de) * (1 - (1 - progresso) ** 3);
      alvo.textContent = formato.format(atual);
      anterior.current = atual;
      if (progresso < 1) id = requestAnimationFrame(desenhar);
    };
    id = requestAnimationFrame(desenhar);
    return () => cancelAnimationFrame(id);
  }, [valor, formato]);

  return <span className="tv-num" style={{ '--chars': Math.max(4, destino.length) } as CSSProperties}>
    <span className="sr-only">{destino}</span>
    <span ref={el} aria-hidden="true">{destino}</span>
  </span>;
}

function Dado({ rotulo, valor, estilo, hero = false }: {
  rotulo: string; valor?: number | null; estilo?: Estilo; hero?: boolean;
}) {
  return <div className={'tv-dado' + (hero ? ' tv-dado--hero' : '')}>
    <dt>{rotulo}</dt><dd><Numero valor={valor} estilo={estilo} /></dd>
  </div>;
}

function Cartao({ titulo, detalhe, classes = '', children }: {
  titulo: string; detalhe?: string; classes?: string; children: ReactNode;
}) {
  return <section className={'tv-card ' + classes}>
    <header className="tv-card__head"><h2>{titulo}</h2>{detalhe && <span>{detalhe}</span>}</header>
    {children}
  </section>;
}

function Medidor({ valor, rotulo }: { valor: number; rotulo: string }) {
  return <div className="tv-meter">
    <div><span>{rotulo}</span><strong><Numero valor={valor} estilo="percentual" /></strong></div>
    <span className="tv-track" aria-hidden="true"><i style={{ '--fill': proporcao(valor) } as CSSProperties} /></span>
  </div>;
}

type Linha = { nome: string; valor: number; cor?: string };
function Barras({ linhas, estilo = 'inteiro' }: { linhas: Linha[]; estilo?: Estilo }) {
  const teto = Math.max(1, ...linhas.map(linha => Math.abs(linha.valor)));
  return linhas.length ? <ul className="tv-bars">
    {linhas.map(({ nome, valor, cor }, indice) => <li key={nome} style={{ '--ordem': indice, '--series': cor } as CSSProperties}>
      <div><span>{nome}</span><strong><Numero valor={valor} estilo={estilo} /></strong></div>
      <span className="tv-track" aria-hidden="true"><i style={{ '--fill': Math.abs(valor) / teto } as CSSProperties} /></span>
    </li>)}
  </ul> : <p className="tv-empty">Sem registros no período.</p>;
}

function ReceitaDiaria({ serie, hoje }: { serie: [string, number][]; hoje: string }) {
  const [selecionado, selecionar] = useState<string>();
  const pontos = serie.slice(-8);
  const ponto = pontos.find(([dia]) => dia === selecionado) ?? pontos.at(-1);
  const max = Math.max(1, ...pontos.map(([, n]) => n));
  const min = Math.min(0, ...pontos.map(([, n]) => n));
  const escala = max - min;

  return <Cartao titulo="Receita dos últimos dias" classes="tv-receita">
    {ponto ? <>
      <div className="tv-receita__leitura">
        <span>{ponto[0] === hoje ? 'Hoje · parcial' : dataLonga.format(lerDia(ponto[0]))}</span>
        <strong><Numero valor={ponto[1]} estilo="moeda" /></strong>
      </div>
      <div className="tv-receita__barras" style={{ '--nivel-zero': -min / escala } as CSSProperties} aria-label="Selecione um dia para ver o valor">
        {pontos.map(([dia, n], indice) => <button key={dia} type="button"
          aria-label={dataLonga.format(lerDia(dia)) + ', ' + formatos.moeda.format(n)}
          aria-pressed={ponto[0] === dia}
          onPointerEnter={() => selecionar(dia)} onFocus={() => selecionar(dia)} onClick={() => selecionar(dia)}
          style={{ '--ordem': indice, '--altura': Math.abs(n) / escala, '--base': (Math.min(0, n) - min) / escala } as CSSProperties}>
          <span><i data-negativo={n < 0} /></span>
          <small>{dia === hoje ? 'Hoje' : dataCurta.format(lerDia(dia))}</small>
        </button>)}
      </div>
    </> : <p className="tv-empty">Sem faturamento no período.</p>}
  </Cartao>;
}

type Vendedores = NonNullable<Dados['comercial']['data']>['ranking'];
function PodioVendedores({ vendedores }: { vendedores: Vendedores }) {
  const [escolhido, escolher] = useState<string>();
  const ativo = vendedores.find(v => v.codigo === escolhido) ?? vendedores[0];
  if (!ativo) return <Cartao titulo="Pódio de faturamento"><p className="tv-empty">Sem metas de vendedores neste mês.</p></Cartao>;
  const atingiu = ativo.meta > 0 && ativo.valor >= ativo.meta;
  return <Cartao titulo="Líderes em faturamento líquido" classes="tv-podio tv-podio--tela">
    <div className="tv-podio__posicoes" aria-label="Selecione um vendedor">
      {vendedores.map((vendedor, indice) => <button className="tv-podio__vendedor" data-lugar={indice + 1}
        key={vendedor.codigo} type="button" aria-pressed={ativo.codigo === vendedor.codigo}
        onClick={() => escolher(vendedor.codigo)} onFocus={() => escolher(vendedor.codigo)}>
        <span className="tv-podio__medalha" aria-label={(indice + 1) + 'º lugar'}><Medal aria-hidden="true" /> {indice + 1}º</span>
        <span className="tv-podio__nome">{vendedor.nome}</span>
        <strong><Numero valor={vendedor.valor} estilo="moeda" /></strong>
        <span className="tv-podio__pct">{vendedor.meta > 0
          ? <><Numero valor={dividir(vendedor.valor, vendedor.meta)} estilo="percentual" /> da meta</>
          : 'Sem meta cadastrada'}</span>
      </button>)}
    </div>
    <div className="tv-podio__detalhe" key={ativo.codigo}>
      <div><strong>{ativo.nome}</strong>{ativo.meta > 0
        ? <Medidor valor={ativo.valor / ativo.meta} rotulo="Percentual da meta" />
        : <span className="tv-empty">Sem meta cadastrada</span>}</div>
      <dl className="tv-grid-dados">
        <Dado rotulo="Meta mensal" valor={ativo.meta || undefined} estilo="moeda" />
        <Dado rotulo={atingiu ? 'Acima da meta' : 'Falta para a meta'} valor={ativo.meta > 0 ? Math.abs(ativo.meta - ativo.valor) : undefined} estilo="moeda" />
      </dl>
    </div>
  </Cartao>;
}

function RankingVendedores({ vendedores }: { vendedores: Vendedores }) {
  const maior = Math.max(1, vendedores[0]?.valor ?? 0);
  const meio = Math.ceil(vendedores.length / 2);
  const blocos = vendedores.length > 8 ? [vendedores.slice(0, meio), vendedores.slice(meio)] : [vendedores];
  return <Cartao titulo="Faturamento líquido por vendedor" classes="tv-ranking">
    {vendedores.length ? <div className="tv-ranking__quadros" data-duplo={blocos.length > 1}>
      {blocos.map((linhas, bloco) => <table key={bloco} aria-label={blocos.length === 1 ? 'Ranking do mês' : `Ranking a partir do ${bloco * meio + 1}º lugar`}>
        <thead><tr><th scope="col">Vendedor</th><th scope="col">Faturamento</th><th scope="col">% da meta</th></tr></thead>
        <tbody>{linhas.map((vendedor, posicao) => {
          const lugar = bloco * meio + posicao + 1;
          const percentual = dividir(vendedor.valor, vendedor.meta);
          return <tr key={vendedor.codigo} data-lugar={lugar} style={{ '--ordem': Math.min(8, posicao) } as CSSProperties}>
            <th scope="row"><span className="tv-ranking__identidade">
              <span className="tv-ranking__posicao">{lugar}º</span>
              <span className="tv-ranking__vendedor">
                <span>{vendedor.nome}</span>
                <span className="tv-track" aria-hidden="true"><i style={{ '--fill': proporcao(vendedor.valor / maior) } as CSSProperties} /></span>
              </span>
            </span></th>
            <td><Numero valor={vendedor.valor} estilo="moeda" /></td>
            <td data-meta-atingida={percentual !== undefined && percentual >= 1}>{percentual === undefined
              ? <small>Sem meta</small> : <Numero valor={percentual} estilo="percentual" />}</td>
          </tr>;
        })}</tbody>
      </table>)}
    </div> : <p className="tv-empty">Sem vendedores no período.</p>}
  </Cartao>;
}

const etapas = [
  ['a_separar', 'A separar'], ['separando', 'Em separação'],
  ['separado', 'Separados'], ['conferido', 'Conferidos'],
] as const;

export function TvDisplayPainel({ slide, dados, hoje, tocando }: { slide: Slide; dados: Dados; hoje: string; tocando: boolean }): ReactNode {
  const consulta = slide === 'metas' || slide === 'podio' || slide === 'ranking' ? dados.comercial : dados[slide];
  if (!consulta.data) {
    return consulta.isError
      ? <div role="status" className="tv-status">Dados temporariamente indisponíveis.</div>
      : <div className="tv-loading" role="status" aria-label="Carregando indicadores">
          <span /><span /><span />
        </div>;
  }

  if (slide === 'comercial' && dados.comercial.data) {
    const d = dados.comercial.data;
    const hojeValor = d.serie.find(([dia]) => dia === hoje)?.[1] ?? 0;
    const metaAtingida = dividir(d.realizado, d.meta);
    return <div className="tv-composicao tv-composicao--comercial">
      <Cartao titulo="Mês atual" classes="tv-card--destaque">
        <dl className="tv-grid-dados">
          <Dado rotulo="Faturamento líquido" valor={d.realizado} estilo="moeda" hero />
          <Dado rotulo="Pedidos faturados" valor={d.pedidos} />
          <Dado rotulo="Clientes compradores" valor={d.clientes} />
          <Dado rotulo="Ticket por pedido" valor={dividir(d.realizado, d.pedidos)} estilo="moeda" />
        </dl>
        {metaAtingida !== undefined && <Medidor valor={metaAtingida} rotulo="Da meta mensal" />}
      </Cartao>
      <Cartao titulo="Hoje" detalhe={dataCurta.format(lerDia(hoje)) + ' · parcial'} classes="tv-card--hoje">
        <dl className="tv-grid-dados">
          <Dado rotulo="Receita líquida do dia" valor={hojeValor} estilo="moeda" hero />
          <Dado rotulo="Devoluções no mês" valor={d.devolucoes} estilo="moeda" />
          <Dado rotulo="Dias úteis restantes" valor={d.diasRestantes} />
        </dl>
      </Cartao>
      <ReceitaDiaria serie={d.serie} hoje={hoje} />
    </div>;
  }

  if (slide === 'podio' && dados.comercial.data) {
    return <PodioVendedores vendedores={dados.comercial.data.ranking.slice(0, 3)} />;
  }

  if (slide === 'ranking' && dados.comercial.data) {
    return <RankingVendedores vendedores={dados.comercial.data.ranking} />;
  }

  if (slide === 'metas' && dados.comercial.data) {
    const d = dados.comercial.data;
    const falta = d.meta > 0 ? Math.max(0, d.meta - d.realizado) : undefined;
    return <div className="tv-composicao tv-composicao--par"><Cartao titulo="Ritmo do mês" classes="tv-card--destaque">
        <dl className="tv-grid-dados">
          <Dado rotulo="Projeção de fechamento" valor={d.projecao} estilo="moeda" hero />
          <Dado rotulo="Meta mensal" valor={d.meta > 0 ? d.meta : undefined} estilo="moeda" />
          <Dado rotulo="Falta para a meta" valor={falta} estilo="moeda" />
          <Dado rotulo="Necessário por dia útil" valor={dividir(falta, d.diasRestantes)} estilo="moeda" />
        </dl>
        {d.meta > 0 && <Medidor valor={d.realizado / d.meta} rotulo="Realizado da meta mensal" />}
      </Cartao>
      <Cartao titulo="Faturamento e meta" detalhe="No mês">
        <Barras estilo="moeda" linhas={[
          { nome: 'Faturamento líquido', valor: d.realizado, cor: '#83dfff' },
          { nome: 'Projeção de fechamento', valor: d.projecao, cor: '#79eccb' },
          ...(d.meta > 0 ? [{ nome: 'Meta mensal', valor: d.meta, cor: '#ffd393' }] : []),
        ]} />
      </Cartao>
    </div>;
  }

  if (slide === 'cotacoes' && dados.cotacoes.data) {
    const d = dados.cotacoes.data;
    return <div className="tv-composicao tv-composicao--par">
      <Cartao titulo="Em aberto" detalhe="No mês" classes="tv-card--destaque tv-card--comparacao">
        <ArrowUpRight className="tv-card__marca" aria-hidden="true" />
        <dl className="tv-grid-dados">
          <Dado rotulo="Valor em cotação" valor={d.valorAberto} estilo="moeda" hero />
          <Dado rotulo="Cotações abertas no mês" valor={d.abertas} />
          <Dado rotulo="Valor médio por cotação" valor={dividir(d.valorAberto, d.abertas)} estilo="moeda" />
        </dl>
      </Cartao>
      <Cartao titulo="Vendas perdidas" detalhe="No mês" classes="tv-card--comparacao tv-card--alerta">
        <ArrowDownRight className="tv-card__marca" aria-hidden="true" />
        <dl className="tv-grid-dados">
          <Dado rotulo="Valor das vendas perdidas" valor={d.valorPerdido} estilo="moeda" hero />
          <Dado rotulo="Registros de venda perdida" valor={d.perdidas} />
          <Dado rotulo="Valor médio por registro" valor={dividir(d.valorPerdido, d.perdidas)} estilo="moeda" />
        </dl>
      </Cartao>
      {d.valorAberto != null && d.valorPerdido != null && d.valorAberto + d.valorPerdido > 0 &&
        <Cartao titulo="Valores por situação" classes="tv-card--faixa">
          <Barras estilo="moeda" linhas={[
            { nome: 'Cotações em aberto', valor: d.valorAberto, cor: '#83dfff' },
            { nome: 'Vendas perdidas', valor: d.valorPerdido, cor: '#f3948d' },
          ]} />
        </Cartao>}
    </div>;
  }

  if (slide === 'carteira' && dados.carteira.data) {
    const d = dados.carteira.data;
    const grupos = [
      { nome: 'Neste mês', valor: d.compradores, cor: '#85dcff' },
      { nome: 'Nos dois meses anteriores', valor: d.trimestre - d.compradores, cor: '#6d96ff' },
      { nome: 'Há três meses ou mais', valor: d.semCompra, cor: '#e8af71' },
    ];
    return <div className="tv-composicao tv-composicao--par">
      <Cartao titulo="Compradores" classes="tv-card--destaque">
        <dl className="tv-grid-dados">
          <Dado rotulo="Compraram no mês" valor={d.compradores} hero />
          <Dado rotulo="Compraram em 3 meses" valor={d.trimestre} />
          <Dado rotulo="Compraram em 6 meses" valor={d.semestre} />
        </dl>
        {d.semestre > 0 && <Medidor rotulo="Compraram neste mês" valor={d.compradores / d.semestre} />}
      </Cartao>
      <Cartao titulo="Última compra" detalhe="Base de 6 meses">
        <div className="tv-segmentos" aria-hidden="true">
          {grupos.map(({ nome, valor, cor }, indice) => valor > 0 && <i key={nome}
            style={{ flexGrow: valor, '--series': cor, '--ordem': indice } as CSSProperties} />)}
        </div>
        <Barras linhas={grupos} />
      </Cartao>
    </div>;
  }

  if (slide === 'estoque' && dados.estoque.data) {
    const d = dados.estoque.data;
    return <div className="tv-composicao tv-composicao--par">
      <Cartao titulo="Valor e cobertura" classes="tv-card--destaque">
        <dl className="tv-grid-dados">
          <Dado rotulo="Valor em estoque" valor={d.totalValue} estilo="moeda" hero />
          <Dado rotulo="Capital parado" valor={d.idleCapital} estilo="moeda" />
          <Dado rotulo="Itens sem saldo" valor={d.out} />
        </dl>
        {d.totalValue > 0 && <Medidor rotulo="Capital parado em relação ao estoque" valor={d.idleCapital / d.totalValue} />}
      </Cartao>
      <Cartao titulo="Pontos de atenção" detalhe="Produtos">
        <Barras linhas={[
          { nome: 'Sem saldo', valor: d.out, cor: '#f3948d' },
          { nome: 'Nível crítico', valor: d.critical, cor: '#f6b878' },
          { nome: 'Estoque baixo', valor: d.low, cor: '#f1d282' },
          { nome: 'Em excesso', valor: d.excess, cor: '#82c5ff' },
        ]} />
      </Cartao>
    </div>;
  }

  if (slide === 'geografia' && dados.geografia.data) {
    return <TvDisplayGeografia estados={dados.geografia.data} tocando={tocando} />;
  }

  if (slide === 'expedicao' && dados.expedicao.data?.tv) {
    const d = dados.expedicao.data;
    const painel = d.tv!;
    const faturados = d.metricas.faturado?.pedidos ?? 0;
    return <div className="tv-composicao tv-composicao--expedicao">
      <Cartao titulo="Fila de operação" detalhe="Posição atual" classes="tv-card--destaque">
        <ol className="tv-etapas">
          {etapas.map(([chave, nome], indice) => <li key={chave} style={{ '--ordem': indice } as CSSProperties}>
            {indice > 0 && <ChevronRight aria-hidden="true" />}
            <dl><Dado rotulo={nome} valor={painel.fila[chave]} /></dl>
          </li>)}
        </ol>
      </Cartao>
      <Cartao titulo="Faturamento" classes="tv-card--destaque">
        <dl className="tv-grid-dados">
          <Dado rotulo="Pedidos faturados hoje" valor={faturados} hero />
          <Dado rotulo="Pedidos faturados no mês" valor={painel.faturadosMes} />
        </dl>
        <Barras linhas={[
          { nome: 'Com transportadora', valor: d.metricas.com_transportadora?.pedidos ?? 0, cor: '#83dfff' },
          { nome: 'Sem transportadora', valor: d.metricas.sem_transportadora?.pedidos ?? 0, cor: '#79eccb' },
        ]} />
      </Cartao>
      <Cartao titulo="Prioridades da fila">
        {painel.urgentes === 0 && painel.vencidos === 0 && <p className="tv-status-bom"><Check aria-hidden="true" /> Sem urgências ou atrasos</p>}
        <dl className="tv-grid-dados">
          <Dado rotulo="Urgentes" valor={painel.urgentes} />
          <Dado rotulo="Em atraso" valor={painel.vencidos} />
        </dl>
      </Cartao>
    </div>;
  }

  if (slide === 'financeiro' && dados.financeiro.data) {
    const d = dados.financeiro.data;
    return <div className="tv-composicao tv-composicao--par">
      <Cartao titulo="Contas a receber" classes="tv-card--destaque">
        <dl className="tv-grid-dados">
          <Dado rotulo="Total a receber" valor={d.totalAberto} estilo="moeda" hero />
          <Dado rotulo="Títulos em aberto" valor={d.qtdDuplicatasAbertas} />
          <Dado rotulo="Total vencido" valor={d.totalVencido} estilo="moeda" />
          <Dado rotulo="Vence hoje" valor={d.venceHoje} estilo="moeda" />
        </dl>
        {d.totalAberto > 0 && <Medidor rotulo="Percentual vencido" valor={d.totalVencido / d.totalAberto} />}
      </Cartao>
      <Cartao titulo="Faixas de vencimento">
        <Barras estilo="moeda" linhas={d.aging.map(faixa => ({ nome: faixa.label, valor: faixa.valor }))} />
      </Cartao>
    </div>;
  }
  return <div role="status" className="tv-status">Dados temporariamente indisponíveis.</div>;
}
