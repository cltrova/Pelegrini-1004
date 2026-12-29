import { getDiasUteisDecorridos, type ComercialFilters } from '@/types/comercial';
import { getFeriadosComerciaisMeta } from '@/utils/feriadosComerciais';
import { periodoMensalSaoPaulo } from '@/utils/periodoMensalSaoPaulo';

export interface ResumoMetaRsys {
  data: string;
  objetivoMensal: number;
  objetivoDiario: number;
  objetivoAteHoje: number;
  faturadoAteHoje: number;
  diasUteisRestantes?: number;
}

export function recorteResumoMetaRsys(empresa: string, filtros: ComercialFilters | undefined, agora = new Date()) {
  const periodo = filtros?.periodo;
  if (!periodo || filtros?.cliente || filtros?.uf || filtros?.incluirTodasFiliais1004
      || (filtros?.tipo && filtros.tipo !== 'todos') || filtros?.status === 'pendente') return null;

  const hoje = periodoMensalSaoPaulo(agora).fim;
  const inicio = periodo.inicio;
  const fim = periodo.fim < hoje ? periodo.fim : hoje;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inicio) || !/^\d{4}-\d{2}-\d{2}$/.test(fim)
      || inicio > fim || inicio.slice(0, 7) !== fim.slice(0, 7)) return null;

  const [ano, mes, diaFinal] = fim.split('-').map(Number);
  const mesBaseZero = mes - 1;
  const feriados = getFeriadosComerciaisMeta(empresa, ano, mesBaseZero);
  const ateOFim = getDiasUteisDecorridos(ano, mesBaseZero, diaFinal, feriados);
  const ateAntesDoInicio = getDiasUteisDecorridos(ano, mesBaseZero, Number(inicio.slice(8)) - 1, feriados);
  return { inicio, fim, diasUteis: ateOFim - ateAntesDoInicio };
}

function chaveVendedor(valor: unknown) {
  return String(valor ?? '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/^0+(?=\d+$)/, '');
}

const campos = [
  ['objetivoMensal', 'ObjetivoMensal'],
  ['objetivoDiario', 'ObjetivoDiario'],
  ['objetivoAteHoje', 'ObjetivoAteHoje'],
  ['faturadoAteHoje', 'FaturadoAteHoje'],
] as const;

export function totalizarResumoMetaRsys(
  linhas: { codigo: string; nome: string; raw: Record<string, unknown> }[],
  empresa: string,
  data: string,
  vendedores?: (string | number)[],
): ResumoMetaRsys | null {
  const selecionados = new Set((vendedores ?? []).map(chaveVendedor).filter(Boolean));
  const resultado: ResumoMetaRsys = { data, objetivoMensal: 0, objetivoDiario: 0, objetivoAteHoje: 0, faturadoAteHoje: 0 };
  const chaves = new Set<string>();
  const diasRestantes = new Set<number>();
  for (const { codigo, nome, raw } of linhas) {
    if (!/^\d+$/.test(codigo) || Number(codigo) <= 0) continue;
    if (selecionados.size && !selecionados.has(chaveVendedor(codigo)) && !selecionados.has(chaveVendedor(nome))) continue;
    if (String(raw.CodEmpresa_bi) !== empresa) return null;

    const chave = [raw.CodEmpresa, raw.CodMeta, chaveVendedor(codigo)].join(':');
    if (chaves.has(chave)) return null;
    chaves.add(chave);
    for (const [destino, campo] of campos) {
      const valor = raw[campo];
      if ((typeof valor !== 'string' && typeof valor !== 'number') || String(valor).trim() === ''
          || !Number.isFinite(Number(valor))) return null;
      resultado[destino] += Number(valor);
    }
    const { DiasUteisMes, DiasUteisAteHoje } = raw;
    const diasMes = Number(DiasUteisMes ?? NaN);
    const diasDecorridos = Number(DiasUteisAteHoje ?? NaN);
    diasRestantes.add(Number.isInteger(diasMes) && Number.isInteger(diasDecorridos)
      && diasMes >= diasDecorridos && diasDecorridos >= 0 ? diasMes - diasDecorridos : NaN);
  }
  const [saldoDeDias] = diasRestantes;
  if (diasRestantes.size === 1 && Number.isFinite(saldoDeDias)) resultado.diasUteisRestantes = saldoDeDias;
  return chaves.size ? resultado : null;
}
