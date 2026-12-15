import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { Maximize, Minus, Network, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { desenharMapa, desenharRealce, enquadrar, localizarNo, type Camera, type RotuloMapa, type Vista } from './desenho';
import type { LayoutGrafo, Ponto } from './modelo';

interface Props {
  layout: LayoutGrafo;
  escura: boolean;
  selecionado: string | null;
  foco: { id: string } | null;
  onSelecionar: (id: string | null) => void;
  onDetalhar: (id: string) => void;
}

interface Arraste {
  ponteiro: number;
  inicio: Ponto;
  camera: Camera;
  moveu: boolean;
}

export function GrafoCanvas({ layout, escura, selecionado, foco, onSelecionar, onDetalhar }: Props) {
  const quadro = useRef<HTMLDivElement>(null);
  const fundo = useRef<HTMLCanvasElement>(null);
  const realce = useRef<HTMLCanvasElement>(null);
  const camera = useRef<Camera>({ x: 0, y: 0, zoom: 1 });
  const vista = useRef<Vista>({ largura: 0, altura: 0, densidade: 1, escura });
  const arraste = useRef<Arraste | null>(null);
  const toque = useRef<{ id: string; quando: number } | null>(null);
  const hover = useRef<string | null>(null);
  const frame = useRef<number | null>(null);
  const repintarFundo = useRef(false);
  const rotulos = useRef<RotuloMapa[]>([]);
  const emVisaoGeral = useRef(true);
  const [mostrarConexoes, setMostrarConexoes] = useState(false);
  const estado = useRef({ layout, selecionado, mostrarConexoes });

  const atualizar = useCallback((mapa: boolean) => {
    repintarFundo.current ||= mapa;
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const atual = estado.current;
      if (repintarFundo.current && fundo.current) {
        rotulos.current = desenharMapa(fundo.current, atual.layout, camera.current, vista.current,
          atual.selecionado, atual.mostrarConexoes) ?? [];
      }
      repintarFundo.current = false;
      if (realce.current) desenharRealce(realce.current, atual.layout, camera.current, vista.current, atual.selecionado ?? hover.current);
    });
  }, []);

  const reiniciar = useCallback(() => {
    emVisaoGeral.current = true;
    camera.current = enquadrar(estado.current.layout, vista.current);
    hover.current = null;
    atualizar(true);
  }, [atualizar]);

  useEffect(() => {
    estado.current = { layout, selecionado, mostrarConexoes };
    hover.current = null;
    atualizar(true);
  }, [atualizar, layout, mostrarConexoes, selecionado]);

  useEffect(() => {
    vista.current.escura = escura;
    atualizar(true);
  }, [atualizar, escura]);

  useEffect(() => {
    const elemento = quadro.current;
    if (!elemento) return;
    const medir = () => {
      const { width: largura, height: altura } = elemento.getBoundingClientRect();
      if (largura < 1 || altura < 1) return;
      const anterior = vista.current;
      const densidade = Math.min(window.devicePixelRatio || 1, 2);
      if (largura === anterior.largura && altura === anterior.altura && densidade === anterior.densidade) return;
      vista.current = { largura, altura, densidade, escura: anterior.escura };
      for (const canvas of [fundo.current, realce.current]) {
        if (!canvas) continue;
        canvas.width = Math.round(largura * densidade);
        canvas.height = Math.round(altura * densidade);
      }
      if (!emVisaoGeral.current) {
        camera.current.x += (largura - anterior.largura) / 2;
        camera.current.y += (altura - anterior.altura) / 2;
        atualizar(true);
      } else reiniciar();
    };
    medir();
    const observador = new ResizeObserver(medir);
    observador.observe(elemento);
    return () => observador.disconnect();
  }, [atualizar, reiniciar]);

  useEffect(() => {
    const no = foco && estado.current.layout.nos.get(foco.id);
    if (!no) return;
    emVisaoGeral.current = false;
    const zoom = Math.max(camera.current.zoom, 1.45);
    const { largura, altura } = vista.current;
    camera.current = { x: largura / 2 - no.x * zoom, y: altura / 2 - no.y * zoom, zoom };
    atualizar(true);
  }, [atualizar, foco]);

  const aproximar = useCallback((fator: number, ancora?: Ponto) => {
    const { largura, altura } = vista.current;
    const ponto = ancora ?? { x: largura / 2, y: altura / 2 };
    const atual = camera.current;
    const minimo = enquadrar(estado.current.layout, vista.current).zoom / 2;
    const zoom = Math.min(6, Math.max(minimo, atual.zoom * fator));
    if (zoom === atual.zoom) return;
    const razao = zoom / atual.zoom;
    camera.current = { zoom, x: ponto.x - (ponto.x - atual.x) * razao, y: ponto.y - (ponto.y - atual.y) * razao };
    emVisaoGeral.current = false;
    hover.current = null;
    atualizar(true);
  }, [atualizar]);

  useEffect(() => {
    const canvas = realce.current;
    if (!canvas) return;
    const roda = (event: WheelEvent) => {
      event.preventDefault();
      const caixa = canvas.getBoundingClientRect();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? vista.current.altura : 1);
      aproximar(Math.exp(-Math.max(-150, Math.min(delta, 150)) * 0.003),
        { x: event.clientX - caixa.left, y: event.clientY - caixa.top });
    };
    canvas.addEventListener('wheel', roda, { passive: false });
    return () => canvas.removeEventListener('wheel', roda);
  }, [aproximar]);

  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);

  function posicao(event: MouseEvent<HTMLCanvasElement>) {
    const caixa = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - caixa.left, y: event.clientY - caixa.top };
  }

  function noNoPonto(ponto: Ponto, toque: boolean) {
    return localizarNo(layout, camera.current, ponto, toque, rotulos.current, selecionado);
  }

  function mover(event: PointerEvent<HTMLCanvasElement>) {
    const ponto = posicao(event);
    const atual = arraste.current;
    if (atual?.ponteiro === event.pointerId) {
      const dx = ponto.x - atual.inicio.x;
      const dy = ponto.y - atual.inicio.y;
      if (atual.moveu || Math.hypot(dx, dy) > 4) {
        atual.moveu = true;
        emVisaoGeral.current = false;
        camera.current = { ...atual.camera, x: atual.camera.x + dx, y: atual.camera.y + dy };
        hover.current = null;
        atualizar(true);
      }
      return;
    }
    if (selecionado || event.pointerType === 'touch') return;
    const id = noNoPonto(ponto, false)?.id ?? null;
    event.currentTarget.style.cursor = id ? 'pointer' : '';
    if (id === hover.current) return;
    hover.current = id;
    atualizar(false);
  }

  function soltar(event: PointerEvent<HTMLCanvasElement>) {
    const atual = arraste.current;
    if (atual?.ponteiro !== event.pointerId) return;
    arraste.current = null;
    if (atual.moveu) {
      toque.current = null;
      return;
    }
    const no = noNoPonto(posicao(event), event.pointerType === 'touch');
    onSelecionar(no?.id ?? null);
    if (event.pointerType === 'touch' && no) {
      const agora = performance.now();
      if (toque.current?.id === no.id && agora - toque.current.quando < 350) {
        onDetalhar(no.id);
        toque.current = null;
      } else toque.current = { id: no.id, quando: agora };
    }
  }

  return (
    <div ref={quadro} className="relative min-h-0 flex-1 overflow-hidden">
      <canvas ref={fundo} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />
      <canvas
        ref={realce}
        tabIndex={0}
        aria-label="Mapa interativo da carteira. Use as setas para mover e os botões para ajustar o zoom."
        className="absolute inset-0 h-full w-full cursor-grab touch-none select-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary active:cursor-grabbing"
        onPointerDown={event => {
          if (event.button !== 0 || arraste.current) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          arraste.current = { ponteiro: event.pointerId, inicio: posicao(event), camera: camera.current, moveu: false };
        }}
        onPointerMove={mover}
        onPointerUp={soltar}
        onLostPointerCapture={event => {
          if (arraste.current?.ponteiro === event.pointerId) arraste.current = null;
        }}
        onPointerLeave={() => {
          hover.current = null;
          atualizar(false);
        }}
        onDoubleClick={event => {
          const no = noNoPonto(posicao(event), false);
          if (no) onDetalhar(no.id);
        }}
        onKeyDown={event => {
          const movimentos: Record<string, Ponto> = {
            ArrowUp: { x: 0, y: 48 }, ArrowDown: { x: 0, y: -48 },
            ArrowLeft: { x: 48, y: 0 }, ArrowRight: { x: -48, y: 0 },
          };
          const movimento = movimentos[event.key];
          if (!movimento) return;
          event.preventDefault();
          emVisaoGeral.current = false;
          camera.current.x += movimento.x;
          camera.current.y += movimento.y;
          atualizar(true);
        }}
      />
      <div className="absolute bottom-3 right-3 flex flex-col gap-1 rounded-lg border border-border bg-card/95 p-1 shadow-md" role="group" aria-label="Controles do mapa">
        <Button variant={mostrarConexoes ? 'secondary' : 'ghost'} size="icon" className="size-8"
          aria-label="Mostrar conexões gerais" aria-pressed={mostrarConexoes}
          title={mostrarConexoes ? 'Ocultar conexões gerais' : 'Mostrar conexões gerais'}
          onClick={() => setMostrarConexoes(atual => !atual)}><Network className="size-4" /></Button>
        <Button variant="ghost" size="icon" className="size-8" aria-label="Aproximar" title="Aproximar" onClick={() => aproximar(1.35)}><Plus className="size-4" /></Button>
        <Button variant="ghost" size="icon" className="size-8" aria-label="Afastar" title="Afastar" onClick={() => aproximar(1 / 1.35)}><Minus className="size-4" /></Button>
        <Button variant="ghost" size="icon" className="size-8" aria-label="Voltar à visão geral" title="Voltar à visão geral" onClick={() => { onSelecionar(null); reiniciar(); }}><Maximize className="size-4" /></Button>
      </div>
    </div>
  );
}
