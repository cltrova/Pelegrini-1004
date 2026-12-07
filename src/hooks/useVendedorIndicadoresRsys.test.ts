import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  metaVendedorNoPeriodo, useVendedorIndicadoresRsys, valorEmAbertoVendedorNoPeriodo,
} from './useVendedorIndicadoresRsys';
import { useIndicadoresPublicados } from '../../scripts/pelegrini/indicadoresVendedorPortal';

const escopo = { empresa: '10041', filial: 2 } as const;
const periodo = { inicio: '2026-11-01', fim: '2026-12-04' };

describe('indicadores do vendedor no RSYS', () => {
  it('soma uma meta por mês e usa o mesmo código canônico do ranking', () => {
    const pedido = {
      CodEmpresa_bi: 10041, cod_empresa: 2, cod_vendedor: '45', data_faturamento: '2026-11-09',
      tipo: 'PEDIDO', MetaVendedor: 25000,
    };
    expect(metaVendedorNoPeriodo([
      pedido,
      { ...pedido, MetaVendedor: 26000 },
      { ...pedido, cod_vendedor: '34', data_faturamento: '2026-12-01', MetaVendedor: 27000 },
      { ...pedido, data_faturamento: '2026-10-31', MetaVendedor: 99000 },
      { ...pedido, cod_empresa: 3, MetaVendedor: 99000 },
      { ...pedido, tipo: 'DEVOLUCAO', MetaVendedor: 99000 },
      { ...pedido, cod_vendedor: '12', MetaVendedor: 99000 },
    ], escopo, periodo, '34')).toBe(53000);
  });

  it('soma uma vez cada pedido em aberto e respeita filial, vendedor, cliente, UF e datas', () => {
    const pedido = {
      CodEmpresa_bi: 10041, cod_empresa: 2, data_pedido: '2026-12-04T00:00:00',
      cod_vendedor_interno: '34', cod_vendedor_externo: '12', cod_cliente: 22, estado: 'MG',
      cod_pedido: 1, status_pedido: 'Pendente', valor_total_pedido: 100.55,
    };
    const filtros = { cliente: '22', uf: 'MG' };
    expect(valorEmAbertoVendedorNoPeriodo([
      pedido,
      pedido,
      { ...pedido, cod_pedido: 2, cod_vendedor_interno: '45', valor_total_pedido: 25, valor_pedido_aberto: 13.52 },
      { ...pedido, cod_pedido: 3, cod_empresa: 3 },
      { ...pedido, cod_pedido: 4, cod_cliente: 33 },
      { ...pedido, cod_pedido: 5, estado: 'SP' },
      { ...pedido, cod_pedido: 6, data_pedido: '2026-12-05' },
      { ...pedido, cod_pedido: 7, data_faturamento: '2026-12-04' },
      { ...pedido, cod_pedido: 8, cod_vendedor_interno: '12', cod_vendedor_externo: '34' },
      { ...pedido, cod_pedido: 9, status_pedido: 'Cancelado' },
    ], escopo, periodo, '34', filtros)).toBe(114.07);
    expect(valorEmAbertoVendedorNoPeriodo([pedido], escopo, periodo, '12', filtros)).toBe(0);
  });

  it('repassa filial e datas ao RSYS e distingue saldo zero de resposta indisponível', async () => {
    const fetcher = vi.fn(async (input: string) => {
      const path = new URL(input, 'http://portal.local').searchParams.get('path');
      if (!path) throw new Error('A requisição não passou pela integração do portal.');
      const endpoint = new URL(path, 'http://rsys.local');
      expect(endpoint.searchParams.get('cod_empresa_bi')).toBe('10041');
      expect(endpoint.searchParams.get('cod_empresa')).toBe('2');
      expect(endpoint.searchParams.get('data_ini')).toBe('2026-11-01');
      if (endpoint.pathname === '/comercial/pedidos-abertos') {
        expect(endpoint.searchParams.get('data_fim')).toBe('2026-12-04');
        return Response.json([]);
      }
      expect(endpoint.searchParams.get('data_fim')).toBe('2026-12-31');
      return new Response('<html>Serviço indisponível</html>', { headers: { 'Content-Type': 'text/html' } });
    });
    vi.stubGlobal('fetch', fetcher);
    const client = new QueryClient();
    const { result, unmount } = renderHook(() => useVendedorIndicadoresRsys({
      empresa: { endpoint_url: 'http://rsys.local', usar_vps_intermediaria: false, vps_base_url: '', vps_cliente_identificador: '' },
      usuario: 'gerente', escopo, periodo, vendedor: '34',
    }), { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children) });
    try {
      await waitFor(() => {
        expect(result.current.aberto.data).toBe(0);
        expect(result.current.meta.isError).toBe(true);
      });
      expect(result.current.meta.data).toBeUndefined();
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      unmount();
      client.clear();
      vi.unstubAllGlobals();
    }
  });

  it('integra a janela publicada com os dois indicadores sem usar os zeros do ranking', async () => {
    const client = new QueryClient();
    const corpo = { CodEmpresa_bi: 10041, cod_empresa: 2, cod_pedido: 1 };
    const buscar = vi.fn(async (path: string) => Response.json(path.includes('/pedidos-abertos?') ? [
      { ...corpo, cod_vendedor_interno: '34', data_pedido: '2026-12-04', valor_pedido_aberto: 4318.5 },
    ] : [
      { ...corpo, cod_vendedor: '34', data_faturamento: '2026-12-04', tipo: 'PEDIDO', MetaVendedor: 215000 },
    ]));
    const { result, unmount } = renderHook(() => useIndicadoresPublicados(
      useQuery, { empresa: '10041', filial: 'chevrolet', periodo },
      { codigo: '34', metaMensal: 0, valorPendente: 0, faturamentoMesAtual: 53750 },
      true, 'gerente', buscar, String, 20, 4,
    ), { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children) });
    try {
      expect(result.current.metaTexto).toBe('Consultando…');
      await waitFor(() => {
        expect(result.current.abertoTexto).toBe('4318.5');
        expect(result.current.metaTexto).toBe('215000');
      });
      expect(result.current.vendedor).toMatchObject({ percentualMetaFaturado: 25, valorTotal: 58068.5 });
    } finally {
      unmount();
      client.clear();
    }
  });
});
