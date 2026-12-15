import { z } from 'zod';

const id = z.string().min(1);
const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const valor = z.number().int().safe();
const cliente = z.object({
  id, codigo: z.string(), nome: z.string(), razaoSocial: z.string().optional(),
  ultimaCompra: data, faturamentoCentavos: valor,
});
const grupo = z.object({
  id, tipo: z.enum(['segmento', 'cidade', 'marca']), nome: z.string(),
  quantidadeClientes: z.number().int().nonnegative(), faturamentoCentavos: valor,
});
const conexao = z.object({ clienteId: id, grupoId: id, faturamentoCentavos: valor });

export const respostaGrafo = z.object({
  empresa: z.enum(['1004', '10041']),
  periodo: z.object({ inicio: data, fim: data }),
  clientes: z.array(cliente), grupos: z.array(grupo), conexoes: z.array(conexao),
});

export type DadosGrafo = z.infer<typeof respostaGrafo>;
export type TipoNo = 'cliente' | z.infer<typeof grupo>['tipo'];
export type Ponto = { x: number; y: number };
export type No = Ponto & { id: string; nome: string; tipo: TipoNo; raio: number; quantidadeClientes?: number };
export type Aresta = { cliente: No; grupo: No };

export const categorias = {
  cliente: { nome: 'Clientes', cor: '#81ACFF', clara: '#2854AE' },
  segmento: { nome: 'Segmentos', cor: '#F3BE64', clara: '#8F4B07' },
  cidade: { nome: 'Cidades', cor: '#53DEBF', clara: '#00745F' },
  marca: { nome: 'Marcas', cor: '#CA9EF5', clara: '#7945A3' },
} satisfies Record<TipoNo, { nome: string; cor: string; clara: string }>;

const anguloDourado = Math.PI * (3 - Math.sqrt(5));
const celula = 64;
const compararCodigos = new Intl.Collator('pt-BR', { numeric: true }).compare;
const chave = (x: number, y: number) => `${Math.floor(x / celula)}:${Math.floor(y / celula)}`;

export function textoBusca(texto: string) {
  return texto.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
}

export function montarLayout(dados: DadosGrafo) {
  const nos = new Map<string, No>();
  const grade = new Map<string, No[]>();
  const arestas: Aresta[] = [];
  const ligacoes = new Map<string, Aresta[]>();
  const vizinhos = new Map<string, Set<string>>();
  const porGrupo = new Map<string, string[]>();
  for (const { clienteId, grupoId } of dados.conexoes) {
    const lista = porGrupo.get(grupoId) ?? [];
    lista.push(clienteId);
    porGrupo.set(grupoId, lista);
  }

  const maiorValor = dados.grupos.reduce((maximo, g) => Math.max(maximo, g.faturamentoCentavos), 1);
  const raio = (valor: number) => 6 + 17 * Math.sqrt(Math.max(0, valor) / maiorValor);
  function inserir(no: No) {
    nos.set(no.id, no);
    const indice = chave(no.x, no.y);
    const lista = grade.get(indice) ?? [];
    lista.push(no);
    grade.set(indice, lista);
  }
  function naJanela(xMin: number, yMin: number, xMax: number, yMax: number) {
    const candidatos: No[] = [];
    for (let linha = Math.floor(yMin / celula); linha <= Math.floor(yMax / celula); linha++) {
      for (let coluna = Math.floor(xMin / celula); coluna <= Math.floor(xMax / celula); coluna++) {
        const lista = grade.get(`${coluna}:${linha}`);
        if (lista) candidatos.push(...lista);
      }
    }
    return candidatos;
  }
  function naArea(x: number, y: number, alcance: number) {
    return naJanela(x - alcance, y - alcance, x + alcance, y + alcance);
  }

  const clientes = new Map(dados.clientes.map(item => [item.id, item]));
  const ordem = [...dados.grupos].sort((a, b) =>
    b.quantidadeClientes - a.quantidadeClientes || a.nome.localeCompare(b.nome, 'pt-BR'));
  const circulos: (Ponto & { id: string; raio: number })[] = [];
  for (const grupo of ordem.filter(item => item.tipo === 'segmento')) {
    const ids = [...(porGrupo.get(grupo.id) ?? [])].sort(compararCodigos);
    const raioNo = raio(grupo.faturamentoCentavos);
    const raioCirculo = raioNo + 22 + 7 * Math.sqrt(ids.length);
    let ponto = { x: 0, y: 0 };
    for (let passo = 1; circulos.some(c => Math.hypot(c.x - ponto.x, c.y - ponto.y) < c.raio + raioCirculo + 25); passo++) {
      const distancia = 25 * Math.sqrt(passo);
      ponto = { x: distancia * Math.cos(passo * anguloDourado), y: distancia * Math.sin(passo * anguloDourado) };
    }
    circulos.push({ id: grupo.id, ...ponto, raio: raioCirculo });
    inserir({ id: grupo.id, nome: grupo.nome, tipo: grupo.tipo, ...ponto, raio: raioNo, quantidadeClientes: ids.length });
    ids.forEach((idCliente, i) => {
      const item = clientes.get(idCliente);
      if (!item) return;
      const distancia = raioNo + 14 + 7 * Math.sqrt(i);
      inserir({ id: item.id, nome: item.nome, tipo: 'cliente', raio: 2.1,
        x: ponto.x + distancia * Math.cos(i * anguloDourado),
        y: ponto.y + distancia * Math.sin(i * anguloDourado) });
    });
  }

  for (const grupo of ordem.filter(item => item.tipo !== 'segmento')) {
    const pontos = (porGrupo.get(grupo.id) ?? []).flatMap(idCliente => {
      const item = nos.get(idCliente);
      return item ? [item] : [];
    });
    if (!pontos.length) continue;
    const soma = pontos.reduce((total, item) => ({ x: total.x + item.x, y: total.y + item.y }), { x: 0, y: 0 });
    const centro = { x: soma.x / pontos.length, y: soma.y / pontos.length };
    const r = raio(grupo.faturamentoCentavos);
    let ponto = centro;
    for (let passo = 1; naArea(ponto.x, ponto.y, r + 30).some(item =>
      Math.hypot(item.x - ponto.x, item.y - ponto.y) < item.raio + r + (item.tipo === 'cliente' ? 1 : 7)); passo++) {
      const distancia = 11 * Math.sqrt(passo);
      ponto = { x: centro.x + distancia * Math.cos(passo * anguloDourado),
        y: centro.y + distancia * Math.sin(passo * anguloDourado) };
    }
    inserir({ id: grupo.id, nome: grupo.nome, tipo: grupo.tipo, ...ponto, raio: r, quantidadeClientes: pontos.length });
  }

  for (const { clienteId, grupoId } of dados.conexoes) {
    const clienteNo = nos.get(clienteId);
    const grupoNo = nos.get(grupoId);
    if (!clienteNo || !grupoNo) continue;
    const aresta = { cliente: clienteNo, grupo: grupoNo };
    arestas.push(aresta);
    for (const [a, b] of [[clienteId, grupoId], [grupoId, clienteId]]) {
      const linhas = ligacoes.get(a) ?? [];
      linhas.push(aresta);
      ligacoes.set(a, linhas);
      const ids = vizinhos.get(a) ?? new Set<string>();
      ids.add(b);
      vizinhos.set(a, ids);
    }
  }

  const limites = { xMin: -1, xMax: 1, yMin: -1, yMax: 1 };
  for (const { x, y, raio: r } of nos.values()) {
    limites.xMin = Math.min(limites.xMin, x - r);
    limites.xMax = Math.max(limites.xMax, x + r);
    limites.yMin = Math.min(limites.yMin, y - r);
    limites.yMax = Math.max(limites.yMax, y + r);
  }
  return { nos, arestas, ligacoes, vizinhos, limites, circulos, naArea, naJanela, totalClientes: clientes.size };
}

export type LayoutGrafo = ReturnType<typeof montarLayout>;
