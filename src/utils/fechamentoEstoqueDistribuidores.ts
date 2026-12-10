export interface FechamentoEstoqueDistribuidores {
  data: string;
  valor: number;
}

export function fechamentoDoMesAnterior(mes: string | undefined): string | undefined {
  if (!mes) return undefined;
  const [ano, numeroMes] = mes.split('-').map(Number);
  return new Date(Date.UTC(ano, numeroMes - 1, 0)).toISOString().slice(0, 10);
}

export function estoqueNoFechamento(
  rows: readonly { mes: string; valor_estoque: number | null }[] | undefined,
  fechamento: string | undefined,
): number | null | undefined {
  const mes = fechamento?.slice(0, 7);
  const valores = rows?.filter((row) => row.mes === mes).map((row) => row.valor_estoque);
  if (!valores?.length) return undefined;
  if (valores.some((valor) => valor === null || !Number.isFinite(valor))) return null;
  return valores.reduce<number>((soma, valor) => soma + Number(valor), 0);
}
