import { categorias, type Aresta, type LayoutGrafo, type No, type Ponto, type TipoNo } from './modelo';

export type Camera = Ponto & { zoom: number };
export type Vista = { largura: number; altura: number; densidade: number; escura: boolean };

const projetar = (no: Ponto, camera: Camera) => ({ x: no.x * camera.zoom + camera.x, y: no.y * camera.zoom + camera.y });
const raioVisivel = (no: No, camera: Camera) => no.tipo === 'cliente'
  ? Math.min(3.6, Math.max(0.9, no.raio * camera.zoom))
  : Math.min(26, Math.max(no.tipo === 'segmento' ? 5 : 2.8, no.raio * camera.zoom));
const cor = (tipo: TipoNo, vista: Vista) => categorias[tipo][vista.escura ? 'cor' : 'clara'];

export function enquadrar(layout: LayoutGrafo, vista: Vista): Camera {
  const { xMin, xMax, yMin, yMax } = layout.limites;
  const zoom = Math.max(0.025, Math.min(2,
    (vista.largura * 0.9) / (xMax - xMin),
    Math.max(vista.altura * 0.58, vista.altura - 130) / (yMax - yMin)));
  return {
    x: vista.largura / 2 - (xMin + xMax) * zoom / 2,
    y: vista.altura / 2 - (yMin + yMax) * zoom / 2,
    zoom,
  };
}

function aparece(no: No, layout: LayoutGrafo, zoom: number) {
  return no.tipo === 'cliente' || no.tipo === 'segmento' || zoom >= 0.72 ||
    (no.quantidadeClientes ?? 0) >= Math.max(3, layout.totalClientes * 0.009 / Math.max(0.28, zoom));
}

export function localizarNo(layout: LayoutGrafo, camera: Camera, ponto: Ponto, toque: boolean,
  rotulos: RotuloMapa[] = [], selecionado: string | null = null) {
  const rotulo = rotulos.find(item => ponto.x >= item.esquerda && ponto.x <= item.direita
    && ponto.y >= item.topo && ponto.y <= item.base);
  if (rotulo) return rotulo.no;
  let encontrado: No | undefined;
  let menor = Infinity;
  const vizinhos = selecionado ? layout.vizinhos.get(selecionado) : undefined;
  for (const no of layout.naArea((ponto.x - camera.x) / camera.zoom, (ponto.y - camera.y) / camera.zoom, 31 / camera.zoom)) {
    if (!aparece(no, layout, camera.zoom) && !vizinhos?.has(no.id)) continue;
    const { x, y } = projetar(no, camera);
    const distancia = Math.hypot(ponto.x - x, ponto.y - y);
    const prioridade = distancia / (no.tipo === 'cliente' ? 1 : 1.6);
    if (distancia <= Math.max(toque ? 12 : 5, raioVisivel(no, camera) + 2) && prioridade < menor) {
      menor = prioridade;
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
  destaque: boolean) {
  for (const tipo of ['segmento', 'cidade', 'marca'] as const) {
    ctx.beginPath();
    ctx.strokeStyle = cor(tipo, vista);
    const denso = arestas.length > (destaque ? 90 : 400);
    const passo = destaque ? 15 : 26;
    const pares = new Set<string>();
    ctx.globalAlpha = destaque ? (denso ? 0.42 : 0.85) : tipo === 'segmento' ? 0.13 : 0.09;
    ctx.lineWidth = destaque ? (denso ? 0.8 : 1.55) : 0.7;
    for (const { cliente, grupo } of arestas) {
      if (grupo.tipo !== tipo) continue;
      const a = projetar(cliente, camera);
      const b = projetar(grupo, camera);
      if (Math.max(a.x, b.x) < 0 || Math.min(a.x, b.x) > vista.largura ||
          Math.max(a.y, b.y) < 0 || Math.min(a.y, b.y) > vista.altura) continue;
      if (denso) {
        const chave = `${Math.floor(a.x / passo)},${Math.floor(a.y / passo)}:${Math.floor(b.x / passo)},${Math.floor(b.y / passo)}`;
        if (pares.has(chave)) continue;
        pares.add(chave);
      }
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function desenharPontos(ctx: CanvasRenderingContext2D, nos: No[], camera: Camera, vista: Vista, opacidade: number) {
  for (const tipo of ['cliente', 'cidade', 'marca', 'segmento'] as const) {
    ctx.beginPath();
    ctx.globalAlpha = tipo === 'cliente' ? opacidade * 0.65 : opacidade;
    ctx.fillStyle = cor(tipo, vista);
    for (const no of nos) {
      if (no.tipo !== tipo) continue;
      const { x, y } = projetar(no, camera);
      const raio = raioVisivel(no, camera);
      if (x + raio < 0 || y + raio < 0 || x - raio > vista.largura || y - raio > vista.altura) continue;
      ctx.moveTo(x + raio, y);
      ctx.arc(x, y, raio, 0, Math.PI * 2);
    }
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

type Caixa = { esquerda: number; direita: number; topo: number; base: number };
export type RotuloMapa = Caixa & { no: No };
const cruza = (a: Caixa, b: Caixa) =>
  a.esquerda < b.direita && a.direita > b.esquerda && a.topo < b.base && a.base > b.topo;

function desenharNomes(ctx: CanvasRenderingContext2D, nos: No[], camera: Camera, vista: Vista) {
  const ocupadas: RotuloMapa[] = [];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = vista.escura ? '#091321' : '#f0f5fc';

  for (const no of nos) {
    const { x, y } = projetar(no, camera);
    const segmento = no.tipo === 'segmento';
    const tamanho = segmento ? 14 : 11;
    ctx.font = `${segmento ? 750 : 600} ${tamanho}px system-ui, sans-serif`;
    const limite = vista.largura < 480 ? 26 : 42;
    const nome = no.nome.length > limite ? `${no.nome.slice(0, limite - 1)}…` : no.nome;
    const metade = ctx.measureText(nome).width / 2 + (segmento ? 12 : 5);
    const origem = Math.max(metade + 6, Math.min(vista.largura - metade - 6, x));
    const distancia = raioVisivel(no, camera) + tamanho + 1;
    const passo = tamanho + 12;
    const candidatos = [
      [origem, y - distancia], [origem, y + distancia],
      [x + raioVisivel(no, camera) + metade + 6, y], [x - raioVisivel(no, camera) - metade - 6, y],
      [origem, y - distancia - passo], [origem, y + distancia + passo],
    ];
    const posicao = candidatos.find(([cx, cy]) => {
      const caixa = { no, esquerda: cx - metade, direita: cx + metade,
        topo: cy - tamanho / 2 - 5, base: cy + tamanho / 2 + 5 };
      if (caixa.esquerda < 5 || caixa.direita > vista.largura - 5 || caixa.topo < 48 ||
          caixa.base > vista.altura - 58 || ocupadas.some(anterior => cruza(caixa, anterior))) return false;
      ocupadas.push(caixa);
      return true;
    });
    if (!posicao) continue;
    const [cx, cy] = posicao;
    if (segmento) {
      const { esquerda, direita, topo, base } = ocupadas[ocupadas.length - 1];
      ctx.beginPath();
      ctx.roundRect(esquerda + 2, topo + 1, direita - esquerda - 4, base - topo - 2, 5);
      ctx.fillStyle = vista.escura ? '#131c2a' : '#f8fafd';
      ctx.fill();
      ctx.globalAlpha = 0.46;
      ctx.strokeStyle = cor(no.tipo, vista);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else {
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = vista.escura ? '#091321' : '#f0f5fc';
      ctx.strokeText(nome, cx, cy);
    }
    ctx.fillStyle = no.tipo === 'cliente'
      ? (vista.escura ? '#e5edf9' : '#182740')
      : cor(no.tipo, vista);
    ctx.fillText(nome, cx, cy);
  }
  return ocupadas;
}

export function desenharMapa(canvas: HTMLCanvasElement, layout: LayoutGrafo, camera: Camera, vista: Vista,
  selecionado: string | null, mostrarConexoes: boolean) {
  const ctx = limpar(canvas, vista);
  if (!ctx) return [];
  const vizinhos = selecionado ? layout.vizinhos.get(selecionado) : undefined;
  const visiveis = layout.naJanela((-camera.x - 32) / camera.zoom, (-camera.y - 32) / camera.zoom,
    (vista.largura + 32 - camera.x) / camera.zoom, (vista.altura + 32 - camera.y) / camera.zoom)
    .filter(no => aparece(no, layout, camera.zoom) || no.id === selecionado || vizinhos?.has(no.id));

  for (const circulo of layout.circulos) {
    const { x, y } = projetar(circulo, camera);
    const r = circulo.raio * camera.zoom;
    if (r < 16 || x + r < 0 || y + r < 0 || x - r > vista.largura || y - r > vista.altura) continue;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = cor('cliente', vista);
    ctx.globalAlpha = selecionado && circulo.id !== selecionado ? 0.025 : 0.065;
    ctx.fill();
    ctx.globalAlpha = selecionado && circulo.id !== selecionado ? 0.05 : 0.16;
    ctx.strokeStyle = cor('cliente', vista);
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  if (mostrarConexoes && !selecionado) {
    desenharLinhas(ctx, layout.arestas.filter(({ grupo }) => aparece(grupo, layout, camera.zoom)), camera, vista, false);
  }
  desenharPontos(ctx, visiveis, camera, vista, selecionado ? 0.16 : 0.91);
  if (selecionado) desenharPontos(ctx, visiveis.filter(no => no.id === selecionado || vizinhos?.has(no.id)), camera, vista, 1);

  const rotulos = visiveis.filter(no => {
    if (selecionado && !vizinhos?.has(no.id)) return false;
    if (!selecionado && no.tipo !== 'segmento' && camera.zoom < (no.tipo === 'cliente' ? 2.2 : 0.95)) return false;
    const { x, y } = projetar(no, camera);
    return x >= 0 && y >= 0 && x <= vista.largura && y <= vista.altura;
  });
  rotulos.sort((a, b) => Number(b.tipo === 'segmento') - Number(a.tipo === 'segmento')
    || Number(b.tipo !== 'cliente') - Number(a.tipo !== 'cliente')
    || (b.quantidadeClientes ?? 0) - (a.quantidadeClientes ?? 0) || b.raio - a.raio);
  return desenharNomes(ctx, rotulos.slice(0, 130), camera, vista);
}

export function desenharRealce(canvas: HTMLCanvasElement, layout: LayoutGrafo, camera: Camera, vista: Vista, id: string | null) {
  const ctx = limpar(canvas, vista);
  const no = id ? layout.nos.get(id) : undefined;
  if (!ctx || !no) return;
  const ligacoes = layout.ligacoes.get(no.id) ?? [];
  desenharLinhas(ctx, ligacoes, camera, vista, true);
  desenharPontos(ctx, ligacoes.map(aresta => no.tipo === 'cliente' ? aresta.grupo : aresta.cliente), camera, vista, 1);
  const { x, y } = projetar(no, camera);
  ctx.beginPath();
  ctx.arc(x, y, raioVisivel(no, camera) + 4, 0, Math.PI * 2);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = cor(no.tipo, vista);
  ctx.stroke();
}
