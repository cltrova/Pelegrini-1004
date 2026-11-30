import { useEffect, useId, useRef, useState } from 'react';
import type { EtapaVisita } from './visitaFormulario';
import './visita-percurso.css';

const saida = { x: 163, y: 534 };
const garagem = { x: 1343, y: 518 };
const percursoPorTela = {
  amplo: { viewBox: '0 0 1600 795', deslocamento: 0, inicio: 355, fim: 1115, altura: 651, desnivel: 27 },
  compacto: { viewBox: '0 0 840 746', deslocamento: -750, inicio: 272, fim: 493, altura: 577, desnivel: 9 },
};

function tracarPercurso({ inicio, fim, altura, desnivel, deslocamento }: typeof percursoPorTela.amplo) {
  const meio = (inicio + fim) / 2;
  const controle = (fim - inicio) / 5;
  const curva = (y: number) =>
    `C ${inicio + controle} ${y} ${meio - controle} ${y + desnivel} ${meio} ${y + desnivel} S ${fim - controle} ${y} ${fim} ${y}`;
  const faixa = altura + 13;
  const chegada = garagem.x + deslocamento;
  const acessoLoja = `M ${saida.x} ${saida.y} C ${saida.x + 38} ${saida.y + 14} ${inicio - 60} ${faixa} ${inicio} ${faixa}`;
  const acessoOficina = `C ${fim + 65} ${faixa} ${chegada - 35} ${garagem.y + 21} ${chegada} ${garagem.y}`;
  return {
    via: `M -4096 ${altura} H ${inicio} ${curva(altura)} H 5696`,
    acessos: `${acessoLoja} M ${fim} ${faixa} ${acessoOficina}`,
    viagem: `${acessoLoja} ${curva(faixa)} ${acessoOficina}`,
  };
}
const alvoPorEtapa: Record<EtapaVisita, number> = { 1: .025, 2: .55, 3: .965 };

function Caixa({ x, y }: { x: number; y: number }) {
  return (
    <g transform={'translate(' + x + ' ' + y + ')'} fill="none" stroke="currentColor" strokeWidth="1.2">
      <path d="M0 9 16 2 35 9 19 17Z" fill="var(--visita-caixa-topo)" />
      <path d="M0 9v17l19 8V17m0 17 16-8V9" fill="var(--visita-caixa-frente)" />
      <path d="m9 5 18 8v6m-23 3 8 4" opacity=".58" />
    </g>
  );
}

function Pessoa({ x, y }: { x: number; y: number }) {
  return (
    <g transform={'translate(' + x + ' ' + y + ')'} className="visita-percurso__pessoa">
      <ellipse cx="2" cy="28" rx="13" ry="3" opacity=".22" />
      <circle cy="-3" r="3.5" />
      <path d="M-4 15v-8a4 4 0 0 1 8 0v8l-1 4v7H.8v-7H-.8v7H-3v-7Z" />
    </g>
  );
}

function Predio({ x, y, altura, largura, classe }: {
  x: number;
  y: number;
  altura: number;
  largura: number;
  classe?: string;
}) {
  const base = -altura;
  const lado = 22;
  const profundidade = 11;
  const linhas = Math.floor((altura - 16) / 16);
  return (
    <g transform={'translate(' + x + ' ' + y + ')'} className={classe}>
      <path d={'M0 0V' + base + 'h' + largura + 'V0Z'} fill="var(--visita-arq-frente)" />
      <path d={'M' + largura + ' 0l' + lado + ' -' + profundidade + 'v-' + altura + 'l-' + lado + ' ' + profundidade + 'Z'} fill="var(--visita-arq-lado)" />
      <path d={'M0 ' + base + 'l' + lado + ' -' + profundidade + 'h' + largura + 'l-' + lado + ' ' + profundidade + 'Z'} fill="var(--visita-arq-topo)" />
      <path d={'M0 0V' + base + 'l' + lado + ' -' + profundidade + 'h' + largura + 'v' + altura + 'l-' + lado + ' ' + profundidade + 'h-' + largura + 'Z'} fill="none" stroke="var(--visita-arq-borda)" />
      {Array.from({ length: linhas }, (_, linha) => (
        <path key={linha} d={'M8 ' + (base + 14 + linha * 16) + 'h' + (largura - 16)}
          stroke="var(--visita-arq-janelas)" strokeWidth="4" strokeDasharray="7 6" opacity={linha % 3 === 0 ? '.4' : '.16'} />
      ))}
    </g>
  );
}

function Portao({ x, y }: { x: number; y: number }) {
  return (
    <g className="visita-percurso__portao" transform={`translate(${x} ${y})`}>
      <path d="M-54 0v-62H54V0" fill="#162738" stroke="var(--visita-arq-janelas)" strokeWidth="2" />
      <path d="M-52 -2v-40l13 8v27Zm104 0v-40l-12 8v27Z" fill="var(--visita-arq-lado)" />
      <path d="M-52 0l17-10h68L52 0Z" fill="var(--visita-acesso)" />
      <path d="M-51-60H51v15H-51Z" fill="var(--visita-arq-topo)" />
      <path d="M-50-55H50m-100 5H50" fill="none" stroke="var(--visita-arq-borda)" />
      <path d="M-54-12v12m108-12v12" stroke="#edc575" strokeWidth="3" />
    </g>
  );
}

function Utilitario() {
  return (
    <>
      <path d="M-40 10Q-35 19-10 21l43-4q19-4 12-11L3 2Z" fill="#090f18" opacity=".42" />
      <circle cx="-23" cy="10" r="6" fill="#0b1420" stroke="#7890a6" strokeWidth="1.2" />
      <circle cx="25" cy="10" r="6" fill="#0b1420" stroke="#7890a6" strokeWidth="1.2" />
      <path d="M-40-4v10l7 4a10 10 0 0 1 20 0h27a10 10 0 0 1 20 0l9-4V-4L23-12h-62Z" fill="#276394" stroke="#7eb0db" strokeWidth="1.2" />
      <path d="m-39-12 20-10h29l13 10 20 8H8L-4-11Z" fill="#75a8d1" stroke="#8ec4ee" strokeWidth="1.15" />
      <path d="m-2-16 9-3 12 8 12 5H9L-2-12Z" fill="#21394d" />
      <path d="M-27-8h16l4 3h-22Z" fill="#102c4e" />
      <path d="M-12 1h11l-3 3h-8Z" fill="#edc575" />
      <path d="M36 0h6v3h-6Z" fill="#fde4af" />
      <path d="M-39 0h4v4h-4Z" fill="#e67e79" />
    </>
  );
}

export function VisitaPercurso({ etapa, confirmado }: { etapa: EtapaVisita; confirmado: boolean }) {
  const id = useId().replace(/:/g, '');
  const refRota = useRef<SVGPathElement>(null);
  const refVeiculo = useRef<SVGGElement>(null);
  const refRastro = useRef<SVGPathElement>(null);
  const progresso = useRef(alvoPorEtapa[1]);
  const [compacto, setCompacto] = useState(() => window.matchMedia?.('(max-width: 800px)').matches ?? false);
  const quadroCidade = compacto ? percursoPorTela.compacto : percursoPorTela.amplo;
  const { via, acessos, viagem } = tracarPercurso(quadroCidade);
  const posicaoOficina = `translate(${quadroCidade.deslocamento} 0)`;
  const [visivel, setVisivel] = useState(() => !document.hidden);
  const [reduzido, setReduzido] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
  const [leve, setLeve] = useState(false);
  const alvo = confirmado ? 1 : alvoPorEtapa[etapa];

  useEffect(() => {
    const sincronizar = () => setVisivel(!document.hidden);
    document.addEventListener('visibilitychange', sincronizar);
    return () => document.removeEventListener('visibilitychange', sincronizar);
  }, []);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const movimento = window.matchMedia('(prefers-reduced-motion: reduce)');
    const dispositivo = window.matchMedia('(max-width: 720px), (pointer: coarse), (update: slow)');
    const largura = window.matchMedia('(max-width: 800px)');
    function ajustar() {
      setCompacto(largura.matches);
      setReduzido(movimento.matches);
      setLeve(dispositivo.matches || (navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4));
    }
    ajustar();
    movimento.addEventListener('change', ajustar);
    dispositivo.addEventListener('change', ajustar);
    largura.addEventListener('change', ajustar);
    return () => {
      movimento.removeEventListener('change', ajustar);
      dispositivo.removeEventListener('change', ajustar);
      largura.removeEventListener('change', ajustar);
    };
  }, []);

  useEffect(() => {
    const caminho = refRota.current;
    const veiculo = refVeiculo.current;
    if (!visivel || !caminho || !veiculo || typeof caminho.getTotalLength !== 'function') return;
    const comprimento = caminho.getTotalLength();
    const inicio = progresso.current;
    const tempo = reduzido || inicio === alvo ? 0 : leve ? 550 : 1050;
    let quadro = 0;
    let comeco: number | undefined;

    function mover(instante: number) {
      if (!caminho || !veiculo) return;
      comeco ??= instante;
      const passagem = tempo ? Math.min(1, (instante - comeco) / tempo) : 1;
      const suavizado = passagem * passagem * (3 - 2 * passagem);
      const distancia = comprimento * (inicio + (alvo - inicio) * suavizado);
      const atual = caminho.getPointAtLength(distancia);
      const anterior = caminho.getPointAtLength(Math.max(0, distancia - 2));
      const proximo = caminho.getPointAtLength(Math.min(comprimento, distancia + 2));
      const direcao = Math.atan2(proximo.y - anterior.y, proximo.x - anterior.x) * 180 / Math.PI;
      veiculo.setAttribute('transform', 'translate(' + atual.x + ' ' + atual.y + ') rotate(' + direcao + ')');
      progresso.current = distancia / comprimento;
      refRastro.current?.setAttribute('stroke-dashoffset', String(100 * (1 - progresso.current)));
      if (passagem < 1) quadro = requestAnimationFrame(mover);
    }
    quadro = requestAnimationFrame(mover);
    return () => cancelAnimationFrame(quadro);
  }, [alvo, leve, reduzido, viagem, visivel]);

  const defs = (nome: string) => 'url(#' + id + nome + ')';

  return (
    <div className="visita-percurso" data-pausado={!visivel || undefined} data-leve={leve || undefined}
      data-sem-movimento={reduzido || undefined} aria-hidden="true">
      <svg className="visita-percurso__cidade" focusable="false">
        <defs>
          <linearGradient id={id + 'solo'} x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox">
            <stop stopColor="var(--visita-solo)" stopOpacity=".18" /><stop offset="1" stopColor="var(--visita-solo)" stopOpacity=".76" />
          </linearGradient>
          <linearGradient id={id + 'rota'} x1="0" y1="0" x2="1" y2="0" gradientUnits="objectBoundingBox">
            <stop stopColor="var(--visita-trajeto-a)" /><stop offset=".7" stopColor="var(--visita-trajeto-b)" /><stop offset="1" stopColor="#e9bf66" />
          </linearGradient>
          <pattern id={id + 'grade'} width="46" height="32" patternUnits="userSpaceOnUse" patternTransform="skewX(-31)">
            <path d="M46 0H0v32" fill="none" stroke="var(--visita-grade)" strokeWidth="1" />
          </pattern>
          <radialGradient id={id + 'aura'}>
            <stop stopColor="var(--visita-trajeto-a)" stopOpacity=".29" /><stop offset="1" stopColor="var(--visita-trajeto-a)" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={id + 'chegada'}>
            <stop stopColor="#ebbd63" stopOpacity=".62" /><stop offset="1" stopColor="#ebbd63" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={id + 'vitrine'} x1="0" y1="0" x2="1" y2="1" gradientUnits="objectBoundingBox">
            <stop stopColor="var(--visita-vitrine-a)" /><stop offset="1" stopColor="var(--visita-vitrine-b)" />
          </linearGradient>
        </defs>

        <svg width="100%" height="100%" viewBox="0 0 1600 860"
          preserveAspectRatio={compacto ? 'xMinYMid slice' : 'xMidYMid slice'}>
          <ellipse cx="530" cy="422" rx="650" ry="418" fill={defs('aura')} />
          <g className="visita-percurso__fundo-detail" fill="none" stroke="var(--visita-grade)" strokeWidth="1" opacity=".32">
            <path d="M-12 190 156 122h136l67-32h184m-534 131 146-56h94l91-41h107m630-15h141l74 40h130l188 78"
              strokeDasharray="4 8" />
            <circle cx="156" cy="122" r="5" /><circle cx="359" cy="90" r="4" />
            <circle cx="1292" cy="149" r="5" /><circle cx="1422" cy="149" r="4" />
          </g>
          <path d="M0 517 659 352h530l411 102v406H0Z" fill={defs('solo')} />
          <path d="M0 517 659 352h530l411 102v406H0Z" fill={defs('grade')} opacity=".58" />

          <g className="visita-percurso__fundo-detail" opacity=".68">
            <path d="M0 528 699 334l428-5 473 111M0 550l709-198 416-4 475 111m-1255 401 451-436m145 436 310-460"
              fill="none" stroke="var(--visita-grade)" strokeWidth="1.3" />
            <Predio x={2} y={468} altura={125} largura={56} />
            <Predio x={50} y={440} altura={184} largura={76} />
            <Predio x={124} y={423} altura={101} largura={57} />
            <Predio x={196} y={380} altura={145} largura={86} />
            <Predio x={269} y={398} altura={174} largura={81} />
            <Predio x={345} y={371} altura={98} largura={63} />
            <Predio x={1164} y={403} altura={126} largura={75} />
            <Predio x={1233} y={409} altura={172} largura={87} />
            <Predio x={1309} y={408} altura={125} largura={71} />
            <Predio x={1377} y={443} altura={220} largura={76} />
            <Predio x={1448} y={455} altura={151} largura={79} />
            <Predio x={1530} y={480} altura={179} largura={66} />
          </g>

        </svg>
        <svg width="100%" height="100%" viewBox={quadroCidade.viewBox} preserveAspectRatio="xMidYMax meet">
          <g className="visita-percurso__patios">
            <path d="M19 554 125 473l245-29 54 65-123 72H110Z" fill="var(--visita-arq-lado)" opacity=".76" />
            <path transform={posicaoOficina} d="M1264 517l98-43 168 18 51 32-103 38-157-11Z" fill="var(--visita-arq-lado)" opacity=".72" />
          </g>
          <g fill="none">
            <path d={via} stroke="var(--visita-rua-borda)" strokeWidth="76" />
            <path d={acessos} stroke="var(--visita-rua-borda)" strokeWidth="50" />
            <path d={acessos} stroke="var(--visita-acesso)" strokeWidth="46" />
            <path d={via} stroke="var(--visita-rua-piso)" strokeWidth="68" />
            <path className="visita-percurso__eixo-viario" d={via} stroke="var(--visita-linha)"
              strokeWidth="2.2" strokeDasharray="18 14" opacity=".78" />
            <path ref={refRota} d={viagem} stroke="var(--visita-trajeto-b)" strokeWidth="1.8" strokeDasharray="4 9" opacity=".45" />
            <path ref={refRastro} d={viagem} pathLength="100" className="visita-percurso__rastro" stroke={defs('rota')}
              strokeWidth="3.5" strokeLinecap="round" strokeDasharray="100" strokeDashoffset={100 * (1 - alvoPorEtapa[1])} />
          </g>

          <g className="visita-percurso__sede">
            <path d="M45 418 101 382H352l-56 36Z" fill="var(--visita-arq-topo)" stroke="var(--visita-arq-borda)" strokeWidth="1.6" />
            <path d="M296 418l56-36v101l-56 51Z" fill="var(--visita-arq-lado)" stroke="var(--visita-arq-borda)" strokeWidth="1.6" />
            <path d="M45 419h251v115H45Z" fill="var(--visita-arq-frente)" stroke="var(--visita-arq-borda)" strokeWidth="1.6" />
            <path d="M51 454h238v73H51Z" fill={defs('vitrine')} stroke="var(--visita-arq-janelas)" strokeOpacity=".65" strokeWidth="1.4" />
            <path d="M69 455v72m64-72v72m62-72v72m65-72v72M53 505h235" fill="none" stroke="var(--visita-arq-borda)" strokeWidth="1.6" />
            <path d="M52 456h237m-43 71h31" stroke="#edc575" strokeWidth="1.3" opacity=".8" />
            <path d="M48 424h245v23H48Z" fill="#172d48" />
            <image href="/brand/casa-chevrolet-wordmark.png" x="96" y="424" width="150" height="23" preserveAspectRatio="xMidYMid meet" />
            <path d="m302 478 43-35v29l-43 40Z" fill="var(--visita-vitrine-a)" stroke="var(--visita-arq-borda)" />
            <path d="M52 501c24-27 43-33 75-46m13 27c10-12 27-19 47-26" stroke="white" strokeOpacity=".12" strokeWidth="3" fill="none" />
            <Portao x={saida.x} y={saida.y} />
          </g>

          <g className="visita-percurso__destino" transform={posicaoOficina}>
            <path d="M1272 416l46-30h204l-47 30Z" fill="var(--visita-arq-topo)" stroke="var(--visita-arq-borda)" strokeWidth="1.6" />
            <path d="M1475 416l47-30v88l-47 44Z" fill="var(--visita-arq-lado)" stroke="var(--visita-arq-borda)" strokeWidth="1.6" />
            <path d="M1272 416h203v102h-203Z" fill="var(--visita-arq-frente)" stroke="var(--visita-arq-borda)" strokeWidth="1.6" />
            <Portao x={garagem.x} y={garagem.y} />
            <path d="M1412 458h51v60h-51Z" fill={defs('vitrine')} stroke="var(--visita-arq-janelas)" strokeWidth="1.2" />
            <path d="M1281 445h185" stroke="#e7b962" strokeWidth="2.8" opacity=".74" />
            <text x="1373" y="439" textAnchor="middle" className="visita-percurso__fachada-texto">OFICINA</text>
            <path d="m1481 466 35-31v29l-35 32Z" fill="var(--visita-vitrine-a)" stroke="var(--visita-arq-borda)" />
          </g>

          <g className="visita-percurso__fundo-detail">
            <Predio x={98} y={750} altura={60} largura={98} />
            <Predio x={1342} y={766} altura={69} largura={118} />
            <g className="visita-percurso__estacionado" transform="translate(275 555) rotate(-14) scale(.67)"><Utilitario /></g>
            <g className="visita-percurso__estacionado" transform="translate(1484 541) rotate(-12) scale(.68)"><Utilitario /></g>
            <Pessoa x={301} y={542} /><Pessoa x={1441} y={523} />
            <g className="visita-percurso__caixas">
              <Caixa x={331} y={516} /><Caixa x={352} y={533} />
              <Caixa x={1518} y={521} />
              <g transform="translate(1492 499)" fill="var(--visita-rua-piso)" stroke="var(--visita-arq-borda)" strokeWidth="1.2">
                <path d="M-17 1v12c0 9 34 9 34 0V1Z" />
                <ellipse rx="17" ry="7" />
                <ellipse rx="7" ry="3" fill="var(--visita-arq-lado)" />
                <path d="M-15 8q15 8 30 0" fill="none" />
              </g>
            </g>
          </g>

          <g className="visita-percurso__destino-sinal" transform={`translate(${garagem.x + quadroCidade.deslocamento} 346)`}>
            <circle className="visita-percurso__pulso" r="30" fill="none" stroke="var(--visita-trajeto-b)" />
            <path d="M0 33c-4-6-18-18-18-30a18 18 0 0 1 36 0C18 15 4 27 0 33Z" fill="var(--visita-arq-frente)" stroke="#e7b962" strokeWidth="1.6" />
            <circle r="6" cy="2" fill="#e7b962" />
          </g>
          <g className="visita-percurso__saida-sinal" transform={`translate(${saida.x} ${saida.y})`}>
            <circle className="visita-percurso__pulso" r="20" fill="none" stroke="var(--visita-trajeto-a)" />
            <circle r="9" fill="var(--visita-arq-frente)" stroke="var(--visita-trajeto-a)" strokeWidth="1.6" />
            <circle r="3" fill="var(--visita-trajeto-a)" />
          </g>
          <ellipse className="visita-percurso__luz-final" cx={garagem.x + quadroCidade.deslocamento} cy={garagem.y} rx="270" ry="219" fill={defs('chegada')} />
          <g ref={refVeiculo} className="visita-percurso__veiculo" transform={`translate(${saida.x} ${saida.y})`}><Utilitario /></g>
        </svg>
      </svg>
    </div>
  );
}
