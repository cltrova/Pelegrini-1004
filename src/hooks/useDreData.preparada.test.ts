import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DreRecord } from '@/types/dre';
import { calculateGroupSummary, calculateIndicators, getLeafRecords, useDreData } from './useDreData';

const contexto = vi.hoisted(() => ({ modulo: true, master: false, filial: 'chevrolet' }));
vi.mock('@/hooks/useEmpresaAtiva', () => ({ useEmpresaAtiva: () => ({
  empresa: { cod_empresa_bi: '1004', modulo_dre: contexto.modulo },
  codEmpresaAtiva: '1004', usuarioId: 'usuario', isLoading: false, isMaster: contexto.master,
}) }));
vi.mock('@/contexts/FilialSelecionadaContext', () => ({ useFilialSelecionada: () => ({ filialAtiva: contexto.filial }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: { getSession: async () => ({
  data: { session: { user: { id: 'usuario' }, access_token: 'token' } },
}) } } }));

describe('DRE da réplica', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    Object.assign(contexto, { modulo: true, master: false, filial: 'chevrolet' });
  });

  it('consulta a casa selecionada e descarta os dados de outra casa', async () => {
    vi.stubEnv('VITE_DRE_PREPARADA', '10041');
    const registro = { empresa: '2', ano_mes: '2020-01', descricao: 'Vendas', codigo: '3.1.1.01.01.00001',
      nivel: 6, ordem: 1, lancamento_direto: true, grupo: 'Receitas', valor: 10 };
    const headers = { 'X-Data-As-Of': new Date().toISOString() };
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify([{ ...registro, cod_empresa_bi: '1004' }]), { headers }))
      .mockResolvedValueOnce(new Response(JSON.stringify([{ ...registro, cod_empresa_bi: '10041' }]), { headers }));
    vi.stubGlobal('fetch', fetcher);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(useDreData, {
      wrapper: ({ children }: PropsWithChildren) => createElement(QueryClientProvider, { client }, children),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    await act(async () => { await result.current.refetch(); });
    await waitFor(() => expect(result.current.data).toEqual([{ ...registro, cod_empresa_bi: '10041' }]));
    expect(fetcher).toHaveBeenCalledWith('/api/financeiro/preparado/dre?cod_empresa_bi=10041',
      expect.objectContaining({ headers: { Authorization: 'Bearer token' } }));
  });

  it('inclui contas com lançamento direto de todos os níveis e mantém o total do razão', () => {
    const base = { empresa: '1', ano_mes: '2008-07', descricao: '', ordem: 1, lancamento_direto: true };
    const dados: DreRecord[] = [
      { ...base, nivel: 4, codigo: '6.1.1.03', grupo: 'Outras Despesas', valor: -20 },
      { ...base, nivel: 6, codigo: '6.1.1.01.01.00001', grupo: 'Outras Despesas', valor: -35 },
      { ...base, nivel: 6, codigo: '3.1.1.01.01.00001', grupo: 'Receitas', valor: 100 },
      { ...base, nivel: 6, codigo: '3.1.1.03.01.00001', grupo: 'Outras Receitas Operacionais', valor: 12 },
    ];
    expect(getLeafRecords(dados)).toEqual(dados);
    expect(calculateGroupSummary(dados).reduce((s, linha) => s + linha.total, 0)).toBe(57);
    const indicadores = calculateIndicators(dados);
    expect(indicadores.find(linha => linha.label === 'Receita Bruta')?.value).toBe(100);
    expect(indicadores.find(linha => linha.label === 'Resultado')?.value).toBe(57);
  });

  it('usa a réplica da filial visível para a Master, com o mesmo acesso da guarda da tela', async () => {
    Object.assign(contexto, { modulo: false, master: true, filial: 'transmissao' });
    vi.stubEnv('VITE_DRE_PREPARADA', '1004');
    const registro = { cod_empresa_bi: '1004', empresa: '1', ano_mes: '2000-09', descricao: 'Vendas',
      codigo: '3.1.1.01.01.00001', nivel: 6, ordem: 1, lancamento_direto: true, grupo: 'Receitas', valor: 10 };
    const fetcher = vi.fn().mockResolvedValue(Response.json([registro], {
      headers: { 'X-Data-As-Of': new Date().toISOString() },
    }));
    vi.stubGlobal('fetch', fetcher);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result, unmount } = renderHook(useDreData, {
      wrapper: ({ children }: PropsWithChildren) => createElement(QueryClientProvider, { client }, children),
    });
    await waitFor(() => expect(result.current.data).toEqual([registro]));
    expect(fetcher).toHaveBeenCalledWith('/api/financeiro/preparado/dre?cod_empresa_bi=1004',
      expect.objectContaining({ headers: { Authorization: 'Bearer token' } }));
    unmount();
    client.clear();
  });
});
