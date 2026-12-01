import { Button } from '@/components/ui/button';
import type { DreFilters as DreFiltersType } from '@/types/dre';
import { DreFilters } from './DreFilters';

interface EnterpriseDreFiltersProps {
  filters: DreFiltersType;
  onFiltersChange: (filters: DreFiltersType) => void;
  onSearch?: () => void;
  onClear?: () => void;
  empresas: string[];
  periodos: string[];
  anos: string[];
  grupos: string[];
  codigos: string[];
  codigoDescricaoMap?: Map<string, string>;
  vendedoresInternos?: string[];
  vendedoresExternos?: string[];
  empresasVendedorInterno?: string[];
  empresasVendedorExterno?: string[];
}

export function EnterpriseDreFilters({
  filters,
  onFiltersChange,
  onSearch,
  onClear,
  empresas,
  periodos,
  anos,
  grupos,
  codigos,
  codigoDescricaoMap,
  vendedoresInternos,
  vendedoresExternos,
  empresasVendedorInterno,
  empresasVendedorExterno,
}: EnterpriseDreFiltersProps) {
  return (
    <div className="space-y-3">
      <DreFilters
        anos={anos}
        codigos={codigos}
        codigoDescricaoMap={codigoDescricaoMap}
        empresas={empresas}
        empresasVendedorExterno={empresasVendedorExterno}
        empresasVendedorInterno={empresasVendedorInterno}
        filters={filters}
        grupos={grupos}
        onFiltersChange={onFiltersChange}
        periodos={periodos}
        vendedoresExternos={vendedoresExternos}
        vendedoresInternos={vendedoresInternos}
      />
      <div className="flex justify-end gap-2">
        {onClear && <Button type="button" size="sm" variant="outline" onClick={onClear}>Limpar</Button>}
        {onSearch && <Button type="button" size="sm" onClick={onSearch}>Buscar</Button>}
      </div>
    </div>
  );
}
