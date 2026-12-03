import {
  buildContext, type StockAssistantMovement, type StockAssistantProduct,
} from '../../src/components/operacional/estoque/assistantContext.ts';
import { buildStockActionInsights } from '../../src/components/operacional/estoque/assistantInsights.ts';

const SOURCE_TTL_MS = 60_000;
const CACHE_TTL_MS = 15_000;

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

async function carregar(porta: number, token: string, empresa: string) {
  const busca = new URLSearchParams({ cod_empresa_bi: empresa });
  const resposta = await fetch(`http://127.0.0.1:${porta}/interno/relatorios/estoque-assistente?${busca}`, {
    headers: { Authorization: `Bearer ${token}`, 'Accept-Encoding': 'gzip' },
    signal: AbortSignal.timeout(5_000),
  });
  const origem = resposta.headers.get('X-Data-As-Of') ?? '';
  const versao = resposta.headers.get('X-Data-Version') ?? '';
  if (!resposta.ok || !vigente(origem) || !versao) {
    await resposta.body?.cancel();
    throw new Error('Dados do Assistente indisponíveis');
  }
  const { estoque, giro } = normalizar(await resposta.json() as Fonte, Number(empresa));
  const agora = new Date();
  return {
    origem, versao, contexto: buildContext(estoque, giro, agora),
    insights: buildStockActionInsights(estoque, giro, agora),
  };
}

export function criarFonteAssistenteEstoque(porta: number, token: string) {
  type Preparado = Awaited<ReturnType<typeof carregar>>;
  const cache = new Map<string, { resultado: Preparado; expira: number }>();
  const consultas = new Map<string, Promise<Preparado>>();

  return async (empresa: string) => {
    const existente = cache.get(empresa);
    if (existente && existente.expira > Date.now() && vigente(existente.resultado.origem)) {
      return existente.resultado;
    }
    const emAndamento = consultas.get(empresa);
    if (emAndamento) return emAndamento;
    const consulta = carregar(porta, token, empresa).then(resultado => {
      if (!vigente(resultado.origem)) throw new Error('Dados do Assistente vencidos');
      cache.set(empresa, { resultado, expira: Date.now() + CACHE_TTL_MS });
      return resultado;
    }).finally(() => consultas.delete(empresa));
    consultas.set(empresa, consulta);
    return consulta;
  };
}
