import { describe, expect, it } from 'vitest';
import { recorteResumoMetaRsys, totalizarResumoMetaRsys } from './resumoMetaRsys';

describe('resumo da meta RSYS', () => {
  const periodo = { inicio: '2026-12-01', fim: '2026-12-30' };
  const agora = new Date('2026-12-30T00:40:00Z');

  it('aplica o corte de São Paulo e os dias úteis do relatório', () => {
    expect(recorteResumoMetaRsys('10041', { periodo }, agora)).toEqual({
      inicio: '2026-12-01', fim: '2026-12-29', diasUteis: 21,
    });
    expect(recorteResumoMetaRsys('10041', { periodo, cliente: 1 }, agora)).toBeNull();
  });

  it('soma os campos acumulados do RSYS e mantém os vendedores no escopo do filtro', () => {
    const vendedor = (codigo: string, faturado: number, objetivo: number) => ({
      codigo,
      nome: codigo === '005' ? 'João' : 'Maria',
      raw: {
        CodEmpresa_bi: 10041, CodEmpresa: 2, CodMeta: 145,
        DiasUteisMes: 22, DiasUteisAteHoje: 21,
        ObjetivoMensal: objetivo + 100, ObjetivoDiario: objetivo / 21, ObjetivoAteHoje: objetivo,
        FaturadoAteHoje: faturado, Acumulada: 999999, PercentualMeta: 3,
      },
    });
    const linhas = [vendedor('005', 22, 45), vendedor('98', 50, 55)];
    expect(totalizarResumoMetaRsys(linhas, '10041', '2026-12-29')).toMatchObject({
      objetivoAteHoje: 100, faturadoAteHoje: 72, diasUteisRestantes: 1,
    });
    expect(totalizarResumoMetaRsys(linhas, '10041', '2026-12-29', [5])).toMatchObject({
      objetivoAteHoje: 45, faturadoAteHoje: 22,
    });
    expect(totalizarResumoMetaRsys(linhas, '1004', '2026-12-29')).toBeNull();
    expect(totalizarResumoMetaRsys([...linhas, linhas[0]], '10041', '2026-12-29')).toBeNull();
  });
});
