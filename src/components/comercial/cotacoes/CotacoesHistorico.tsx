import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { formatCurrency, formatInteger } from '@/utils/formatters';
import { normalizarCotacao } from '@/utils/cotacoesComerciais';
import type { CotacaoComercial } from '@/types/cotacoesComerciais';
import { CotacoesTable } from './CotacoesTable';

const pageSize = 50;
const motivos = new Map();
type Linha = [number, string, string, string, number, number, string, string, string, string, string, string];
type Historico = { total: number; valor: string; linhas: Linha[]; primeiro_dia: string; ultimo_dia: string };

export function CotacoesHistorico({ empresa, onSelect }: {
  empresa: string;
  onSelect: (cotacao: CotacaoComercial) => void;
}) {
  const [offset, setOffset] = useState(0);
  const consulta = useQuery({
    queryKey: ['cotacoes-historico', empresa, offset],
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Entre novamente para consultar o histórico.');
      const params = new URLSearchParams({ historico: '1', cod_empresa_bi: empresa, offset: String(offset) });
      const resposta = await fetch('/api/comercial/preparado/cotacoes-abertas?' + params, {
        cache: 'no-store', signal, headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!resposta.ok) throw new Error('Não foi possível carregar o histórico atualizado.');
      const resultado: Historico = await resposta.json();
      const hoje = new Date();
      const rows = resultado.linhas.map(([pedido, data, cliente, nome, interno, externo, nomeInterno, nomeExterno, valor, telefone1, telefone2, email]) =>
        normalizarCotacao({
          CodCotacao: pedido, DataCotacao: data, CodCliente: cliente, NomeCliente: nome,
          CodVendedor: interno || externo, NomeVendedor: interno ? nomeInterno : nomeExterno,
          ValorTotal: Number(valor), Status: 'aberta', telefone1, telefone2, email,
        }, 'abertas', hoje));
      return { ...resultado, rows };
    },
  });

  const dados = consulta.data;
  return (
    <section aria-label="Histórico completo de cotações">
      {consulta.isError && <ErrorState title="Histórico indisponível" message={consulta.error.message}
        onRetry={() => void consulta.refetch()} />}
      {consulta.isPending && <LoadingState message="Carregando histórico" />}
      {dados && !consulta.isError && <>
        <div className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
          <span>{formatInteger(dados.total)} cotações · {formatCurrency(Number(dados.valor))}</span>
          <span>{dados.primeiro_dia} a {dados.ultimo_dia}</span>
        </div>
        <nav aria-label="Paginação do histórico" className="flex items-center justify-between gap-2 py-2 text-sm">
          <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(offset - pageSize)}>Página anterior</Button>
          <span>{formatInteger(Math.min(offset + 1, dados.total))}–{formatInteger(offset + dados.rows.length)} de {formatInteger(dados.total)}</span>
          <Button variant="outline" size="sm" disabled={offset + pageSize >= dados.total} onClick={() => setOffset(offset + pageSize)}>Próxima página</Button>
        </nav>
        <CotacoesTable mode="abertas" rows={dados.rows} motivos={motivos} onSelectCotacao={onSelect} />
      </>}
    </section>
  );
}
