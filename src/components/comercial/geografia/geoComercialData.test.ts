import { describe, expect, it } from 'vitest';
import { localizarClientes, rankingGeografico, recortarClientes, totaisGeograficos, type ClienteGeoComercial } from './geoComercialData';

function cliente(mudancas: Partial<ClienteGeoComercial>): ClienteGeoComercial {
  return {
    codigo: '10', razao: 'Cliente de teste', cidade: 'Uberlandia', uf: ' mg ',
    faturamentoLiquido: 300.5, totalPedidos: 1, ...mudancas,
  };
}

describe('Dados comerciais da Geografia', () => {
  it('usa o geocódigo por nome normalizado e UF, preservando localidades fora da malha', () => {
    const movimentos = localizarClientes([
      cliente({}),
      cliente({ codigo: '20', cidade: 'Cidade externa', uf: undefined, faturamentoLiquido: -50.3, totalPedidos: 0 }),
    ], [{ ibge: '3170206', cidade: 'Uberlândia', uf: 'MG' }]);
    expect(rankingGeografico(movimentos, 'cidade', 'venda')).toEqual([
      { key: '3170206', label: 'Uberlândia', ibge: '3170206', uf: 'MG', value: 300.5 },
      { key: 'localidade:/cidade externa', label: 'Cidade externa', ibge: undefined, uf: undefined, value: -50.3 },
    ]);
    expect(rankingGeografico(movimentos, 'pais', 'venda').map(local => local.key)).toEqual(['BR', 'sem-pais']);
    expect(totaisGeograficos(movimentos)).toEqual({ venda: 250.2, compradores: 1 });
  });

  it('combina escolhas alternativas da mesma dimensão e cruza dimensões', () => {
    const base = localizarClientes([
      cliente({}),
      cliente({ codigo: '20', uf: 'SP', cidade: 'Campinas', faturamentoLiquido: 100 }),
      cliente({ codigo: '30', uf: 'GO', cidade: 'Catalão', faturamentoLiquido: 80 }),
    ]);
    const regiao = rankingGeografico(base, 'regiao', 'venda').find(local => local.key === 'Sudeste')!;
    const ufs = rankingGeografico(base, 'uf', 'venda').filter(local => ['MG', 'GO'].includes(local.key));
    expect(totaisGeograficos(recortarClientes(base, { regiao: [regiao], uf: ufs }))).toEqual({ venda: 300.5, compradores: 1 });
    expect(recortarClientes(base, { uf: ufs }).map(row => row.cliente.codigo)).toEqual(['10', '30']);
    expect(recortarClientes(base, { regiao: [regiao], uf: ufs }, 'uf').map(row => row.cliente.codigo)).toEqual(['10', '20']);
  });
});
