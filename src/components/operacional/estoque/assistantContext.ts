import type { EstoqueRecord, GiroRecord } from '@/types/estoque';
import { parseStrictDate, type StockInsightProduct, type StockInsightMovement } from './assistantInsights.ts';

export type StockAssistantProduct = StockInsightProduct & Pick<EstoqueRecord,
  'empresa' | 'marca' | 'grupo' | 'cod_fornecedor' | 'classe_abc' | 'valor_estoque' | 'custo_medio'>;
export type StockAssistantMovement = StockInsightMovement & Pick<GiroRecord, 'empresa' | 'produto' | 'marca' | 'grupo' | 'valor_venda'>;

export function buildContext(estoque: StockAssistantProduct[], giro: StockAssistantMovement[], referenceDate = new Date()): string {
  const totalItens = estoque.length;
  const totalValor = estoque.reduce((s, r) => s + r.valor_estoque, 0);
  const totalQtd = estoque.reduce((s, r) => s + r.quantidade_estoque, 0);

  const now = referenceDate.getTime();
  const msPerDay = 86_400_000;
  const d7 = now - 7 * msPerDay;
  const d30 = now - 30 * msPerDay;
  const d60 = now - 60 * msPerDay;
  const d90 = now - 90 * msPerDay;
  const currentUtcDate = new Date(now);
  const currentCivilTimestamp = Date.UTC(currentUtcDate.getUTCFullYear(), currentUtcDate.getUTCMonth(), currentUtcDate.getUTCDate());
  const threeMonthStart = Date.UTC(currentUtcDate.getUTCFullYear(), currentUtcDate.getUTCMonth() - 3, 1);
  const validMovements = giro.flatMap((row) => {
    const parsedDate = parseStrictDate(row.data_movimento);
    if (!parsedDate || parsedDate.timestamp > now) return [];
    return [{ row, ...parsedDate }];
  });
  const diasSemVenda = (r: StockAssistantProduct): number | null => {
    if (!r.data_ultima_venda) return null;
    const timestamp = new Date(r.data_ultima_venda).getTime();
    if (!Number.isFinite(timestamp)) return null;
    return Math.max(0, Math.floor((now - timestamp) / msPerDay));
  };
  const isOverDays = (r: StockAssistantProduct, days: number) => {
    const age = diasSemVenda(r);
    return age !== null && age > days;
  };

  const semVenda90 = estoque.filter(r => isOverDays(r, 90)).length;
  const semVenda180 = estoque.filter(r => isOverDays(r, 180)).length;
  const dataVendaDesconhecida = estoque.filter(r => diasSemVenda(r) === null).length;

  // --- Agregação por Marca ---
  const brandMap = new Map<string, { count: number; valor: number; qtd: number; custoTotal: number; parados: number; ultimaVenda: string }>();
  estoque.forEach(r => {
    const e = brandMap.get(r.marca) || { count: 0, valor: 0, qtd: 0, custoTotal: 0, parados: 0, ultimaVenda: '' };
    e.count++; e.valor += r.valor_estoque; e.qtd += r.quantidade_estoque;
    e.custoTotal += r.custo_medio * r.quantidade_estoque;
    if (isOverDays(r, 90)) e.parados++;
    if (r.data_ultima_venda && r.data_ultima_venda > e.ultimaVenda) e.ultimaVenda = r.data_ultima_venda;
    brandMap.set(r.marca, e);
  });
  const allBrands = [...brandMap.entries()].sort((a, b) => b[1].valor - a[1].valor);

  // --- Agregação por Grupo ---
  const grupoMap = new Map<string, { count: number; valor: number; qtd: number; parados: number }>();
  estoque.forEach(r => {
    const e = grupoMap.get(r.grupo) || { count: 0, valor: 0, qtd: 0, parados: 0 };
    e.count++; e.valor += r.valor_estoque; e.qtd += r.quantidade_estoque;
    if (isOverDays(r, 90)) e.parados++;
    grupoMap.set(r.grupo, e);
  });
  const allGroups = [...grupoMap.entries()].sort((a, b) => b[1].valor - a[1].valor);

  // --- Agregação por Fornecedor ---
  const fornMap = new Map<string, { count: number; valor: number; qtd: number; parados: number }>();
  estoque.forEach(r => {
    const e = fornMap.get(r.cod_fornecedor) || { count: 0, valor: 0, qtd: 0, parados: 0 };
    e.count++; e.valor += r.valor_estoque; e.qtd += r.quantidade_estoque;
    if (isOverDays(r, 90)) e.parados++;
    fornMap.set(r.cod_fornecedor, e);
  });
  const allForn = [...fornMap.entries()].sort((a, b) => b[1].valor - a[1].valor);

  // --- Agregação por Empresa ---
  const empMap = new Map<string, { count: number; valor: number; qtd: number }>();
  estoque.forEach(r => {
    const e = empMap.get(r.empresa) || { count: 0, valor: 0, qtd: 0 };
    e.count++; e.valor += r.valor_estoque; e.qtd += r.quantidade_estoque;
    empMap.set(r.empresa, e);
  });

  // --- Curva ABC ---
  const abcDist = new Map<string, { count: number; valor: number }>();
  estoque.forEach(r => {
    const e = abcDist.get(r.classe_abc) || { count: 0, valor: 0 };
    e.count++; e.valor += r.valor_estoque;
    abcDist.set(r.classe_abc, e);
  });

  // --- Giro agregado por Marca ---
  const giroByMarca = new Map<string, { vendas: number; compras: number; transferencias_saida: number; transferencias_entrada: number }>();
  validMovements.forEach(({ row: r, timestamp }) => {
    if (timestamp < d90) return;
    const e = giroByMarca.get(r.marca) || { vendas: 0, compras: 0, transferencias_saida: 0, transferencias_entrada: 0 };
    e.vendas += r.saida_venda; e.compras += r.entrada_compra;
    e.transferencias_saida += r.saida_transferencia; e.transferencias_entrada += r.entrada_transferencia;
    giroByMarca.set(r.marca, e);
  });

  // --- Top 50 produtos por valor (Pareto) ---
  const top50Valor = [...estoque].sort((a, b) => b.valor_estoque - a.valor_estoque).slice(0, 50);

  // --- Top 50 produtos parados há mais tempo ---
  const top50Parados = estoque
    .filter(r => diasSemVenda(r) !== null)
    .sort((a, b) => (diasSemVenda(b) ?? 0) - (diasSemVenda(a) ?? 0))
    .slice(0, 50);

  // === NOVAS SEÇÕES: Análise de Vendas Recentes ===
  // 1) Vendas por período
  const v7 = { qty: 0, val: 0 }, v30 = { qty: 0, val: 0 }, v60 = { qty: 0, val: 0 }, v90 = { qty: 0, val: 0 };
  const salesRecords = validMovements.filter(({ row }) => row.saida_venda > 0);
  salesRecords.forEach(({ row: r, timestamp }) => {
    if (timestamp >= d90) { v90.qty += r.saida_venda; v90.val += r.valor_venda; }
    if (timestamp >= d60) { v60.qty += r.saida_venda; v60.val += r.valor_venda; }
    if (timestamp >= d30) { v30.qty += r.saida_venda; v30.val += r.valor_venda; }
    if (timestamp >= d7)  { v7.qty += r.saida_venda; v7.val += r.valor_venda; }
  });

  // 2) Top 30 produtos mais vendidos (90 dias)
  const prodSales90 = new Map<string, { codProduto: number; empresa: string; produto: string; marca: string; grupo: string; qty: number; val: number; lastDate: string }>();
  salesRecords.forEach(({ row: r, timestamp }) => {
    if (timestamp < d90) return;
    const key = `${r.cod_empresa_bi}:${r.cod_empresa}:${r.cod_produto}`;
    const e = prodSales90.get(key) || { codProduto: r.cod_produto, empresa: r.empresa, produto: r.produto, marca: r.marca, grupo: r.grupo, qty: 0, val: 0, lastDate: '' };
    e.qty += r.saida_venda; e.val += r.valor_venda;
    if (r.data_movimento > e.lastDate) e.lastDate = r.data_movimento;
    prodSales90.set(key, e);
  });
  const top30Vendidos = [...prodSales90.entries()]
    .sort((a, b) => b[1].qty - a[1].qty)
    .slice(0, 30);

  // 3) Evolucao mensal limitada a janela realmente carregada pela API.
  const monthlyEvo = new Map<string, { vendas_qty: number; vendas_val: number; compras_qty: number; compras_val: number }>();
  validMovements.forEach(({ row: r, civilTimestamp: movementCivilTimestamp, monthKey }) => {
    if (movementCivilTimestamp < threeMonthStart || movementCivilTimestamp > currentCivilTimestamp) return;
    const e = monthlyEvo.get(monthKey) || { vendas_qty: 0, vendas_val: 0, compras_qty: 0, compras_val: 0 };
    e.vendas_qty += r.saida_venda; e.vendas_val += r.valor_venda;
    e.compras_qty += r.entrada_compra;
    monthlyEvo.set(monthKey, e);
  });
  const sortedMonths = [...monthlyEvo.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  // 4) Vendas por grupo e marca (30 dias)
  const salesByGroup30 = new Map<string, { qty: number; val: number }>();
  const salesByMarca30 = new Map<string, { qty: number; val: number }>();
  salesRecords.forEach(({ row: r, timestamp }) => {
    if (timestamp < d30) return;
    const g = salesByGroup30.get(r.grupo) || { qty: 0, val: 0 };
    g.qty += r.saida_venda; g.val += r.valor_venda;
    salesByGroup30.set(r.grupo, g);
    const m = salesByMarca30.get(r.marca) || { qty: 0, val: 0 };
    m.qty += r.saida_venda; m.val += r.valor_venda;
    salesByMarca30.set(r.marca, m);
  });

  return `
RESUMO GERAL DO ESTOQUE:
- Total de itens cadastrados: ${totalItens}
- Quantidade total em estoque: ${totalQtd}
- Valor total em estoque: R$ ${totalValor.toFixed(2)}
- Itens sem venda >90 dias: ${semVenda90} (${(totalItens ? (semVenda90 / totalItens) * 100 : 0).toFixed(1)}%)
- Itens sem venda >180 dias: ${semVenda180} (${(totalItens ? (semVenda180 / totalItens) * 100 : 0).toFixed(1)}%)
- Itens com data de ultima venda desconhecida: ${dataVendaDesconhecida}

POR EMPRESA:
${[...empMap.entries()].map(([emp, d]) => `- ${emp}: ${d.count} itens, Qtd:${d.qtd}, R$ ${d.valor.toFixed(2)}`).join('\n')}

CURVA ABC:
${[...abcDist.entries()].sort().map(([abc, d]) => `- ${abc}: ${d.count} itens, R$ ${d.valor.toFixed(2)}`).join('\n')}

TODAS AS MARCAS (${allBrands.length}) - Marca|Itens|Qtd|Valor|CustoMedioPond|Parados>90d|UltVenda:
${allBrands.map(([m, d]) => `${m}|${d.count}|${d.qtd}|${d.valor.toFixed(0)}|${d.qtd > 0 ? (d.custoTotal/d.qtd).toFixed(2) : '0'}|${d.parados}|${d.ultimaVenda?.slice(0,10) || '-'}`).join('\n')}

TODOS OS GRUPOS (${allGroups.length}) - Grupo|Itens|Qtd|Valor|Parados>90d:
${allGroups.map(([g, d]) => `${g}|${d.count}|${d.qtd}|${d.valor.toFixed(0)}|${d.parados}`).join('\n')}

TODOS OS FORNECEDORES (${allForn.length}) - CodForn|Itens|Qtd|Valor|Parados>90d:
${allForn.map(([f, d]) => `${f}|${d.count}|${d.qtd}|${d.valor.toFixed(0)}|${d.parados}`).join('\n')}

GIRO POR MARCA (90 DIAS) - Marca|TotalVendas|TotalCompras|TransfSaida|TransfEntrada:
${[...giroByMarca.entries()].sort((a, b) => b[1].vendas - a[1].vendas).map(([m, d]) => `${m}|${d.vendas}|${d.compras}|${d.transferencias_saida}|${d.transferencias_entrada}`).join('\n')}

VENDAS POR PERÍODO:
- Últimos 7 dias: ${v7.qty} unidades, R$ ${v7.val.toFixed(2)}
- Últimos 30 dias: ${v30.qty} unidades, R$ ${v30.val.toFixed(2)}
- Últimos 60 dias: ${v60.qty} unidades, R$ ${v60.val.toFixed(2)}
- Últimos 90 dias: ${v90.qty} unidades, R$ ${v90.val.toFixed(2)}

TOP 30 PRODUTOS MAIS VENDIDOS (90 DIAS) - Empresa|Cod|Produto|Marca|Grupo|QtdVendida|ValorVendido|UltMovimento:
${top30Vendidos.map(([, d]) => `${d.empresa}|${d.codProduto}|${d.produto.slice(0,40)}|${d.marca}|${d.grupo}|${d.qty}|${d.val.toFixed(0)}|${d.lastDate.slice(0,10)}`).join('\n')}

EVOLUÇÃO MENSAL (${sortedMonths.length} MESES) - Mês|VendasQtd|VendasValor|ComprasQtd:
${sortedMonths.map(([m, d]) => `${m}|${d.vendas_qty}|${d.vendas_val.toFixed(0)}|${d.compras_qty}`).join('\n')}

VENDAS POR GRUPO (30 DIAS) - Grupo|QtdVendida|ValorVendido:
${[...salesByGroup30.entries()].sort((a, b) => b[1].val - a[1].val).map(([g, d]) => `${g}|${d.qty}|${d.val.toFixed(0)}`).join('\n')}

VENDAS POR MARCA (30 DIAS) - Marca|QtdVendida|ValorVendido:
${[...salesByMarca30.entries()].sort((a, b) => b[1].val - a[1].val).map(([m, d]) => `${m}|${d.qty}|${d.val.toFixed(0)}`).join('\n')}

TOP 50 PRODUTOS POR VALOR - Cod|Produto|Marca|Grupo|Qtd|Valor|CustoMedio|ABC|UltVenda|Fornecedor:
${top50Valor.map(r => `${r.cod_produto}|${r.produto.slice(0,40)}|${r.marca}|${r.grupo}|${r.quantidade_estoque}|${r.valor_estoque.toFixed(0)}|${r.custo_medio.toFixed(2)}|${r.classe_abc}|${r.data_ultima_venda?.slice(0,10)||'-'}|${r.cod_fornecedor}`).join('\n')}

TOP 50 PRODUTOS PARADOS (SEM VENDA HÁ MAIS TEMPO) - Cod|Produto|Marca|Grupo|Qtd|Valor|DiasParado|UltVenda|Fornecedor:
${top50Parados.map(r => `${r.cod_produto}|${r.produto.slice(0,40)}|${r.marca}|${r.grupo}|${r.quantidade_estoque}|${r.valor_estoque.toFixed(0)}|${diasSemVenda(r) ?? 'desconhecido'}|${r.data_ultima_venda?.slice(0,10)||'-'}|${r.cod_fornecedor}`).join('\n')}
  `.trim();
}
