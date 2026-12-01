import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import './visitas-ambiente.css';

const larguraCena = 1600;
const alturaCena = 900;
type LimitesCena = { esquerda: number; direita: number };

function useLimitesCena() {
  const desenho = useRef<SVGSVGElement>(null);
  const [limites, setLimites] = useState<LimitesCena>({ esquerda: 0, direita: larguraCena });

  useEffect(() => {
    const svg = desenho.current;
    const cena = svg?.parentElement;
    if (!svg || !cena) return;

    function medir() {
      if (!svg || !cena) return;
      const quadro = svg.getBoundingClientRect();
      const area = cena.getBoundingClientRect();
      const escala = Math.min(quadro.width / larguraCena, quadro.height / alturaCena);
      if (!escala) return;
      // O viewBox centraliza a ilustração, mesmo quando sobra espaço nas laterais.
      const origem = quadro.left + (quadro.width - larguraCena * escala) / 2;
      const esquerda = Math.floor((area.left - origem) / escala);
      const direita = Math.ceil((area.right - origem) / escala);
      setLimites((atual) => atual.esquerda === esquerda && atual.direita === direita ? atual : { esquerda, direita });
    }

    medir();
    if (typeof ResizeObserver !== 'function') {
      window.addEventListener('resize', medir);
      return () => window.removeEventListener('resize', medir);
    }
    const observador = new ResizeObserver(medir);
    observador.observe(cena);
    observador.observe(svg);
    return () => observador.disconnect();
  }, []);

  return { desenho, limites };
}

function Marca({ x, y, largura = 164 }: { x: number; y: number; largura?: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect width={largura} height="32" rx="3" fill="#142a43" stroke="var(--cena-borda)" />
      <image href="/brand/casa-chevrolet-wordmark.png" x="12" y="4" width={largura - 24} height="24" />
    </g>
  );
}

function Volume({ largura, altura, profundidade = 25 }: { largura: number; altura: number; profundidade?: number }) {
  const recuo = profundidade * .57;
  return (
    <g stroke="var(--cena-borda)" strokeWidth="1.3" strokeLinejoin="round">
      <path d={`M0 0 ${profundidade} ${-recuo} h${largura} l${-profundidade} ${recuo}Z`} fill="var(--cena-topo)" />
      <path d={`M${largura} 0 l${profundidade} ${-recuo} v${altura} l${-profundidade} ${recuo}Z`} fill="var(--cena-lado)" />
      <path d={`M0 0 h${largura} v${altura} H0Z`} fill="var(--cena-frente)" />
    </g>
  );
}

function Pavimento({ id, limites }: { id: string; limites: LimitesCena }) {
  const esquerda = Math.min(-60, limites.esquerda - 8);
  const direita = Math.max(1660, limites.direita + 8);
  const horizonte = `M${esquerda} 571H-60L526 388H1074L1660 571H${direita}`;

  return (
    <g>
      <path data-superficie="piso" d={`${horizonte}V909H${esquerda}Z`} fill={`url(#${id}-piso)`} />
      <path d={`${horizonte}M-90 701l634-306M123 900l468-504m-144 504 219-504m85 504 26-504m173 504-96-504m368 504-299-504m622 504-564-504M${esquerda} 677H${direita}M${esquerda} 752H${direita}M${esquerda} 852H${direita}`}
        fill="none" stroke="var(--cena-borda)" opacity=".24" />
    </g>
  );
}

function LinhasDeFundo({ oficina }: { oficina: boolean }) {
  return (
    <g fill="none" stroke="var(--cena-borda)" opacity=".34">
      <path d={oficina
        ? 'M-20 169 124 114h171l81 36h175m-541 43 124-53h112m809 14h149l69-33h157l180 66'
        : 'M-15 204 122 134h142l116-47h174m-478 81h108l104 39h183m570-69h142l62-35h158l207 97'}
        strokeDasharray="3 8" strokeLinecap="round" />
      <circle cx={oficina ? 124 : 122} cy={oficina ? 114 : 134} r="5" />
      <circle cx={oficina ? 1273 : 1245} cy={oficina ? 121 : 103} r="5" />
    </g>
  );
}

function Carro({ van = false, claro = false }: { van?: boolean; claro?: boolean }) {
  return (
    <g strokeLinejoin="round">
      <ellipse cy="22" rx="83" ry="9" fill="#061322" opacity=".32" />
      <path d={van
        ? 'M-80 11v-49q0-9 9-9h91q10 0 17 10l19 26 23 10v19H-80Z'
        : 'M-82 11l5-21 28-7 23-24h51l29 23 26 9 6 21v7H-80Z'}
        fill={claro ? 'var(--cena-carro-claro)' : 'var(--cena-carro)'} stroke="var(--cena-detalhe)" strokeWidth="2" />
      <path d={van ? 'M22-37h7l23 29H22Z' : 'M-39-17l19-19h43l24 19Z'} fill="#263d53" stroke="#759ab6" />
      <path d="M-77 7H80l-5 10H-73Z" fill="#18324a" opacity=".52" />
      <path d="M-81 0h6m145 0h11" stroke="#f6cc81" strokeWidth="4" strokeLinecap="round" />
      <circle cx="-55" cy="17" r="11" fill="#142332" stroke="#7692a9" strokeWidth="2" />
      <circle cx="57" cy="17" r="11" fill="#142332" stroke="#7692a9" strokeWidth="2" />
      <path d="M-55 13v8m112-8v8" stroke="#b3c9d8" strokeWidth="3" />
      {van && <path d="M-63-24h57m-57 7h32" stroke="#b6d8ec" strokeWidth="2.5" opacity=".63" />}
    </g>
  );
}

function Elevador({ x, lado }: { x: number; lado: 'esquerda' | 'direita' }) {
  return (
    <g transform={`translate(${x} 0)`}>
      <ellipse cy="713" rx="124" ry="18" fill="#07111f" opacity=".18" />
      <path d="M-101 419h13v287h-13Zm189 0h13v287H88Z" fill="var(--cena-lado)" stroke="var(--cena-borda)" strokeWidth="2" />
      <path d="M-101 419l7-5h13l-7 5v287l7-5V414m182 5 7-5h13l-7 5v287l7-5V414"
        fill="var(--cena-frente)" stroke="var(--cena-borda)" />
      <path d="M-94 438v219m189-219v219" stroke="var(--cena-detalhe)" strokeWidth="2" opacity=".54" />
      <g className={`ambiente-elevacao ambiente-elevacao--${lado}`}>
        <path d="M-94 678h189v10H-94Z" fill="var(--cena-topo)" stroke="var(--cena-detalhe)" />
        <path d="M-85 678l16-16m154 16-16-16" stroke="var(--cena-borda)" strokeWidth="4" />
        <g transform="translate(0 650) scale(.88)"><Carro claro={lado === 'direita'} /></g>
      </g>
      <path className="ambiente-led" d="M-94 447v33m189-33v33" stroke="var(--cena-sinal)" strokeWidth="2.8" strokeLinecap="round" />
    </g>
  );
}

function Mecanico({ x, y, invertido = false }: { x: number; y: number; invertido?: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${invertido ? -1 : 1} 1)`}>
      <ellipse cy="37" rx="19" ry="4" fill="#091526" opacity=".3" />
      <path d="M-7 1h14l4 34H5L0 14l-4 21h-6Z" fill="var(--cena-lado)" stroke="var(--cena-borda)" />
      <path d="M-7-17q7-4 14 0l6 22H-11Z" fill="var(--cena-frente)" stroke="var(--cena-borda)" />
      <circle cy="-23" r="6" fill="#c8a88e" />
      <path d="M-7-24q2-9 11-5l6 4H-7Zm-4 59h7m9 0h8" stroke="#2d4254" strokeWidth="3" />
      <g className="ambiente-braco">
        <path d="M7-13l13 10 10-9" fill="none" stroke="var(--cena-detalhe)" strokeWidth="4" strokeLinecap="round" />
        <path d="M29-10l5-8m-2-2 5 3" stroke="#e6c27c" strokeWidth="2.2" />
      </g>
    </g>
  );
}

function BoxOficina({ x, marca = false }: { x: number; marca?: boolean }) {
  return (
    <g transform={`translate(${x} 376)`}>
      <Volume largura={273} altura={205} profundidade={52} />
      <path d="M12 50h249v155H12Z" fill="#172b40" stroke="var(--cena-borda)" strokeWidth="2" />
      <path d="M19 56h235v29H19Z" fill="var(--cena-lado)" />
      <path d="M19 59h235m-235 8h235m-235 8h235" stroke="var(--cena-borda)" opacity=".7" />
      <path d="M27 104h218m-218 25h218m-218 25h218m-218 25h218" stroke="#91b3cc" opacity=".16" />
      <path d="M16 47h240" stroke="#e4bd75" strokeWidth="2" opacity=".8" />
      {marca && <Marca x={46} y={7} largura={181} />}
    </g>
  );
}

function Bancada({ x }: { x: number }) {
  return (
    <g transform={`translate(${x} 724)`}>
      <Volume largura={102} altura={51} profundidade={18} />
      <path d="M7 9h88m-88 15h88m-88 15h88m-60-24h23m-23 15h23" stroke="var(--cena-borda)" />
      <rect x="18" y="-45" width="53" height="32" rx="2" fill="#162d43" stroke="var(--cena-detalhe)" />
      <path className="ambiente-diagnostico" d="M24-29h10l5-7 7 14 5-7h13" fill="none" stroke="#72d6ea" strokeWidth="2" />
      <path d="M39-13v8h11v-8" stroke="var(--cena-borda)" fill="none" />
    </g>
  );
}

function Oficina({ id, limites }: { id: string; limites: LimitesCena }) {
  const esquerda = Math.min(0, limites.esquerda - 8);
  const direita = Math.max(larguraCena, limites.direita + 8);
  const lateralEsquerda = Math.min(113, -esquerda * .41);
  const lateralDireita = Math.min(113, (direita - larguraCena) * .41);
  const telhado = `M${esquerda} ${285 + lateralEsquerda}L290 166 587 350H1013L1310 166 ${direita} ${285 + lateralDireita}`;
  return (
    <>
      <path data-superficie="estrutura" d={`${telhado}V590H${esquerda}Z`} fill={`url(#${id}-nevoa)`} />
      <g fill="none" stroke="var(--cena-borda)" opacity=".35">
        <path d={telhado} />
        <path d={`M${esquerda} ${323 + lateralEsquerda}L290 209 587 359H1013L1310 209 ${direita} ${323 + lateralDireita}M290 166v205m1020-205v205M${esquerda} 493H${direita}`} />
        <path d="M30 301l222-85m1096 0 222 85" stroke="var(--cena-sinal)" strokeWidth="3" />
      </g>
      <Pavimento id={id} limites={limites} />
      <path d="M20 617l311-64 91 56-297 106H0Zm1160-8 94-56 320 68v93h-122Z" fill="var(--cena-lado)" opacity=".58" />
      <BoxOficina x={27} marca />
      <BoxOficina x={1273} />
      <path className="ambiente-reflexo" d="M39 797q152-37 281-32m957 0q149 2 286 32" fill="none" stroke="var(--cena-sinal)" strokeWidth="4" strokeLinecap="round" />
      <Elevador x={182} lado="esquerda" />
      <Elevador x={1418} lado="direita" />
      <Mecanico x={310} y={682} invertido />
      <Mecanico x={1290} y={682} />
      <Bancada x={36} />
      <Bancada x={1458} />
    </>
  );
}

function Fachada() {
  return (
    <g transform="translate(34 474)">
      <Volume largura={255} altura={147} profundidade={55} />
      <path d="M10 53h235v82H10Z" fill="var(--cena-vidro)" stroke="var(--cena-borda)" />
      <path d="M56 53v82m54-82v82m54-82v82m54-82v82M11 108h233" fill="none" stroke="var(--cena-borda)" />
      <path d="M19 100l43-39m17 33 33-29m65 31 38-32" fill="none" stroke="var(--cena-detalhe)" opacity=".4" strokeWidth="3" />
      <Marca x={14} y={11} largura={183} />
    </g>
  );
}

function Cidade() {
  const edificios = [
    [4, 331, 67, 136], [75, 300, 80, 155], [167, 337, 69, 127], [248, 311, 91, 163],
    [1257, 339, 77, 140], [1342, 294, 65, 182], [1416, 340, 68, 113], [1491, 314, 79, 165],
  ];
  return (
    <g opacity=".53">
      {edificios.map(([x, y, largura, altura]) => (
        <g key={x} transform={`translate(${x} ${y})`}>
          <Volume largura={largura} altura={altura} />
          <path d={`M9 21h${largura - 18}m${18 - largura} 17h${largura - 18}m${18 - largura} 17h${largura - 18}m${18 - largura} 17h${largura - 18}m${18 - largura} 17h${largura - 18}`}
            stroke="var(--cena-detalhe)" strokeWidth="4" strokeDasharray="6 7" opacity=".52" />
        </g>
      ))}
    </g>
  );
}

function Rede() {
  return (
    <g className="ambiente-rede">
      <path d="M0 120 65 71 143 79 178 19 234 10 251 51 311 75 325 126 283 163 259 217 198 212 152 183 113 204l-29-41-54 3Z"
        fill="var(--cena-frente)" stroke="var(--cena-borda)" strokeWidth="1.4" opacity=".68" />
      <path className="ambiente-rota" d="M22 115 82 105l35 36 55-19 40-48 52 65 48-13m-140-4 34 65m-89-46-15 37"
        fill="none" stroke="var(--cena-sinal)" strokeWidth="2" strokeDasharray="5 9" />
      <g fill="var(--cena-frente)" stroke="var(--cena-detalhe)">
        <circle cx="82" cy="105" r="6" /><circle cx="212" cy="74" r="6" /><circle cx="264" cy="139" r="6" />
      </g>
      <g fill="none" stroke="var(--cena-sinal)" strokeWidth="2">
        <circle className="ambiente-ponto" cx="82" cy="105" r="13" />
        <circle className="ambiente-ponto ambiente-ponto--dois" cx="212" cy="74" r="13" />
        <circle className="ambiente-ponto" cx="264" cy="139" r="13" />
      </g>
    </g>
  );
}

function Relatorios({ id, limites }: { id: string; limites: LimitesCena }) {
  // A margem tira a van inteira do quadro antes de reiniciar o ciclo.
  const inicioEstrada = Math.min(-65, limites.esquerda - 62);
  const fimEstrada = Math.max(1665, limites.direita + 62);
  const curva = `H0C274 776 475 820 800 820S1310 776 1600 776H${fimEstrada}`;
  const estrada = `M${inicioEstrada} 776${curva}`;
  // Conclui a passagem no recorte visível do celular. Fora dele, a estrada continua.
  const fimVan = limites.direita < larguraCena ? `${limites.direita - inicioEstrada + 66}px` : '100%';
  const paradaVan = limites.esquerda - inicioEstrada + (limites.direita - limites.esquerda) * .24;
  const estiloVan = {
    offsetPath: `path("${estrada}")`,
    '--fim-percurso-van': fimVan,
    '--parada-percurso-van': `${paradaVan}px`,
  } as CSSProperties;
  return (
    <>
      <Cidade />
      <Pavimento id={id} limites={limites} />
      <path d="M0 691l284-79 131 41L87 748H0Z" fill="var(--cena-lado)" opacity=".58" />
      <Fachada />
      <Rede />
      <g transform="translate(1324 513)">
        <Volume largura={211} altura={119} profundidade={24} />
        <path d="M15 99h179m-174-15h22v15H20zm37-19h22v34H57zm37 5h22v29H94zm37-28h22v57h-22zm37-14h22v71h-22z" fill="var(--cena-vidro)" stroke="var(--cena-borda)" />
        <path className="ambiente-grafico" d="M21 67l45-20 39 9 39-27 44-8" fill="none" stroke="#e6bc73" strokeWidth="2.2" />
      </g>
      <path d="M172 622c-1 67 78 142 144 178" fill="none" stroke="var(--cena-borda)" strokeWidth="52" />
      <path d="M172 622c-1 67 78 142 144 178" fill="none" stroke="var(--cena-rua)" strokeWidth="46" />
      <path d={estrada} fill="none" stroke="var(--cena-borda)" strokeWidth="67" />
      <path data-superficie="estrada" d={estrada} fill="none" stroke="var(--cena-rua)" strokeWidth="61" />
      <path d={estrada} fill="none" stroke="var(--cena-detalhe)" opacity=".7" strokeWidth="1.9" strokeDasharray="15 13" />
      <g className="ambiente-veiculo" style={estiloVan}><g transform="translate(0 1) scale(.56)"><Carro van /></g></g>
    </>
  );
}

function Cenario({ oficina, ativo }: { oficina: boolean; ativo: boolean }) {
  const id = useId();
  const { desenho, limites } = useLimitesCena();
  return (
    <div className={`visitas-ambiente__cena visitas-ambiente__${oficina ? 'oficinas' : 'relatorios'}`} data-ativo={ativo}>
      <svg ref={desenho} className="visitas-ambiente__desenho" viewBox={`0 0 ${larguraCena} ${alturaCena}`}
        preserveAspectRatio="xMidYMax meet" focusable="false">
        <defs>
          <linearGradient id={`${id}-piso`} x2="0" y2="1">
            <stop stopColor="var(--cena-frente)" stopOpacity=".23" />
            <stop offset="1" stopColor="var(--cena-piso)" />
          </linearGradient>
          <linearGradient id={`${id}-nevoa`} x2="0" y2="1">
            <stop stopColor="var(--cena-frente)" stopOpacity=".2" />
            <stop offset="1" stopColor="var(--cena-frente)" stopOpacity=".62" />
          </linearGradient>
        </defs>
        <LinhasDeFundo oficina={oficina} />
        {oficina ? <Oficina id={id} limites={limites} /> : <Relatorios id={id} limites={limites} />}
      </svg>
    </div>
  );
}

export function VisitasAmbiente({ aba, pausado }: { aba: string; pausado: boolean }) {
  return (
    <div className="visitas-ambiente" data-pausado={pausado || undefined} aria-hidden="true">
      <Cenario oficina ativo={aba === 'oficinas'} />
      <Cenario oficina={false} ativo={aba === 'historico'} />
    </div>
  );
}
