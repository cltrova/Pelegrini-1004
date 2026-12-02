import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { dateLabel, money, orderLabels, paymentLabels, summarizeOrders } from '@/modules/ecommerce/ecommerceAnalytics';
import type { EcommerceOrderRow } from '@/modules/ecommerce/ecommerceTypes';
import { Pagination, Status } from './EcommerceVisuals';

interface Props {
  metric: 'approved' | 'orders' | 'net';
  rows: EcommerceOrderRow[];
  currency: string;
  period: string;
  returnFocusTo: HTMLButtonElement | null;
  onClose: () => void;
}

export function EcommerceOrdersMetricDialog({ metric, rows, currency, period, returnFocusTo, onClose }: Props) {
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const currentPage = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)));
  const visible = rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const approved = metric === 'approved';
  const net = metric === 'net';
  const summary = summarizeOrders(rows, currency);
  const title = net ? 'Valor líquido' : approved ? 'Vendas aprovadas' : 'Pedidos no período';

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="ecommerce-workspace ec-metric-dialog" onCloseAutoFocus={event => {
        if (returnFocusTo?.isConnected) { event.preventDefault(); returnFocusTo.focus(); }
      }}>
        <DialogHeader className="ec-metric-dialog-header">
          <p className="ec-eyebrow">DETALHAMENTO DO INDICADOR</p>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{period}. Pedidos que compõem o card, conforme os filtros atuais.</DialogDescription>
        </DialogHeader>
        <div className="ec-metric-dialog-summary">
          <div><span>{net ? 'Líquido da plataforma' : approved ? 'Valor bruto aprovado' : 'Quantidade de pedidos'}</span><strong>{net ? money(summary.net, currency) : approved ? money(summary.gross, currency) : rows.length}</strong></div>
          <p>{rows.length} pedido(s){net ? ` · ${currency} · após descontos da plataforma, sem custo das peças` : approved ? ` · ${currency} · antes de taxas e custos` : ' nos filtros atuais'}{approved && summary.missingAmounts > 0 ? ` · ${summary.missingAmounts} sem valor válido informado` : ''}{net && summary.netMissing > 0 ? ` · ${summary.netMissing} pedidos sem líquido informado · total incompleto` : ''}</p>
        </div>
        <div className="ec-metric-dialog-body" tabIndex={0} role="region" aria-label="Pedidos do indicador">
          {rows.length ? <table className="ec-metric-detail-table">
            <thead><tr><th scope="col">Pedido / comprador</th><th scope="col">Data</th><th scope="col">Status</th><th scope="col">Pagamento</th><th scope="col" className="ec-right">Valor bruto</th>{net && <th scope="col" className="ec-right">Valor líquido</th>}</tr></thead>
            <tbody>{visible.map(row => <tr key={row.id}>
              <td><strong>#{row.id}</strong><span className="ec-row-sub">{row.buyerName ?? 'Comprador não informado'}</span></td>
              <td>{dateLabel(row.createdAt)}</td>
              <td><Status value={row.status} label={orderLabels[row.status] ?? 'Sem informação'} /></td>
              <td><Status value={row.paymentStatus} label={paymentLabels[row.paymentStatus]} /></td>
              <td className="ec-right ec-number">{row.currencyId ? money(row.total, row.currencyId) : 'Moeda não informada'}</td>
              {net && <td className="ec-right ec-number">{typeof row.netReceivedAmount === 'number' && Number.isFinite(row.netReceivedAmount) ? money(row.netReceivedAmount, currency) : 'Não informado'}</td>}
            </tr>)}</tbody>
          </table> : <p className="ec-empty">Nenhum pedido compõe este indicador nos filtros atuais.</p>}
        </div>
        <Pagination page={currentPage} total={rows.length} pageSize={pageSize} onPage={setPage} />
        <div className="ec-metric-dialog-footer"><button type="button" className="ec-button" onClick={onClose}>Fechar detalhamento</button></div>
      </DialogContent>
    </Dialog>
  );
}
