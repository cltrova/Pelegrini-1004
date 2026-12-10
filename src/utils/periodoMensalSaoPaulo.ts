const dataEmSaoPaulo = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' });

export function periodoMensalSaoPaulo(agora = new Date()) {
  const fim = dataEmSaoPaulo.format(agora);
  const inicio = `${fim.slice(0, 7)}-01`;
  const [ano, mes] = inicio.split('-').map(Number);
  const fechamentoAnterior = new Date(Date.UTC(ano, mes - 1, 0)).toISOString().slice(0, 10);
  return { inicio, fim, fechamentoAnterior };
}

export function diaSeguinteIso(data: string): string {
  const dia = new Date(`${data}T00:00:00Z`);
  if (Number.isNaN(dia.getTime())) return data;
  dia.setUTCDate(dia.getUTCDate() + 1);
  return dia.toISOString().slice(0, 10);
}
