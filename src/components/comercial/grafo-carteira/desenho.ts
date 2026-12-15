import { categorias, type Aresta, type LayoutGrafo, type No, type Ponto, type TipoNo } from './modelo';

export type Camera = Ponto & { zoom: number };
export type Vista = { largura: number; altura: number; densidade: number; escura: boolean };

const projetar = (no: Ponto, camera: Camera) => ({ x: no.x * camera.zoom + camera.x, y: no.y * camera.zoom + camera.y });
const raioVisivel = (no: No, camera: Camera) => no.tipo === 'cliente'
  ? Math.min(4, Math.max(1.5, no.raio * camera.zoom))
  : Math.min(28, Math.max(4, no.raio * camera.zoom));
const cor = (tipo: TipoNo, vista: Vista) => categorias[tipo][vista.escura ? 'cor' : 'clara'];

export function enquadrar(layout: LayoutGrafo, vista: Vista): Camera {
  const { xMin, xMax, yMin, yMax } = layout.limites;
  const zoom = Math.max(0.025, Math.min(2,
    (vista.largura * 0.88) / (xMax - xMin), (vista.altura * 0.86) / (yMax - yMin)));
  return {
    x: vista.largura / 2 - (xMin + xMax) * zoom / 2,
    y: vista.altura / 2 - (yMin + yMax) * zoom / 2,
    zoom,
  };
}

export function localizarNo(layout: LayoutGrafo, camera: Camera, ponto: Ponto, toque: boolean) {
  let encontrado: No | undefined;
  let menor = Infinity;
  for (const no of layout.naArea((ponto.x - camera.x) / camera.zoom, (ponto.y - camera.y) / camera.zoom, 31 / camera.zoom)) {
    const { x, y } = projetar(no, camera);
    const distancia = Math.hypot(ponto.x - x, ponto.y - y);
    if (distancia <= Math.max(toque ? 12 : 5, raioVisivel(no, camera) + 2) && distancia < menor) {
      menor = distancia;
      encontrado = no;
    }
  }
  return encontrado;
}

function limpar(canvas: HTMLCanvasElement, vista: Vista) {
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.setTransform(vista.densidade, 0, 0, vista.densidade, 0, 0);
    ctx.clearRect(0, 0, vista.largura, vista.altura);
  }
  return ctx;
}

function desenharLinhas(ctx: CanvasRenderingContext2D, arestas: Aresta[], camera: Camera, vista: Vista,
  destaque: boolean, selecao: boolean) {
  for (const tipo of ['segmento', 'cidade', 'marca'] as const) {
    ctx.beginPath();
    ctx.strokeStyle = cor(tipo, vista);
    ctx.globalAlpha = destaque ? 0.75 : selecao ? 0.015 : tipo === 'segmento' ? 0.16 : 0.07;
    ctx.lineWidth = destaque ? 1.45 : 0.65;
    for (const { cliente, grupo } of arestas) {
      if (grupo.tipo !== tipo) continue;
      const a = projetar(cliente, camera);
      const b = projetar(grupo, camera);
      if (Math.max(a.x, b.x) < 0 || Math.min(a.x, b.x) > vista.largura ||
          Math.max(a.y, b.y) < 0 || Math.min(a.y, b.y) > vista.altura) continue;
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function desenharPonto(ctx: CanvasRenderingContext2D, no: No, camera: Camera, vista: Vista, opacidade: number) {
  const { x, y } = projetar(no, camera);
  const raio = raioVisivel(no, camera);
  if (x + raio < 0 || y + raio < 0 || x - raio > vista.largura || y - raio > vista.altura) return;
  ctx.globalAlpha = opacidade;
  ctx.fillStyle = cor(no.tipo, vista);
  ctx.beginPath();
  ctx.arc(x, y, raio, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
}

type Caixa = { esquerda: number; direita: number; topo: number; base: number };
const cruza = (a: Caixa, b: Caixa) =>
  a.esquerda < b.direita && a.direita > b.esquerda && a.topo < b.base && a.base > b.topo;

function desenharNomes(ctx: CanvasRenderingContext2D, nos: No[], camera: Camera, vista: Vista) {
  const ocupadas: Caixa[] = [];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = vista.escura ? '#091321' : '#f0f5fc';

  for (const no of nos) {
    const { x, y } = projetar(no, camera);
    const segmento = no.tipo === 'segmento';
    const tamanho = segmento ? 14 : 11;
    ctx.font = `${segmento ? 750 : 600} ${tamanho}px system-ui, sans-serif`;
    const nome = no.nome.length > 43 ? `${no.nome.slice(0, 42)}…` : no.nome;
    const metade = ctx.measureText(nome).width / 2;
    const origem = Math.max(metade + 4, Math.min(vista.largura - metade - 4, x));
    const distancia = raioVisivel(no, camera) + tamanho;
    const centros = [y - distancia, y + distancia, y - distancia - tamanho - 6, y + distancia + tamanho + 6];
    const centro = centros.find(posicao => {
      const caixa = { esquerda: origem - metade - 4, direita: origem + metade + 4,
        topo: posicao - tamanho / 2 - 3, base: posicao + tamanho / 2 + 3 };
      if (caixa.topo < 2 || caixa.base > vista.altura - 2 || ocupadas.some(anterior => cruza(caixa, anterior))) return false;
      ocupadas.push(caixa);
      return true;
    });
    if (centro === undefined) continue;
    ctx.lineWidth = segmento ? 4 : 3;
    ctx.fillStyle = segmento ? cor(no.tipo, vista) : vista.escura ? '#e5edf9' : '#182740';
    ctx.strokeText(nome, origem, centro);
    ctx.fillText(nome, origem, centro);
  }
}

export function desenharMapa(canvas: HTMLCanvasElement, layout: LayoutGrafo, camera: Camera, vista: Vista,
  selecionado: string | null) {
  const ctx = limpar(canvas, vista);
  if (!ctx) return;
  const vizinhos = selecionado ? layout.vizinhos.get(selecionado) : undefined;
  desenharLinhas(ctx, layout.arestas, camera, vista, false, Boolean(selecionado));

  const rotulos: No[] = [];
  for (const no of layout.nos.values()) {
    const ativo = no.id === selecionado || vizinhos?.has(no.id);
    desenharPonto(ctx, no, camera, vista, selecionado && !ativo ? 0.12 : no.tipo === 'cliente' ? 0.75 : 1);
    if (selecionado && !vizinhos?.has(no.id)) continue;
    if (!selecionado && no.tipo !== 'segmento' && camera.zoom < (no.tipo === 'cliente' ? 2 : 0.75)) continue;
    const { x, y } = projetar(no, camera);
    if (x >= 0 && y >= 0 && x <= vista.largura && y <= vista.altura) rotulos.push(no);
  }
  rotulos.sort((a, b) => Number(b.tipo === 'segmento') - Number(a.tipo === 'segmento') || b.raio - a.raio);
  desenharNomes(ctx, rotulos, camera, vista);
}

export function desenharRealce(canvas: HTMLCanvasElement, layout: LayoutGrafo, camera: Camera, vista: Vista, id: string | null) {
  const ctx = limpar(canvas, vista);
  const no = id ? layout.nos.get(id) : undefined;
  if (!ctx || !no) return;
  desenharLinhas(ctx, layout.ligacoes.get(no.id) ?? [], camera, vista, true, false);
  const { x, y } = projetar(no, camera);
  ctx.beginPath();
  ctx.arc(x, y, raioVisivel(no, camera) + 4, 0, Math.PI * 2);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = cor(no.tipo, vista);
  ctx.stroke();
}
