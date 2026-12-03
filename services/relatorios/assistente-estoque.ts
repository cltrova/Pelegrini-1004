import { get, type IncomingMessage } from 'node:http';
import { gunzipSync } from 'node:zlib';
import {
  buildContext, type StockAssistantMovement, type StockAssistantProduct,
} from '../../src/components/operacional/estoque/assistantContext.ts';
import { buildStockActionInsights, type StockActionInsight } from '../../src/components/operacional/estoque/assistantInsights.ts';

const SOURCE_TTL_MS = 60_000;
const CACHE_TTL_MS = 15_000;
const dataCivil = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' });

type EstoqueLinha = [filial: number, codigo: number, nomeFilial: string, produto: string, marca: string, grupo: string,
  fornecedor: string, abc: string, quantidade: number, valor: number, custo: number, venda: string | null,
  compra: string | null, movimento: string | null];
type GiroLinha = [filial: number, codigo: number, dia: string, vendas: number, valor: number, compras: number,
  devolucoes: number, transferencias: number];
type Fonte = { estoque: EstoqueLinha[]; giro: GiroLinha[] };

function normalizar(fonte: Fonte, empresa: number) {
  const estoque: StockAssistantProduct[] = fonte.estoque.map(
    ([filial, codigo, nomeFilial, produto, marca, grupo, fornecedor, abc, quantidade, valor, custo, venda, compra, movimento]) => ({
      cod_empresa_bi: empresa, cod_empresa: filial, cod_produto: codigo, empresa: nomeFilial, produto, marca, grupo,
      cod_fornecedor: fornecedor, classe_abc: abc, quantidade_estoque: quantidade, valor_estoque: valor,
      custo_medio: custo, data_ultima_venda: venda, data_ultima_compra: compra, data_ultima_movimentacao: movimento,
      tipo_relatorio: 'FILIAL SEPARADA',
    }));
  const produtos = new Map(estoque.map(produto => [`${produto.cod_empresa}:${produto.cod_produto}`, produto]));
  const giro: StockAssistantMovement[] = fonte.giro.map(([filial, codigo, dia, vendas, valor, compras, devolucoes, transferencias]) => {
    const atual = produtos.get(`${filial}:${codigo}`);
    if (!atual) throw new Error('Movimento sem produto no catálogo preparado');
    return {
      cod_empresa_bi: empresa, cod_empresa: filial, cod_produto: codigo,
      empresa: atual.empresa, produto: atual.produto, marca: atual.marca, grupo: atual.grupo,
      data_movimento: dia, saida_venda: vendas, valor_venda: valor, entrada_compra: compras,
      entrada_devolucao: devolucoes, entrada_transferencia: transferencias, saida_transferencia: 0, saida_devolucao: 0,
    };
  });
  return { estoque, giro };
}

function vigente(origem: string) {
  const idade = Date.now() - Date.parse(origem);
  return idade >= 0 && idade < SOURCE_TTL_MS;
}

type Preparado = { origem: string; versao: string; dia: string; contexto: string; insights: StockActionInsight[] };

async function carregar(porta: number, token: string, empresa: string, anterior?: Preparado): Promise<Preparado> {
  const busca = new URLSearchParams({ cod_empresa_bi: empresa });
  const resposta = await new Promise<IncomingMessage>((resolve, reject) => {
    const consulta = get(`http://127.0.0.1:${porta}/interno/relatorios/estoque-assistente?${busca}`, {
      headers: { Authorization: `Bearer ${token}`, 'Accept-Encoding': 'gzip', Connection: 'close' },
      signal: AbortSignal.timeout(7_000),
    }, resolve);
    consulta.on('error', reject);
  });
  const origem = String(resposta.headers['x-data-as-of'] ?? '');
  const versao = String(resposta.headers['x-data-version'] ?? '');
  if (resposta.statusCode !== 200 || !vigente(origem) || !versao) {
    resposta.resume();
    throw new Error('Dados do Assistente indisponíveis');
  }
  const dia = dataCivil.format(new Date());
  if (anterior?.versao === versao && anterior.dia === dia) {
    for await (const _ of resposta) { /* Descarta o corpo de uma versão já calculada. */ }
    return { ...anterior, origem };
  }
  const gzip = resposta.headers['content-encoding'] === 'gzip';
  const limite = (gzip ? 12 : 64) * 1024 * 1024;
  const partes: Buffer[] = [];
  let tamanho = 0;
  for await (const parte of resposta) {
    tamanho += parte.length;
    if (tamanho > limite) throw new Error('A resposta do Assistente excedeu o limite');
    partes.push(parte);
  }
  const recebido = Buffer.concat(partes, tamanho);
  const corpo = gzip ? gunzipSync(recebido, { maxOutputLength: 64 * 1024 * 1024 }) : recebido;
  const { estoque, giro } = normalizar(JSON.parse(corpo.toString('utf8')) as Fonte, Number(empresa));
  const agora = new Date();
  return {
    origem, versao, dia, contexto: buildContext(estoque, giro, agora),
    insights: buildStockActionInsights(estoque, giro, agora),
  };
}

export function criarFonteAssistenteEstoque(porta: number, token: string) {
  const cache = new Map<string, { resultado: Preparado; expira: number }>();
  const consultas = new Map<string, Promise<Preparado>>();
  let fila: Promise<void> = Promise.resolve();

  return async (empresa: string, renovar = false) => {
    const existente = cache.get(empresa);
    if (!renovar && existente && existente.expira > Date.now() && existente.resultado.dia === dataCivil.format(new Date()) && vigente(existente.resultado.origem)) {
      return existente.resultado;
    }
    const emAndamento = consultas.get(empresa);
    if (emAndamento) return emAndamento;
    const consulta = fila.then(() => carregar(porta, token, empresa, existente?.resultado)).then(resultado => {
      if (!vigente(resultado.origem)) throw new Error('Dados do Assistente vencidos');
      cache.set(empresa, { resultado, expira: Date.now() + CACHE_TTL_MS });
      return resultado;
    }).finally(() => consultas.delete(empresa));
    fila = consulta.then(() => {}, () => {});
    consultas.set(empresa, consulta);
    return consulta;
  };
}
