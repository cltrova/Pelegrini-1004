import type { ChangeEvent } from 'react';
import { applyCnpjMask, formatCnpjDisplay } from '@/utils/formatters';
import type { DadosOficina, SessaoVisitas, Visita } from './visitasApi';

export const itensVisita = ['Atendimento', 'Entrega', 'Preço', 'Prazo'] as const;
export const camposAvaliacao = ['Observações / oportunidades', 'Ações', 'Responsáveis'] as const;

export type ItemVisita = typeof itensVisita[number];
export type EtapaVisita = 1 | 2 | 3;
export type EstadoRascunho = 'limpo' | 'editado' | 'enviando';
export type FilialVisita = SessaoVisitas['filiais'][number];
export type RascunhoVisita = Omit<Visita, keyof FilialVisita | 'cep' | 'logradouro' | 'numero' | 'complemento' | 'bairro'> & {
  cep: string;
  logradouro: string;
  numero: string;
  complemento: string;
  bairro: string;
};

const fuso = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' });

export function dataDaVisitaHoje() {
  return fuso.format(new Date());
}

export function formatarCampoCnpj({ currentTarget, nativeEvent }: ChangeEvent<HTMLInputElement>) {
  const { value, selectionStart } = currentTarget;
  const formatado = applyCnpjMask(value);
  if (formatado === value) return value;

  let cursor = applyCnpjMask(value.slice(0, selectionStart ?? value.length)).length;
  if ((nativeEvent as InputEvent).inputType === 'deleteContentForward' && /[./-]/.test(formatado.charAt(cursor))) {
    cursor += 1;
  }
  currentTarget.value = formatado;
  currentTarget.setSelectionRange(cursor, cursor);
  return formatado;
}

export function criarRascunhoVisita(oficina?: DadosOficina | null): RascunhoVisita {
  return {
    nome_cliente: oficina?.nome_cliente ?? '',
    cnpj: formatCnpjDisplay(oficina?.cnpj),
    cidade: oficina?.cidade ?? '',
    cep: '',
    logradouro: '',
    numero: '',
    complemento: '',
    bairro: oficina?.bairro ?? '',
    data_visita: dataDaVisitaHoje(),
    segmento: '',
    diesel: '',
    responsaveis_compras: '',
    funcao: '',
    avaliacoes: Object.fromEntries(itensVisita.map(item => [item, camposAvaliacao.map(() => '')])),
  };
}

export function normalizarRascunho(dados: RascunhoVisita): RascunhoVisita {
  return {
    nome_cliente: dados.nome_cliente.trim(),
    cnpj: formatCnpjDisplay(dados.cnpj),
    cidade: dados.cidade.trim(),
    cep: dados.cep.trim(),
    logradouro: dados.logradouro.trim(),
    numero: dados.numero.trim(),
    complemento: dados.complemento.trim(),
    bairro: dados.bairro.trim(),
    data_visita: dados.data_visita,
    segmento: dados.segmento.trim(),
    diesel: dados.diesel.trim(),
    responsaveis_compras: dados.responsaveis_compras.trim(),
    funcao: dados.funcao.trim(),
    avaliacoes: Object.fromEntries(itensVisita.map(item => [item, dados.avaliacoes[item].map(campo => campo.trim())])),
  };
}
