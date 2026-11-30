import type { ClientePerformance } from '@/types/comercial';
import { normalizeState } from './geoMapData';
import { normalizedGeoText, type GeoItem, type GeoLevel } from './geografiaApi';

export type ClienteGeoComercial = Pick<ClientePerformance,
  'codigo' | 'razao' | 'fantasia' | 'cidade' | 'uf' | 'faturamentoLiquido' | 'totalPedidos' | 'ultimaCompra'>;
export type MunicipioGeo = Readonly<{ ibge: string; cidade: string; uf: string }>;
export type MetricaGeoComercial = 'venda' | 'compradores';
export type SelecaoGeoComercial = Partial<Record<GeoLevel, GeoItem[]>>;

type Localidade = Omit<GeoItem, 'value' | 'complete'>;
export type ClienteLocalizado = { cliente: ClienteGeoComercial; locais: Record<GeoLevel, Localidade> };

const regioesPorUf: Record<string, string> = {
  AC: 'Norte', AM: 'Norte', AP: 'Norte', PA: 'Norte', RO: 'Norte', RR: 'Norte', TO: 'Norte',
  AL: 'Nordeste', BA: 'Nordeste', CE: 'Nordeste', MA: 'Nordeste', PB: 'Nordeste', PE: 'Nordeste', PI: 'Nordeste', RN: 'Nordeste', SE: 'Nordeste',
  DF: 'Centro-Oeste', GO: 'Centro-Oeste', MS: 'Centro-Oeste', MT: 'Centro-Oeste',
  ES: 'Sudeste', MG: 'Sudeste', RJ: 'Sudeste', SP: 'Sudeste',
  PR: 'Sul', RS: 'Sul', SC: 'Sul',
};

function chaveMunicipio(nome: string, uf?: string) {
  return `${uf ?? ''}/${normalizedGeoText(nome)}`;
}

export async function carregarMunicipiosComercial() {
  const catalogo = await import('../../../../services/visitas/geografia_municipios.json');
  return catalogo.default as MunicipioGeo[];
}

export function localizarClientes(clientes: readonly ClienteGeoComercial[], municipios: readonly MunicipioGeo[] = []): ClienteLocalizado[] {
  const catalogo = new Map<string, MunicipioGeo | null>();
  for (const municipio of municipios) {
    const chave = chaveMunicipio(municipio.cidade, municipio.uf);
    if (catalogo.has(chave) && catalogo.get(chave)?.ibge !== municipio.ibge) catalogo.set(chave, null);
    else catalogo.set(chave, municipio);
  }

  return clientes.map(cliente => {
    const uf = normalizeState(cliente.uf);
    const regiao = uf ? regioesPorUf[uf] : undefined;
    const cidade = cliente.cidade?.trim();
    const chave = cidade ? chaveMunicipio(cidade, uf) : undefined;
    const municipio = uf && chave ? catalogo.get(chave) : undefined;
    return {
      cliente,
      locais: {
        regiao: { key: regiao ?? 'sem-regiao', label: regiao ?? 'Região não informada' },
        uf: { key: uf ?? 'sem-uf', label: uf ?? 'UF não informada', uf },
        cidade: {
          key: municipio?.ibge ?? (chave ? `localidade:${chave}` : `sem-cidade:${uf ?? ''}`),
          label: municipio?.cidade ?? cidade ?? 'Cidade não informada',
          ibge: municipio?.ibge,
          uf,
        },
        pais: { key: uf ? 'BR' : 'sem-pais', label: uf ? 'Brasil' : 'País não informado' },
      },
    };
  });
}

export function recortarClientes(clientes: ClienteLocalizado[], selecao: SelecaoGeoComercial, ignorar?: GeoLevel) {
  const filtros = Object.entries(selecao)
    .filter(([nivel, items]) => nivel !== ignorar && items.length > 0)
    .map(([nivel, items]) => [nivel as GeoLevel, new Set(items.map(item => item.key))] as const);

  return filtros.length ? clientes.filter(({ locais }) => filtros.every(([nivel, chaves]) => chaves.has(locais[nivel].key))) : clientes;
}

function somarVendas(total: number, cliente: ClienteGeoComercial) {
  return total + (Number.isFinite(cliente.faturamentoLiquido) ? Math.round(cliente.faturamentoLiquido * 100) : 0);
}

export function totaisGeograficos(rows: ClienteLocalizado[]) {
  let vendaCentavos = 0;
  const compradores = new Set<string>();
  for (const { cliente } of rows) {
    vendaCentavos = somarVendas(vendaCentavos, cliente);
    if (cliente.totalPedidos > 0 && String(cliente.codigo).trim()) compradores.add(String(cliente.codigo).trim());
  }
  return { venda: vendaCentavos / 100, compradores: compradores.size };
}

export function rankingGeografico(rows: ClienteLocalizado[], level: GeoLevel, metric: MetricaGeoComercial): GeoItem[] {
  const grupos = new Map<string, { local: Localidade; clientes: ClienteLocalizado[] }>();
  for (const row of rows) {
    const local = row.locais[level];
    const atual = grupos.get(local.key);
    if (atual) atual.clientes.push(row);
    else grupos.set(local.key, { local, clientes: [row] });
  }

  return [...grupos.values()].map(({ local, clientes }) => ({
    ...local,
    value: totaisGeograficos(clientes)[metric],
  })).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, 'pt-BR'));
}
