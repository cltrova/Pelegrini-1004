import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  EnterpriseFilterBar,
  EnterpriseMultiSelectFilter,
  EnterpriseSelectFilter,
  type EnterpriseOption,
} from '@/components/enterprise';
import type { ComercialFilters as ComercialFiltersType } from '@/types/comercial';
import {
  COMERCIAL_MESES,
  ComercialFilters,
  computeFimPeriodo,
  countActiveFilters,
  getComercialFiltersSummary,
  getMesAtual,
} from './ComercialFilters';

interface EnterpriseComercialFiltersProps {
  pendingFilters: ComercialFiltersType;
  appliedFilters: ComercialFiltersType;
  onPendingFiltersChange: (filters: ComercialFiltersType) => void;
  onApply: () => void;
  isApplying?: boolean;
  onClear: () => void;
  hasChanges: boolean;
  anos: string[];
  vendedores?: { codigo: string | number; nome: string }[];
  clientes?: { codigo: string | number; nome: string }[];
  marcas?: string[];
  empresas?: string[];
  resultCount?: number;
  showVendedorFilter?: boolean;
  showFullHistory?: boolean;
  showClienteFilter?: boolean;
  showMarcaFilter?: boolean;
  vendedorFilterVariant1004?: 'default' | 'campanhas';
  vendedorFilterEquipe1004?: 'transmissao' | 'chevrolet';
  monthOnly?: boolean;
  extraFields?: ReactNode;
  useNativeControls?: boolean;
  isOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  presentation?: 'inline' | 'popover';
  hideActiveCount?: boolean;
}

const toOptions = (
  items: readonly { codigo: string | number; nome: string }[] = [],
): EnterpriseOption[] =>
  items.map((item) => ({
    value: String(item.codigo),
    label: item.nome,
    description: `#${item.codigo}`,
  }));

const INICIO_HISTORICO_RSYS = '1753-01-01';

const monthOptions: EnterpriseOption[] = COMERCIAL_MESES.map((mes) => ({
  value: mes.value,
  label: mes.label.replace(/^./, (char) => char.toUpperCase()),
}));

const toPeriodo = (anos: string[] = [], meses: string[] = []): ComercialFiltersType['periodo'] => {
  const anosValidos = Array.from(
    new Set(
      anos
        .map(Number)
        .filter((ano) => Number.isInteger(ano) && ano >= 2000 && ano <= 2100),
    ),
  ).sort((a, b) => a - b);
  const mesesValidos = meses.map(Number).filter((mes) => Number.isInteger(mes) && mes >= 1 && mes <= 12);

  if (anosValidos.length === 0 || mesesValidos.length === 0) return undefined;

  const menorAno = anosValidos[0];
  const maiorAno = anosValidos[anosValidos.length - 1];
  const menorMes = Math.min(...mesesValidos);
  const maiorMes = Math.max(...mesesValidos);
  const inicio = new Date(menorAno, menorMes - 1, 1);
  const yyyy = inicio.getFullYear();
  const mm = String(inicio.getMonth() + 1).padStart(2, '0');
  const dd = String(inicio.getDate()).padStart(2, '0');

  return {
    inicio: `${yyyy}-${mm}-${dd}`,
    fim: computeFimPeriodo(maiorAno, maiorMes),
  };
};

export function EnterpriseComercialFilters({
  pendingFilters,
  appliedFilters,
  onPendingFiltersChange,
  onApply,
  isApplying = false,
  onClear,
  hasChanges,
  anos,
  vendedores = [],
  clientes = [],
  marcas = [],
  empresas = [],
  resultCount,
  showVendedorFilter = false,
  showFullHistory = false,
  showClienteFilter = false,
  showMarcaFilter = false,
  vendedorFilterVariant1004 = 'default',
  vendedorFilterEquipe1004 = 'transmissao',
  monthOnly = false,
  extraFields,
  useNativeControls = false,
  isOpen,
  onOpenChange,
  presentation,
  hideActiveCount,
}: EnterpriseComercialFiltersProps) {
  const historicoAplicado = showFullHistory && appliedFilters.periodo?.inicio === INICIO_HISTORICO_RSYS;
  const resumo = getComercialFiltersSummary(appliedFilters, vendedores, clientes)
    .map((item) => `${item.label}: ${item.value}`);
  if (historicoAplicado) resumo.unshift('Todo o histórico');
  const summary = resumo.join(' | ');
  const activeCount = countActiveFilters(appliedFilters) + Number(historicoAplicado);
  const update = (patch: Partial<ComercialFiltersType>) =>
    onPendingFiltersChange({ ...pendingFilters, ...patch });
  const historico = showFullHistory && (
    <Button type="button" variant="outline" size="sm"
      aria-pressed={pendingFilters.periodo?.inicio === INICIO_HISTORICO_RSYS}
      onClick={() => {
        const hoje = new Date();
        update({ anos: [], meses: [],
          periodo: { inicio: INICIO_HISTORICO_RSYS, fim: computeFimPeriodo(hoje.getFullYear(), hoje.getMonth() + 1) },
        });
      }}
    >
      Todo o histórico
    </Button>
  );
  const updatePeriodo = (nextAnos: string[], nextMeses: string[]) =>
    update({
      anos: nextAnos,
      meses: nextMeses,
      periodo: toPeriodo(nextAnos, nextMeses),
    });
  const pendingVendedores = (
    pendingFilters.vendedores || (pendingFilters.vendedor ? [pendingFilters.vendedor] : [])
  ).map(String);
  const pendingMarcas = (
    pendingFilters.marcas || (pendingFilters.marca ? [pendingFilters.marca] : [])
  ).map(String);

  if (useNativeControls) {
    return (
      <EnterpriseFilterBar
        activeCount={activeCount}
        applyLabel="Buscar"
        isApplying={isApplying}
        onApply={onApply}
        onClear={onClear}
        resultCount={resultCount}
        isOpen={isOpen}
        onOpenChange={onOpenChange}
        presentation={presentation}
        hideActiveCount={hideActiveCount}
        summary={summary}
      >
        <div className="basis-full min-w-0">
          <ComercialFilters
            anos={anos}
            clientes={clientes}
            collapsible={false}
            embedded
            empresas={empresas}
            extraFields={<>{extraFields}{historico}</>}
            filters={pendingFilters}
            hasChanges={hasChanges}
            hideActions
            marcas={marcas}
            monthOnly={monthOnly}
            onFiltersChange={onPendingFiltersChange}
            overlayClassName="commercial-overlay"
            showClienteFilter={showClienteFilter}
            showMarcaFilter={showMarcaFilter}
            showVendedorFilter={showVendedorFilter}
            vendedorFilterEquipe1004={vendedorFilterEquipe1004}
            vendedorFilterVariant1004={vendedorFilterVariant1004}
            vendedores={vendedores}
          />
        </div>
      </EnterpriseFilterBar>
    );
  }

  return (
    <EnterpriseFilterBar
      activeCount={activeCount}
      applyLabel="Buscar"
      isApplying={isApplying}
      onApply={onApply}
      onClear={onClear}
      resultCount={resultCount}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      presentation={presentation}
      hideActiveCount={hideActiveCount}
      summary={summary}
    >
      <EnterpriseSelectFilter
        allLabel="Todos os anos"
        contentClassName="commercial-overlay"
        label="Ano"
        onChange={(value) =>
          updatePeriodo(value ? [value] : [], pendingFilters.meses?.length ? pendingFilters.meses.map(String) : [getMesAtual()])
        }
        options={anos.map((ano) => ({ value: ano, label: ano }))}
        value={pendingFilters.anos?.[0]}
      />
      <EnterpriseMultiSelectFilter
        allLabel="Todos os meses"
        contentClassName="commercial-overlay"
        label="Periodo"
        onChange={(values) => updatePeriodo((pendingFilters.anos || []).map(String), values)}
        options={monthOptions}
        values={(pendingFilters.meses || []).map(String)}
      />
      {historico}
      {showVendedorFilter && (
        <EnterpriseMultiSelectFilter
          allLabel="Todos os vendedores"
          contentClassName="commercial-overlay"
          label="Vendedor"
          onChange={(values) =>
            update({
              vendedores: values.length ? values : undefined,
              vendedor: values.length === 1 ? values[0] : undefined,
            })
          }
          options={toOptions(vendedores)}
          values={pendingVendedores}
        />
      )}
      {showClienteFilter && (
        <EnterpriseSelectFilter
          allLabel="Todos os clientes"
          contentClassName="commercial-overlay"
          label="Cliente"
          onChange={(value) => update({ cliente: value })}
          options={toOptions(clientes)}
          value={pendingFilters.cliente ? String(pendingFilters.cliente) : undefined}
        />
      )}
      {showMarcaFilter && (
        <EnterpriseMultiSelectFilter
          allLabel="Todas as marcas"
          contentClassName="commercial-overlay"
          label="Marca"
          onChange={(values) =>
            update({
              marcas: values.length ? values : undefined,
              marca: values.length === 1 ? values[0] : undefined,
            })
          }
          options={marcas.map((marca) => ({ value: marca, label: marca }))}
          values={pendingMarcas}
        />
      )}
      <EnterpriseSelectFilter
        allLabel="Pedidos e devolucoes"
        contentClassName="commercial-overlay"
        label="Tipo"
        onChange={(value) => update({ tipo: (value as ComercialFiltersType['tipo']) || 'todos' })}
        options={[
          { value: 'PEDIDO', label: 'Apenas pedidos' },
          { value: 'DEVOLUCAO', label: 'Apenas devolucoes' },
        ]}
        value={pendingFilters.tipo === 'todos' ? undefined : pendingFilters.tipo}
      />
    </EnterpriseFilterBar>
  );
}
