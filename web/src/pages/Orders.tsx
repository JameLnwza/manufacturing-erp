import { useState } from 'react';
import { cash, day, FormModal, Item, Load, Page, qty, reasonOptions, Table, Tag, useBusy, useData, useName, useShell, useT, type Row } from '../lib.tsx';

export function Sales() {
  const t = useT();
  const name = useName();
  const { act } = useShell();
  const orders = useData<Row[]>('/sales-orders');
  const items = useData<Row[]>('/items');
  const partners = useData<Row[]>('/partners');
  const [adding, setAdding] = useState(false);
  const [ship, setShip] = useState<Row | null>(null);
  return (
    <Page title={t('銷售訂單', 'Sales orders')}
      actions={<button className="primary" disabled={!items.data || !partners.data} onClick={() => setAdding(true)}>{t('新增訂單', 'New order')}</button>}
      note={t('銷售訂單是「獨立需求」的來源：客戶要什麼、要多少、什麼時候要。新增訂單後，到 MRP 頁重新計算，就會看到它一路展開成工單和採購建議。',
        'Sales orders are independent demand: what the customer wants, how many, and when. Add one, then run MRP to see it turn into work orders and purchases.')}>
      <Load of={orders}>{() => (
        <Table label={t('銷售訂單', 'Sales orders')} head={[t('訂單', 'Order'), t('客戶', 'Customer'), t('產品', 'Product'), [t('數量', 'Qty')], [t('已出貨', 'Shipped')], [t('現有庫存', 'On hand')], [t('金額', 'Value')], t('交期', 'Due'), t('狀態', 'Status'), '']}>
          {orders.data!.map(o => (
            <tr key={o.id} className={o.status === 'OPEN' ? '' : 'done'}>
              <td><b>{o.no}</b></td><td>{name(o, 'customer')}</td><td><Item r={o} /></td>
              <td className="n">{qty(o.qty)}</td><td className="n">{qty(o.shipped)}</td><td className="n">{o.status === 'OPEN' ? qty(o.on_hand) : ''}</td><td className="n">{cash(o.qty * o.price)}</td><td>{day(o.due_date)}</td>
              <td>{o.status === 'CANCELLED' ? <Tag tone="idle">{t('已取消', 'Cancelled')}</Tag>
                : o.status === 'CLOSED' ? (o.closed_date > o.due_date ? <Tag tone="warn">{t('遲交結案', 'Shipped late')}</Tag> : <Tag tone="ok">{t('準時結案', 'Shipped on time')}</Tag>)
                : o.overdue ? <Tag tone="bad">{t('逾期', 'Overdue')}</Tag> : o.at_risk ? <Tag tone="bad">{t('可能遲交', 'At risk')}</Tag> : <Tag tone="run">{t('未交', 'Open')}</Tag>}</td>
              <td className="row-actions">{o.status === 'OPEN' && <>
                <button disabled={o.on_hand <= 0} title={o.on_hand <= 0 ? t('沒有庫存', 'No stock') : undefined} onClick={() => setShip(o)}>{t('出貨', 'Ship')}</button>
                {o.shipped === 0 && <button className="quiet" onClick={() => confirm(t(`確定取消 ${o.no}？取消後不能復原。`, `Cancel ${o.no}? This cannot be undone.`)) && act(`/sales-orders/${o.id}/cancel`, {}, t(`${o.no} 已取消`, `${o.no} cancelled`))}>{t('取消', 'Cancel')}</button>}
              </>}</td>
            </tr>
          ))}
        </Table>
      )}</Load>
      {adding && <FormModal title={t('新增訂單', 'New order')} submit={t('建立訂單', 'Create order')} onClose={() => setAdding(false)}
        fields={[
          { key: 'customer_id', label: t('客戶', 'Customer'), type: 'select', options: partners.data!.filter(p => p.kind === 'CUSTOMER').map(p => [p.id, name(p)]) },
          { key: 'item_id', label: t('產品', 'Product'), type: 'select', options: items.data!.filter(i => i.type === 'FG').map(i => [i.id, `${i.sku} ${name(i)}`]) },
          { key: 'qty', label: t('數量', 'Quantity'), type: 'number', value: 10, min: 1, step: '1' },
          { key: 'due_date', label: t('交期', 'Due date'), type: 'date', hint: t('試試看很急的交期，MRP 會告訴你哪裡來不及。', 'Try a very tight date and see what MRP says.') },
        ]}
        onSubmit={v => act('/sales-orders', v, r => t(`${r.no} 已建立，接著重新執行 MRP`, `${r.no} created. Next, run MRP again`))} />}
      {ship && <FormModal title={t(`出貨 ${ship.no}`, `Ship ${ship.no}`)} submit={t('確認出貨', 'Confirm shipment')} onClose={() => setShip(null)}
        intro={t(`未交 ${ship.qty - ship.shipped}，現有庫存 ${ship.on_hand}。可以分批出貨。`, `${ship.qty - ship.shipped} open, ${ship.on_hand} in stock. Partial shipments are fine.`)}
        fields={[{ key: 'qty', label: t('出貨數量', 'Quantity'), type: 'number', value: Math.min(ship.qty - ship.shipped, ship.on_hand), min: 1, step: '1' }]}
        onSubmit={v => act(`/sales-orders/${ship.id}/ship`, v, t(`${ship.no} 已出貨`, `${ship.no} shipped`))} />}
    </Page>
  );
}

export function Purchasing() {
  const t = useT();
  const name = useName();
  const { act, lang } = useShell();
  const pos = useData<Row[]>('/purchase-orders');
  const [line, setLine] = useState<Row | null>(null);
  const [closed, setClosed] = useState(false);
  const [busy, run] = useBusy();
  return (
    <Page title={t('採購收貨', 'Purchasing')}
      actions={<label className="check"><input type="checkbox" checked={closed} onChange={e => setClosed(e.target.checked)} />{t('顯示已結案', 'Show closed')}</label>}
      note={t('採購單由 MRP 的採購建議轉入，同一家供應商會合併成一張。收貨時同步做進料檢驗（IQC）：合格品入庫，退貨不入庫，仍算在供應商未交量裡。',
        'Purchase orders come from MRP suggestions, one per supplier. Receiving includes incoming inspection: accepted parts enter stock, rejected parts stay on order.')}>
      <Load of={pos}>{() => {
        const rows = pos.data!.filter(p => closed || p.status === 'OPEN');
        return rows.length ? (
          <Table label={t('採購單', 'Purchase orders')} head={[t('採購單', 'PO'), t('供應商', 'Supplier'), t('料件', 'Item'), [t('數量', 'Qty')], [t('已收', 'Received')], [t('累計退貨', 'Rejected')], [t('單價', 'Price')], t('交期', 'Due'), t('狀態', 'Status'), '']}>
            {rows.flatMap(p => p.lines.map((l: Row, i: number) => (
              <tr key={l.id} className={l.received < l.qty ? '' : 'done'}>
                <td>{i === 0 && <b>{p.no}</b>}</td><td>{i === 0 && name(p, 'supplier')}</td><td><Item r={l} /></td>
                <td className="n">{qty(l.qty)} <small>{l.uom}</small></td><td className="n">{qty(l.received)}</td><td className="n">{l.rejected ? qty(l.rejected) : ''}</td><td className="n">{cash(l.price)}</td><td>{day(l.due_date)}</td>
                <td>{l.received >= l.qty ? <Tag tone="ok">{t('已收齊', 'Received')}</Tag> : l.overdue ? <Tag tone="bad">{t('逾期', 'Overdue')}</Tag> : <Tag tone="run">{t('在途', 'On order')}</Tag>}</td>
                <td className="row-actions">{l.received < l.qty && <button disabled={busy} onClick={() => setLine({ ...l, no: p.no })}>{t('收貨', 'Receive')}</button>}</td>
              </tr>
            )))}
          </Table>) : <p className="empty">{t('沒有未結案的採購單。到 MRP 頁把採購建議轉單。', 'No open purchase orders. Convert buy suggestions on the MRP page.')}</p>;
      }}</Load>
      {line && <FormModal title={t(`收貨 ${line.no}・${line.sku}`, `Receive ${line.no}, ${line.sku}`)} submit={t('確認收貨', 'Confirm receipt')} onClose={() => setLine(null)}
        intro={t(`未交 ${qty(line.qty - line.received)} ${line.uom}`, `${qty(line.qty - line.received)} ${line.uom} open`)}
        fields={[
          { key: 'good', label: t('合格入庫', 'Accepted'), type: 'number', value: Math.round((line.qty - line.received) * 1000) / 1000 },
          { key: 'rejected', label: t('不合格退貨', 'Rejected'), type: 'number', value: 0 },
          { key: 'reason', label: t('不良原因（有退貨時必填）', 'Reason (required if rejecting)'), type: 'select', options: reasonOptions(lang) },
        ]}
        onSubmit={async v => { let ok = false; await run(async () => { ok = await act(`/po-lines/${line.id}/receive`, v, t(`${line.sku} 已收貨`, `${line.sku} received`)); }); return ok; }} />}
    </Page>
  );
}
