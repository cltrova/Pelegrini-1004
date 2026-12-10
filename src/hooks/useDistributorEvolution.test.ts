import { describe, expect, it } from 'vitest';

import { buildDistributorEvolutionPath, buildPreparedDistributorEvolutionPath } from './useDistributorEvolution';
import { fechamentoDoMesAnterior, estoqueNoFechamento } from '@/utils/fechamentoEstoqueDistribuidores';

describe('buildDistributorEvolutionPath', () => {
  it('envia o contrato oficial da analise de distribuidores', () => {
    const path = buildDistributorEvolutionPath({
      dataInicio: '2025-09-01',
      dataFim: '2026-08-31',
      marcas: ['MWM', 'EATON', 'ZF', 'CUMMINS', 'MERITOR'],
      considerarPedidosAbertos: true,
      considerarTransferenciaCompra: false,
      imputarTransferenciaVenda: false,
      operacaoFiscalInicial: 0,
      operacaoFiscalFinal: 99999,
    });
    const query = new URLSearchParams(path.split('?')[1]);

    expect(path.split('?')[0]).toBe('/operacional/estoque/evolucao-distribuidores');
    expect(query.get('cod_empresa_bi')).toBe('1004');
    expect(query.get('marcas')).toBe('MWM,EATON,ZF,CUMMINS,MERITOR');
    expect(query.get('custo')).toBe('fornecedor');
    expect(query.get('considerar_pedidos_abertos')).toBe('true');
    expect(query.get('operacao_fiscal_ini')).toBe('0');
    expect(query.get('operacao_fiscal_fim')).toBe('99999');
  });

  it('encaminha todos os filtros para o relatório preparado', () => {
    const path = buildPreparedDistributorEvolutionPath({
      dataInicio: '2001-04-01',
      dataFim: '2026-11-20',
      marcas: ['ZF', 'MIC'],
      considerarPedidosAbertos: false,
      considerarTransferenciaCompra: true,
      imputarTransferenciaVenda: true,
      operacaoFiscalInicial: 7,
      operacaoFiscalFinal: 8,
    });
    const [rota, query] = path.split('?');
    expect(rota).toBe('/api/operacional/preparado/distribuidores');
    expect(Object.fromEntries(new URLSearchParams(query))).toEqual({
      cod_empresa_bi: '1004',
      inicio: '2001-04-01',
      fim: '2026-11-20',
      marcas: 'ZF,MIC',
      pedidos_abertos: 'false',
      transferencias: 'true',
      imputar_transferencia_venda: 'true',
      operacao_de: '7',
      operacao_ate: '8',
      formato: 'compacto',
    });
  });

  it('solicita o fechamento parcial do mês atual pelo contrato da API preparada', () => {
    const path = buildPreparedDistributorEvolutionPath({
      dataInicio: '2026-12-01', dataFim: '2026-12-09', fechamentoAnterior: '2026-11-30',
      marcas: ['ZF'], considerarPedidosAbertos: true, considerarTransferenciaCompra: false,
      imputarTransferenciaVenda: false, operacaoFiscalInicial: 0, operacaoFiscalFinal: 99999,
    });
    const params = new URLSearchParams(path.split('?')[1]);
    expect(params.get('inicio')).toBe('2026-11-30');
    expect(params.get('fim')).toBe('2026-11-30');
    expect(params.get('incluir_parcial')).toBe('true');
  });

  it('usa exatamente o mês anterior na virada do ano e preserva posições incompletas', () => {
    const fechamento = fechamentoDoMesAnterior('2027-01');
    expect(fechamento).toBe('2026-12-31');
    const linhas = [
      { mes: '2026-12', valor_estoque: 12 },
      { mes: '2026-12', valor_estoque: 8 },
      { mes: '2026-11', valor_estoque: 99 },
    ];
    expect(estoqueNoFechamento(linhas, fechamento)).toBe(20);
    expect(estoqueNoFechamento(linhas.slice(2), fechamento)).toBeUndefined();
    expect(estoqueNoFechamento([...linhas, { mes: '2026-12', valor_estoque: null }], fechamento)).toBeNull();
  });
});
