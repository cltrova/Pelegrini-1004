import {
  EnterpriseMultiSelectFilter,
  EnterpriseSearchFilter,
  EnterpriseSelectFilter,
} from '@/components/enterprise';
import { Input } from '@/components/ui/input';
import type { ResumoFilters } from '@/types/resumo';

const monthOptions = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']
  .map((label, index) => ({ value: String(index + 1).padStart(2, '0'), label }));

const statusOptions: { value: ResumoFilters['status']; label: string }[] = [
  { value: 'em_aberto_nao_faturado', label: 'Em aberto (não faturado)' },
  { value: 'faturado_a_receber', label: 'Faturado a receber' },
  { value: 'vencida', label: 'Vencidas' },
  { value: 'a_vencer', label: 'A vencer' },
  { value: 'pago', label: 'Pagas' },
];

interface ResumoFinanceiroFiltersProps {
  filters: ResumoFilters;
  onChange: (filters: ResumoFilters) => void;
  empresas: string[];
  anos: string[];
}

export function ResumoFinanceiroFilters({ filters, onChange, empresas, anos }: ResumoFinanceiroFiltersProps) {
  const update = (patch: Partial<ResumoFilters>) => onChange({ ...filters, ...patch });

  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
      <EnterpriseSearchFilter
        label="Busca"
        onChange={(search) => update({ search })}
        placeholder="Buscar cliente, código ou duplicata..."
        value={filters.search}
      />
      <EnterpriseSelectFilter
        allLabel="Todos os status"
        label="Status"
        onChange={(value) => update({ status: (value as ResumoFilters['status'] | undefined) ?? 'todos' })}
        options={statusOptions}
        contentClassName="financial-overlay data-[state=closed]:!animate-none"
        value={filters.status === 'todos' ? undefined : filters.status}
      />
      <EnterpriseSelectFilter
        allLabel="Todas as filiais"
        label="Filial"
        onChange={(empresa) => update({ empresa: empresa ?? 'todas' })}
        options={empresas.map((empresa) => ({ value: empresa, label: empresa }))}
        contentClassName="financial-overlay data-[state=closed]:!animate-none"
        value={filters.empresa === 'todas' ? undefined : filters.empresa}
      />
      <EnterpriseMultiSelectFilter
        allLabel="Todos os anos"
        label="Ano"
        onChange={(anos) => update({ anos })}
        options={anos.map((ano) => ({ value: ano, label: ano }))}
        searchable={false}
        contentClassName="financial-overlay"
        values={filters.anos ?? []}
      />
      <EnterpriseMultiSelectFilter
        allLabel="Todos os meses"
        label="Mês"
        onChange={(meses) => update({ meses })}
        options={monthOptions}
        searchable={false}
        contentClassName="financial-overlay"
        values={filters.meses ?? []}
      />
      <label className="min-w-0 space-y-1">
        <span className="block text-xs font-medium text-muted-foreground">Início</span>
        <Input className="financial-filter-control h-8 text-xs" onChange={(event) => update({ dataInicio: event.target.value || null })} type="date" value={filters.dataInicio ?? ''} />
      </label>
      <label className="min-w-0 space-y-1">
        <span className="block text-xs font-medium text-muted-foreground">Fim</span>
        <Input className="financial-filter-control h-8 text-xs" onChange={(event) => update({ dataFim: event.target.value || null })} type="date" value={filters.dataFim ?? ''} />
      </label>
    </div>
  );
}
