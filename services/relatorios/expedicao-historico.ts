import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';

type Pedido = {
  codigo: number; cliente: string; vendedor: string; ocorrencia: string | null; urgente: boolean;
  entrega: string | null; movimento: string; faturamento: string | null; nota: string | null;
  etapa: string; itens: [number, number][]; transportadora: boolean; responsavel: string | null;
};
type Consulta = { inicio: string; fim: string; detalhe?: string; busca: string; pagina: number };
type Acumulado = { pedidos: number; produtos: Set<number>; unidades: number };
type Fila = { faturados_desde: string; pedidos: Pedido[] };
type ResumoArquivo = {
  origem: 'chevrolet-expedicao-v1';
  primeiraData: string;
  ultimoMes: string;
  grupos: [string, { pedidos: number; produtos: number[]; unidades: number }][];
  anos: [string, number][];
};

function* lerFila(fila: Fila, inicio: string, fim: string) {
  for (const pedido of fila.pedidos) {
    const dia = (pedido.faturamento ?? pedido.movimento)?.slice(0, 10);
    if (dia && dia >= inicio && dia <= fim) yield pedido;
  }
}

const etapas = ['a_separar', 'separando', 'separado', 'conferido', 'faturado', 'ocorrencias'];
const normalizar = (value: string) => value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();

function* ler(fila: Fila, inicio: string, fim: string) {
  if (inicio < fila.faturados_desde) {
    const arquivo = new DatabaseSync(workerData.historico, { readOnly: true, timeout: 2000 });
    try {
      const ultimoDia = new Date(Date.parse(fila.faturados_desde) - 86_400_000).toISOString().slice(0, 10);
      const fimHistorico = fim < ultimoDia ? fim : ultimoDia;
      const cobertura = arquivo.prepare('SELECT MIN(mes) inicio, MAX(mes) fim, COUNT(*) total FROM meses').get() as
        { inicio: string | null; fim: string | null; total: number };
      if (!cobertura.inicio || !cobertura.fim || cobertura.fim < fimHistorico.slice(0, 7) + '-01') {
        throw new Error('O período histórico está sendo atualizado');
      }
      const totalEsperado = (Number(cobertura.fim.slice(0, 4)) - Number(cobertura.inicio.slice(0, 4))) * 12
        + Number(cobertura.fim.slice(5, 7)) - Number(cobertura.inicio.slice(5, 7)) + 1;
      const solicitado = inicio.slice(0, 7) + '-01';
      if (cobertura.total !== totalEsperado || (solicitado < cobertura.inicio && !arquivo.prepare(
        "SELECT 1 FROM sqlite_master WHERE name='cobertura_completa'").get())) {
        throw new Error('Há meses pendentes de importação');
      }
      for (const linha of arquivo.prepare('SELECT dados FROM faturados WHERE dia BETWEEN ? AND ?').iterate(inicio, fimHistorico)) {
        yield JSON.parse(String(linha.dados)) as Pedido;
      }
    } finally {
      arquivo.close();
    }
  }
  yield* lerFila(fila, inicio, fim);
}

function grupos(pedido: Pedido) {
  const ids = ['pedidos', pedido.etapa];
  if (pedido.itens.length) ids.push('sku', 'unidades');
  if (['separado', 'conferido', 'faturado'].includes(pedido.etapa)) ids.push('separados');
  if (pedido.faturamento) ids.push(pedido.transportadora ? 'com_transportadora' : 'sem_transportadora');
  if (pedido.responsavel) ids.push('equipe:' + pedido.responsavel);
  return ids;
}

function acumular(pedido: Pedido, acumulados: Map<string, Acumulado>, movimentos: Map<string, number>,
  prefixo: number, ids = grupos(pedido)) {
  for (const id of ids) {
    if (id === 'sku' || id === 'unidades') continue;
    let item = acumulados.get(id);
    if (!item) {
      item = { pedidos: 0, produtos: new Set(), unidades: 0 };
      acumulados.set(id, item);
    }
    item.pedidos++;
    for (const [produto, quantidade] of pedido.itens) {
      item.produtos.add(produto);
      item.unidades += quantidade;
    }
  }
  if (pedido.faturamento) {
    const chave = pedido.faturamento.slice(0, prefixo);
    movimentos.set(chave, (movimentos.get(chave) ?? 0) + 1);
  }
}

function resumoCompativel(caminho: string, fila: Fila, inicio: string, fim: string) {
  try {
    const resumo: ResumoArquivo = JSON.parse(readFileSync(caminho + '.resumo.json', 'utf8'));
    const ultimoDia = new Date(Date.parse(fila.faturados_desde) - 86_400_000).toISOString().slice(0, 10);
    if (resumo.origem === 'chevrolet-expedicao-v1' && resumo.ultimoMes === ultimoDia.slice(0, 7) + '-01'
        && inicio <= resumo.primeiraData && fim >= ultimoDia) return resumo;
  } catch {
    return undefined;
  }
}

function prepararResumo(caminho: string) {
  const arquivo = new DatabaseSync(caminho, { readOnly: true, timeout: 2000 });
  const destino = caminho + '.resumo.json';
  const temporario = destino + '.' + process.pid + '.tmp';
  try {
    arquivo.exec('BEGIN');
    if (!arquivo.prepare("SELECT 1 FROM sqlite_master WHERE name='cobertura_completa'").get()) {
      throw new Error('O histórico ainda não foi concluído');
    }
    const { inicio, fim, total } = arquivo.prepare('SELECT MIN(mes) inicio, MAX(mes) fim, COUNT(*) total FROM meses').get() as
      { inicio: string; fim: string; total: number };
    const meses = (Number(fim.slice(0, 4)) - Number(inicio.slice(0, 4))) * 12
      + Number(fim.slice(5, 7)) - Number(inicio.slice(5, 7)) + 1;
    if (total !== meses) throw new Error('Há meses pendentes de importação');
    const primeiraData = String(arquivo.prepare('SELECT MIN(dia) dia FROM faturados').get()?.dia);
    try {
      const atual: ResumoArquivo = JSON.parse(readFileSync(destino, 'utf8'));
      if (atual.origem === 'chevrolet-expedicao-v1' && atual.ultimoMes === fim && atual.primeiraData === primeiraData) return;
    } catch {
      // O resumo será preparado na primeira execução.
    }
    const acumulados = new Map<string, Acumulado>();
    const anos = new Map<string, number>();
    for (const linha of arquivo.prepare('SELECT dados FROM faturados').iterate()) {
      acumular(JSON.parse(String(linha.dados)) as Pedido, acumulados, anos, 4);
    }
    const resumo: ResumoArquivo = {
      origem: 'chevrolet-expedicao-v1', primeiraData, ultimoMes: fim, anos: [...anos],
      grupos: [...acumulados].map(([id, item]) => [id, { ...item, produtos: [...item.produtos] }]),
    };
    writeFileSync(temporario, JSON.stringify(resumo), { mode: 0o600 });
    renameSync(temporario, destino);
    console.log('Expedição Chevrolet: resumo pronto', inicio, fim, acumulados.get('faturado')?.pedidos);
  } finally {
    arquivo.close();
    rmSync(temporario, { force: true });
  }
}

function consulta(fila: Fila, { inicio, fim, detalhe, busca, pagina }: Consulta) {
  const amplitude = (Date.parse(fim) - Date.parse(inicio)) / 86_400_000;
  const granularidade = amplitude > 62 ? (amplitude > 365 * 5 ? 'ano' : 'mes') : 'dia';
  const prefixo = granularidade === 'ano' ? 4 : granularidade === 'mes' ? 7 : 10;
  const resumo = workerData.resumoPreparado && !detalhe && granularidade === 'ano' && inicio < fila.faturados_desde
    ? resumoCompativel(workerData.historico, fila, inicio, fim) : undefined;
  const acumulados = new Map<string, Acumulado>(resumo?.grupos.map(([id, item]) =>
    [id, { ...item, produtos: new Set(item.produtos) }]));
  const movimentos = new Map<string, number>(resumo?.anos);
  const parteSerie = detalhe?.startsWith('serie:') ? detalhe.slice(6) : '';
  let inicioLeitura = inicio;
  let fimLeitura = fim;
  if (/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(parteSerie)) {
    const primeiroDia = parteSerie.length === 4 ? parteSerie + '-01-01'
      : parteSerie.length === 7 ? parteSerie + '-01' : parteSerie;
    const ultimoDia = parteSerie.length === 4 ? parteSerie + '-12-31'
      : parteSerie.length === 7 ? parteSerie + '-31' : parteSerie;
    if (primeiroDia > inicioLeitura) inicioLeitura = primeiroDia;
    if (ultimoDia < fimLeitura) fimLeitura = ultimoDia;
    if (inicioLeitura > fimLeitura) return { total: 0, pedidos: [] };
  }
  let total = 0;
  const recorte: Omit<Pedido, 'itens'>[] = [];
  const pedidos = resumo ? lerFila(fila, inicioLeitura, fimLeitura) : ler(fila, inicioLeitura, fimLeitura);
  for (const pedido of pedidos) {
    const ids = grupos(pedido);
    if (detalhe) {
      const fechado = pedido.faturamento?.startsWith(detalhe.slice(6));
      if (!(detalhe.startsWith('serie:') ? fechado : ids.includes(detalhe))) continue;
      if (busca && !normalizar(`${pedido.codigo} ${pedido.cliente} ${pedido.vendedor} ${pedido.nota ?? ''}`).includes(busca)) continue;
      total++;
      const { itens, ...linha } = pedido;
      recorte.push(linha);
      continue;
    }
    acumular(pedido, acumulados, movimentos, prefixo, ids);
  }
  if (detalhe) {
    recorte.sort((a, b) => Number(b.urgente) - Number(a.urgente) || b.codigo - a.codigo);
    return { total, pedidos: recorte.slice((pagina - 1) * 25, pagina * 25) };
  }
  const hoje = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  let serieInicio = inicio;
  if (inicio === fim && fim === hoje) {
    serieInicio = new Date(Date.parse(fim) - 6 * 86_400_000).toISOString().slice(0, 10);
    if (serieInicio < fila.faturados_desde) serieInicio = fila.faturados_desde;
    for (const pedido of fila.pedidos) {
      const dia = pedido.faturamento?.slice(0, 10);
      if (dia && dia < inicio && dia >= serieInicio) movimentos.set(dia, (movimentos.get(dia) ?? 0) + 1);
    }
  }
  const metricas = Object.fromEntries([...acumulados].map(([id, item]) =>
    [id, { pedidos: item.pedidos, sku: item.produtos.size, unidades: item.unidades }]));
  const tv = inicio === hoje && fim === hoje ? {
    fila: Object.fromEntries(etapas.filter(etapa => etapa !== 'faturado').map(etapa =>
      [etapa, fila.pedidos.filter(pedido => pedido.etapa === etapa).length])),
    urgentes: fila.pedidos.filter(pedido => !pedido.faturamento && pedido.urgente).length,
    vencidos: fila.pedidos.filter(pedido => !pedido.faturamento && pedido.entrega && pedido.entrega.slice(0, 10) < hoje).length,
    faturadosMes: fila.pedidos.filter(pedido => pedido.faturamento?.startsWith(hoje.slice(0, 7))).length,
  } : undefined;
  return { metricas, etapas, movimentos: Object.fromEntries(movimentos), granularidade, serieInicio, tv };
}

if (parentPort) {
  try {
    parentPort.postMessage({ resultado: consulta(workerData.fila, workerData.consulta) });
  } catch (erro) {
    parentPort.postMessage({ erro: String(erro) });
  }
} else {
  prepararResumo(process.argv[2]);
}
