import { useEffect, useRef, useState, type CSSProperties } from 'react';
import mapas from '../../data/brazilStatePaths.json';
import type { EstadoVendasTv } from './tvDisplayDados';

const nomes: Record<string, string> = {
  AC: 'Acre', AL: 'Alagoas', AM: 'Amazonas', AP: 'Amapá', BA: 'Bahia', CE: 'Ceará',
  DF: 'Distrito Federal', ES: 'Espírito Santo', GO: 'Goiás', MA: 'Maranhão',
  MG: 'Minas Gerais', MS: 'Mato Grosso do Sul', MT: 'Mato Grosso', PA: 'Pará',
  PB: 'Paraíba', PE: 'Pernambuco', PI: 'Piauí', PR: 'Paraná', RJ: 'Rio de Janeiro',
  RN: 'Rio Grande do Norte', RO: 'Rondônia', RR: 'Roraima', RS: 'Rio Grande do Sul',
  SC: 'Santa Catarina', SE: 'Sergipe', SP: 'São Paulo', TO: 'Tocantins',
};
const contornos: Record<string, { d: string; cx: number; cy: number }> = mapas;
const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const numero = new Intl.NumberFormat('pt-BR');
const ESTADO_MS = 3000;
const CURSOR_MS = 520;

function MapaVendas({ estados, tocando }: { estados: EstadoVendasTv[]; tocando: boolean }) {
  const [etapa, setEtapa] = useState(0);
  const [escolha, setEscolha] = useState<number>();
  const [destaque, setDestaque] = useState(0);
  const [moveu, setMoveu] = useState(false);
  const relogio = useRef({ etapa: 0, restante: ESTADO_MS });
  const alvo = Math.min(escolha ?? etapa, estados.length - 1);
  const ponto = contornos[estados[alvo].uf];
  const ativo = estados[Math.min(destaque, estados.length - 1)];
  const resumo = escolha === undefined && etapa >= estados.length;
  const total = estados.reduce((valor, estado) => valor + estado.faturamento, 0);
  const maior = estados[0].faturamento;
  const indicePorUf = new Map(estados.map((estado, indice) => [estado.uf, indice]));

  useEffect(() => {
    const frame = requestAnimationFrame(() => setMoveu(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (relogio.current.etapa !== etapa) relogio.current = { etapa, restante: ESTADO_MS };
    if (!tocando || etapa >= Math.min(estados.length, 4)) return;
    const passo = relogio.current;
    const inicio = performance.now();
    const timer = window.setTimeout(() => {
      setEscolha(undefined);
      setEtapa(atual => atual + 1);
    }, passo.restante);
    return () => {
      window.clearTimeout(timer);
      passo.restante = Math.max(0, passo.restante - (performance.now() - inicio));
    };
  }, [etapa, estados.length, tocando]);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setDestaque(alvo);
      return;
    }
    const timer = window.setTimeout(() => setDestaque(alvo), CURSOR_MS);
    return () => window.clearTimeout(timer);
  }, [alvo]);

  function selecionar(indice: number) {
    setEscolha(indice);
  }

  return <div className="tv-composicao tv-composicao--geografia">
    <section className="tv-card tv-card--destaque tv-geo__quadro">
      <svg viewBox="0 30 600 580" className="tv-geo__mapa" role="img" aria-label="Mapa do Brasil com os estados do ranking de vendas">
        {Object.entries(contornos).map(([uf, estado]) => {
          const indice = indicePorUf.get(uf);
          return <path key={uf} d={estado.d} data-uf={uf}
            data-top={indice !== undefined} data-ativo={!resumo && uf === ativo.uf}
            onClick={indice === undefined ? undefined : () => selecionar(indice)} />;
        })}
        {estados.map(({ uf }, indice) => {
          const { cx, cy } = contornos[uf];
          return <g className="tv-geo__marcador" data-ativo={!resumo && uf === ativo.uf} key={uf}
            transform={`translate(${cx} ${cy})`} aria-hidden="true">
            {!resumo && uf === ativo.uf && <circle className="tv-geo__pulso" key={destaque} r="16" />}
            <circle r="11" /><text dy=".34em">{indice + 1}</text>
          </g>;
        })}
        <g className="tv-geo__cursor" aria-hidden="true" data-resumo={resumo}
          style={{ transform: moveu ? `translate(${ponto.cx}px, ${ponto.cy}px)` : 'translate(315px, 65px)', '--tv-cursor-ms': CURSOR_MS + 'ms' } as CSSProperties}>
          <g key={alvo} className="tv-geo__toque">
            <path d="M4 3 6 29 12.5 23.5 18 33 22.5 30.5 17 21.5 25.5 20Z" />
          </g>
        </g>
      </svg>
    </section>
    <section className="tv-card tv-geo__dados">
      <header className="tv-card__head"><h2>Top {estados.length} por faturamento líquido</h2></header>
      <div className="tv-geo__detalhe" key={resumo ? 'resumo' : ativo.uf} data-uf={resumo ? undefined : ativo.uf}>
        <div>
          <strong>{resumo ? 'Total dos estados exibidos' : nomes[ativo.uf]}</strong>
          <span>{resumo ? numero.format(estados.length) + (estados.length === 1 ? ' estado' : ' estados') :
            numero.format(ativo.pedidos) + (ativo.pedidos === 1 ? ' pedido' : ' pedidos')}</span>
        </div>
        <strong className="tv-geo__valor">{moeda.format(resumo ? total : ativo.faturamento)}</strong>
      </div>
      <ol className="tv-geo__ranking">
        {estados.map((estado, indice) => <li key={estado.uf} style={{ '--ordem': indice } as CSSProperties}>
          <button type="button" aria-pressed={!resumo && estado.uf === ativo.uf} onClick={() => selecionar(indice)}>
            <span className="tv-geo__posicao">{indice + 1}º</span>
            <span className="tv-geo__estado">{nomes[estado.uf]}
              <span className="tv-track" aria-hidden="true"><i style={{ '--fill': estado.faturamento / maior } as CSSProperties} /></span>
            </span>
            <strong>{moeda.format(estado.faturamento)}</strong>
          </button>
        </li>)}
      </ol>
    </section>
  </div>;
}

export function TvDisplayGeografia({ estados, tocando }: { estados: EstadoVendasTv[]; tocando: boolean }) {
  const mapeados = estados.filter(estado => Object.prototype.hasOwnProperty.call(contornos, estado.uf));
  return mapeados.length
    ? <MapaVendas estados={mapeados} tocando={tocando} />
    : <div role="status" className="tv-status">Sem faturamento por estado no período.</div>;
}
