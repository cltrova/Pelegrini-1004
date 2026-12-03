import { describe, expect, it } from 'vitest';
import type { Pedido } from '@/types/comercial';
import { carteiraGeografica, commercialInsights, geoHistoryPeriod, preparedCommercialInsights, priorYear } from './geoCommercialInsights';

function pedido(id: string, date: string, value: number, uf = 'MG', tipo = 'PEDIDO'): Pedido {
  return { id: `${id}-${date}`, cliente_codigo: id, cliente_razao: `Cliente ${id}`, cliente_cidade: 'Cidade', cliente_uf: uf,
    data_pedido: date, data_faturamento: date, tipo, valor_real: value, valor_liquido: Math.abs(value), valor_bruto: Math.abs(value),
    valor_liquido_final: Math.abs(value), status: 'faturado', vendedor_codigo: '1' } as Pedido;
}
const period = { inicio: '2026-11-01', fim: '2026-11-30' };
const data = [pedido('1', '2025-11-10', 200), pedido('1', '2026-11-10', 150),
  pedido('1', '2026-11-15', -20, 'MG', 'DEVOLUCAO'), pedido('2', '2026-07-01', 80),
  pedido('3', '2026-05-01', 50), pedido('4', '2026-11-05', 120, 'SP')];

describe('Gráficos geográficos com os dados do Comercial', () => {
  it('compara o mesmo período com o ano anterior, incluindo devoluções assinadas', () => {
    const result = commercialInsights(data, period, {}, 'uf', false);
    expect(result.series.points).toEqual([expect.objectContaining({current: 250, previous: 200})]);
    expect(result.series.change).toBe(25);
    expect(result.counts.declines).toEqual([expect.objectContaining({key:'MG', delta:-70, percent:-35})]);
  });
  it('cruza o filtro geográfico com a evolução e as oportunidades', () => {
    const result = commercialInsights(data, period, {uf:[{key:'SP',label:'SP',value:120}]}, 'uf', false);
    expect(result.series.points[0]).toMatchObject({current:120,previous:0});
    expect(result.counts).toMatchObject({semCompra:0,inativos90:0,inativos180:0});
  });
  it('conta clientes distintos e usa a data final do filtro para os limites de inatividade', () => {
    const result = commercialInsights([...data,pedido('3','2026-04-01',15),pedido('2','2026-12-01',10)],period,{},'regiao',false);
    expect(result.counts).toMatchObject({semCompra:2,inativos90:2,inativos180:1});
    expect(result.opportunities.inativos180.map(r=>r.cliente.codigo)).toEqual(['3']);
    expect(result.opportunities.inativos180[0].cliente.ultimaCompra).toBe('2026-05-01');
  });
  it('não trata devolução como uma nova compra e não conta cadastros sem compra conhecida', () => {
    const result = commercialInsights([pedido('1','2026-05-01',40),pedido('1','2026-11-01',-10,'MG','DEVOLUCAO'),
      pedido('2','2026-11-01',-10,'MG','DEVOLUCAO')],period,{},'regiao',false);
    expect(result.counts.inativos180).toBe(1);
    expect(result.counts.semCompra).toBe(1);
  });
  it('mantém os gráficos, a seleção e as oportunidades a partir dos totais da VPS', () => {
    const historico = {
      primeiroDia: '2025-11-10',
      vendedoresDisponiveis: [],
      meses: [
        ['2025-11', 'Cidade', 'MG', 0, 20000], ['2026-11', 'Cidade', 'MG', 13000, 0],
        ['2026-05', 'Cidade', 'MG', 0, 0], ['2026-07', 'Cidade', 'MG', 0, 0],
        ['2026-11', 'Cidade', 'SP', 12000, 0],
      ],
      clientes: [
        ['1', 'Cidade', 'MG', 'Cliente 1', null, '2026-11-10', 13000, '2026-11-15', '2026-11-10', 1, 130_000_000],
        ['2', 'Cidade', 'MG', 'Cliente 2', null, '2026-07-01', 0, null, null, 0, 0],
        ['3', 'Cidade', 'MG', 'Cliente 3', null, '2026-05-01', 0, null, null, 0, 0],
        ['4', 'Cidade', 'SP', 'Cliente 4', null, '2026-11-05', 12000, '2026-11-05', '2026-11-05', 1, 120_000_000],
      ],
    } satisfies Parameters<typeof preparedCommercialInsights>[0];

    for (const selection of [{}, {uf:[{key:'MG',label:'MG',value:130}]}]) {
      const anterior = commercialInsights(data, period, selection, 'uf', false);
      const preparado = preparedCommercialInsights(historico, period, selection, 'uf');
      expect(preparado.series).toEqual(anterior.series);
      expect(preparado.counts).toEqual(anterior.counts);
      expect(preparado.opportunities.inativos180[0]?.cliente.codigo)
        .toBe(anterior.opportunities.inativos180[0]?.cliente.codigo);
    }
    expect(carteiraGeografica(historico)).toEqual([
      expect.objectContaining({ codigo: '1', faturamentoLiquido: 130, totalPedidos: 1, ultimaCompra: '2026-11-10' }),
      expect.objectContaining({ codigo: '4', faturamentoLiquido: 120, totalPedidos: 1 }),
    ]);
    expect(preparedCommercialInsights(historico, {inicio:'1753-01-01',fim:'2026-11-30'}, {}, 'uf')
      .series.points[0].key).toBe('2025-11');
  });
  it('respeita períodos parciais, virada do ano e fevereiro bissexto', () => {
    expect(priorYear('2024-02-29')).toBe('2023-02-28');
    expect(geoHistoryPeriod(period)).toEqual({inicio:'2025-11-01',fim:'2026-11-30'});
    const result = commercialInsights([pedido('1','2025-11-09',50),pedido('1','2025-11-10',100),pedido('1','2025-11-21',50)],
      {inicio:'2026-11-10',fim:'2026-11-20'},{},'regiao',false);
    expect(result.series.points[0].previous).toBe(100);
  });
  it('contabiliza separadamente as janelas sobrepostas em períodos maiores que um ano', () => {
    const result = commercialInsights([pedido('1', '2025-11-10', 100)],
      {inicio:'2025-01-01',fim:'2026-12-31'},{},'regiao',false);
    expect(result.series.points.find(p => p.key === '2025-11')?.current).toBe(100);
    expect(result.series.points.find(p => p.key === '2026-11')?.previous).toBe(100);
  });
  it('usa a mesma regra fiscal do Comercial do Pelegrini para vendas e devoluções', () => {
    const sale = pedido('1','2026-11-10',150);
    const refund = {...pedido('1','2026-11-20',-30,'MG','DEVOLUCAO'), cfop:'2202',valor_devolucao_real:30,valor_desconto:5};
    const result = commercialInsights([sale,refund],period,{},'uf',true);
    expect(result.series.points[0].current).toBe(125);
  });
});
