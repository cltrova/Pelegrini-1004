import { useId, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';

export type FilterOption = { value: string; label: string; disabled?: boolean };
type BaseProps = {
  label: string; options: FilterOption[]; selectedLabel?: string;
  placeholder?: string; loading?: boolean; disabled?: boolean; className?: string; showLabel?: boolean;
  onOpenChange?: (open: boolean) => void;
};
type MultiSelectProps = {
  showCheckboxes?: boolean;
  selectAllLabel?: string;
  selectAllValues?: readonly string[];
};
const normalized = (text:string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('pt-BR');

function SearchableFilterControl({label,options,selectedLabel,placeholder='Selecione',loading=false,disabled=false,className,showLabel,onOpenChange,
  values,onChange,multiple=false,allLabel,showCheckboxes,selectAllLabel='Selecionar todos',selectAllValues}: BaseProps & MultiSelectProps & {
  values:string[];onChange:(values:string[])=>void;multiple?:boolean;allLabel?:string;
}) {
  const [open,setOpen]=useState(false); const [search,setSearch]=useState('');const [active,setActive]=useState(-1);
  const input=useRef<HTMLInputElement>(null); const listId=useId();
  const available = allLabel && !multiple ? [{value:'',label:allLabel},...options.filter(o=>o.value!=='')] : options;
  const term = open ? normalized(search) : '';
  const filtered = open ? available.filter(o => normalized(`${o.label} ${o.value}`).includes(term)) : [];
  const display=selectedLabel ?? (values.length>1 ? `${values.length} selecionados` : available.find(o=>o.value===(values[0]??''))?.label)
    ?? (values.length ? 'Seleção atual' : placeholder);
  const changeOpen=(value:boolean)=>{setOpen(value);setSearch('');setActive(-1);onOpenChange?.(value);};
  const choose=(option:FilterOption)=>{
    if(option.disabled)return;
    onChange(multiple ? values.includes(option.value) ? values.filter(v=>v!==option.value) : [...values,option.value] : [option.value]);
    if(!multiple)changeOpen(false);
  };
  return <Popover open={open} onOpenChange={changeOpen}>
    <PopoverTrigger asChild><Button type="button" variant="outline" aria-label={label} disabled={disabled}
      aria-describedby={showLabel ? `${listId}-value` : undefined}
      className={`h-10 w-full min-w-0 justify-between bg-background font-normal ${className??''}`}>
      {showLabel && <span className="shrink-0 text-xs font-semibold">{label}</span>}
      <span id={showLabel ? `${listId}-value` : undefined} className={showLabel ? 'flex-1 truncate text-left text-muted-foreground' : 'truncate'}>{loading && !values.length ? 'Carregando opções…' : display}</span>
      <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 opacity-50"/>
    </Button></PopoverTrigger>
    <PopoverContent align="start" collisionPadding={8} data-report-filter-fields
      className="mobile-filter-popover w-[max(220px,var(--radix-popover-trigger-width))] max-w-[calc(100vw-1rem)] p-2"
      onOpenAutoFocus={e=>{e.preventDefault();input.current?.focus();}}>
      <label className="armo-search-field mb-2 flex items-center gap-2 border px-3"><Search aria-hidden="true" className="h-4 w-4 text-muted-foreground"/>
        <input ref={input} role="combobox" aria-label={`Buscar ${label}`} aria-expanded="true" aria-controls={listId}
          aria-activedescendant={active>=0 ? `${listId}-${active}`:undefined} autoComplete="off" placeholder={`Buscar ${label.toLocaleLowerCase('pt-BR')}…`}
          value={search} onChange={e=>{setSearch(e.target.value);setActive(-1);}}
          className="h-9 w-full min-w-0 bg-transparent text-sm outline-none" onKeyDown={e=>{
            if(e.key==='ArrowDown'||e.key==='ArrowUp'){
              e.preventDefault(); const direction=e.key==='ArrowDown'?1:-1;
              let next=active<0&&direction<0?0:active;
              for(let i=0;i<filtered.length;i++){next=(next+direction+filtered.length)%filtered.length;if(!filtered[next].disabled)break;}
              setActive(next);
            }else if(e.key==='Enter') {e.preventDefault();const option=filtered[active>=0?active:0];if(option)choose(option);}
          }}/>
      </label>
      {multiple && <div className="mb-2 flex justify-between gap-2 border-b pb-2 text-xs">
        <button type="button" className="text-primary disabled:text-muted-foreground" disabled={selectAllValues?.length===0}
          onClick={()=>onChange(options.filter(o=>!o.disabled&&(!selectAllValues||selectAllValues.includes(o.value))).map(o=>o.value))}>{selectAllLabel}</button>
        <button type="button" className="text-primary" onClick={()=>onChange([])}>Limpar</button>
      </div>}
      <div id={listId} role="listbox" aria-label={`Opções de ${label}`} aria-multiselectable={multiple||undefined} className="max-h-64 overflow-y-auto">
        {filtered.map((option,index)=>{
          const checked=values.includes(option.value);
          return <button id={`${listId}-${index}`} key={option.value} type="button" role="option"
            aria-selected={checked||!multiple&&!values.length&&option.value===''} disabled={option.disabled}
            className={`flex min-h-9 w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-50 ${index===active?'bg-muted':''}`}
            onClick={()=>choose(option)}>
            <span>{option.label}</span>
            {showCheckboxes ? <span aria-hidden="true" data-selection-box className={`grid size-4 shrink-0 place-items-center rounded border ${checked?'border-primary bg-primary text-primary-foreground':'border-muted-foreground'}`}>
              {checked&&<Check className="size-3"/>}
            </span> : checked&&<Check aria-hidden="true" className="h-4 w-4 shrink-0"/>}
          </button>;
        })}
        {!filtered.length&&<p role="status" className="p-2 text-sm text-muted-foreground">{loading?'Carregando opções…':'Nenhum resultado neste recorte.'}</p>}
      </div>
    </PopoverContent>
  </Popover>;
}

export function SearchableFilterSelect({value,onValueChange,allLabel,...props}:BaseProps&{value:string;onValueChange:(value:string)=>void;allLabel?:string}) {
  return <SearchableFilterControl {...props} values={value?[value]:[]} onChange={values=>onValueChange(values[0]??'')} allLabel={allLabel}/>;
}
export function SearchableFilterMultiSelect({values,onValuesChange,...props}:BaseProps&MultiSelectProps&{values:string[];onValuesChange:(values:string[])=>void}) {
  return <SearchableFilterControl {...props} values={values} onChange={onValuesChange} multiple/>;
}
