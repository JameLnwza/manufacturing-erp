import { useState } from 'react';
import { cash, day, type Field, FormModal, Item, Load, Page, qty, num, reasonOptions, Table, Tag, useBusy, useData, useName, useShell, useT, type Row } from '../lib.tsx';

const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);

export function Sales() {
  const t = useT();
  const name = useName();
  const { act, say } = useShell();
  const orders = useData<Row[]>('/sales-orders');
  const items = useData<Row[]>('/items');
  const partners = useData<Row[]>('/partners');
  const [adding, setAdding] = useState(false);
  const [ship, setShip] = useState<Row | null>(null);
  return (
    <Page title={t('銷售訂單', 'Sales orders')}
      actions={<button className="primary" disabled={!items.data || !partners.data} onClick={() => partners.data!.some(p => p.kind === 'CUSTOMER') && items.data!.length ? setAdding(true) : say(t('請先到「基本資料」建立客戶，並到「料件」建立產品。', 'First add a customer in Setup and a product in Items.'), true)}>{t('新增訂單', 'New order')}</button>}
      note={t('銷售訂單是「獨立需求」的來源：客戶要什麼、要多少、什麼時候要。新增訂單後，到 MRP 頁重新計算，就會看到它一路展開成工單和採購建議。',
        'Sales orders are independent demand: what the customer wants, how many, and when. Add one, then run MRP to see it turn into work orders and purchases.')}>
      <Load of={orders}>{() => (
        <Table label={t('銷售訂單', 'Sales orders')} head={[t('訂單', 'Order'), t('客戶', 'Customer'), t('產品', 'Product'), [t('數量', 'Qty')], [t('已出貨', 'Shipped')], [t('現有庫存', 'On hand')], [t('金額', 'Value')], t('交期', 'Due'), t('狀態', 'Status'), '']}>
          {orders.data!.map(o => (
            <tr key={o.id} className={o.status === 'OPEN' ? '' : 'done'}>
              <td><b>{o.no}</b></td><td>{name(o, 'customer')}{o.customer_ref && <small> {o.customer_ref}</small>}</td><td><Item r={o} /></td>
              <td className="n">{qty(o.qty)}</td><td className="n">{qty(o.shipped)}</td><td className="n">{o.status === 'OPEN' ? qty(o.on_hand) : ''}</td><td className="n">{cash(o.qty * o.price)}</td><td>{day(o.due_date)}</td>
              <td>{o.status === 'CANCELLED' ? <Tag tone="idle">{t('已取消', 'Cancelled')}</Tag>
                : o.status === 'CLOSED' ? (o.closed_date > o.due_date ? <Tag tone="warn">{t('遲交結案', 'Shipped late')}</Tag> : <Tag tone="ok">{t('準時結案', 'Shipped on time')}</Tag>)
                : o.overdue ? <Tag tone="bad">{t('逾期', 'Overdue')}</Tag> : o.at_risk ? <Tag tone="bad">{t('可能遲交', 'At risk')}</Tag> : <Tag tone="run">{t('未交', 'Open')}</Tag>}</td>
              <td className="row-actions">{o.status === 'OPEN' && <>
                <button disabled={o.on_hand <= 0} title={o.on_hand <= 0 ? t('沒有庫存', 'No stock') : undefined} onClick={() => setShip(o)}>{t('出貨', 'Ship')}</button>
                <button className="quiet" onClick={() => confirm(t(`確定取消 ${o.no} 尚未出貨的 ${qty(o.qty - o.shipped)}？取消後不能復原。`, `Cancel the ${qty(o.qty - o.shipped)} not yet shipped on ${o.no}? This cannot be undone.`)) && act(`/sales-orders/${o.id}/cancel`, {}, t(`${o.no} 已取消`, `${o.no} cancelled`))}>{o.shipped ? t('取消餘量', 'Cancel rest') : t('取消', 'Cancel')}</button>
              </>}</td>
            </tr>
          ))}
        </Table>
      )}</Load>
      {adding && <FormModal title={t('新增訂單', 'New order')} submit={t('建立訂單', 'Create order')} onClose={() => setAdding(false)}
        fields={[
          { key: 'customer_id', label: t('客戶', 'Customer'), type: 'select', options: partners.data!.filter(p => p.kind === 'CUSTOMER').map(p => [p.id, `${p.code} ${name(p)}`]) },
          { key: 'customer_ref', label: t('客戶訂單號（可不填）', 'Customer reference (optional)'), optional: true }]}
        lines={{ add: t('加一個品項', 'Add line'), cols: lineCols(t, name, items.data!, t('單價', 'Price'), t('交期', 'Due date')), rows: [first(items.data!, 'price')], onPick: (k, v) => (k === 'item_id' ? { price: items.data!.find(i => String(i.id) === v)?.price } : {}) }}
        onSubmit={v => act('/sales-orders', v, r => t(`${r.no} 已建立，接著重新執行 MRP`, `${r.no} created. Next, run MRP again`))} />}
      {ship && <FormModal title={t(`出貨 ${ship.no}`, `Ship ${ship.no}`)} submit={t('確認出貨', 'Confirm shipment')} onClose={() => setShip(null)}
        intro={t(`未交 ${qty(ship.qty - ship.shipped)}，現有庫存 ${ship.on_hand}。可以分批出貨。`, `${qty(ship.qty - ship.shipped)} open, ${ship.on_hand} in stock. Partial shipments are fine.`)}
        fields={[{ key: 'qty', label: t('出貨數量', 'Quantity'), type: 'number', value: Math.min(Math.round((ship.qty - ship.shipped) * 1000) / 1000, ship.on_hand) }]}
        onSubmit={v => act(`/sales-orders/${ship.id}/ship`, v, t(`${ship.no} 已出貨`, `${ship.no} shipped`))} />}
    </Page>
  );
}

const lineCols = (t: (zh: string, en: string) => string, name: (r: Row) => string, items: Row[], price: string, due: string): Field[] => [
  { key: 'item_id', label: t('料件', 'Item'), type: 'select', options: items.map(i => [i.id, `${i.sku} ${name(i)}`]) },
  { key: 'qty', label: t('數量', 'Quantity'), type: 'number' }, { key: 'price', label: price, type: 'number', optional: true }, { key: 'due_date', label: due, type: 'date', min: today() }];
const first = (items: Row[], price: string): Row => ({ item_id: items[0]?.id, price: items[0]?.[price] });

export function Purchasing() {
  const t = useT();
  const name = useName();
  const { act, lang, say } = useShell();
  const items = useData<Row[]>('/items');
  const partners = useData<Row[]>('/partners');
  const [adding, setAdding] = useState(false);
  const pos = useData<Row[]>('/purchase-orders');
  const [line, setLine] = useState<Row | null>(null);
  const [closed, setClosed] = useState(false);
  const [busy, run] = useBusy();
  const buyable = (items.data ?? []).filter(i => i.type === 'RM');
  return (
    <Page title={t('採購收貨', 'Purchasing')}
      actions={<><label className="check"><input type="checkbox" checked={closed} onChange={e => setClosed(e.target.checked)} />{t('顯示已結案', 'Show closed')}</label>
        <button className="primary" disabled={!items.data || !partners.data} onClick={() => partners.data!.some(p => p.kind === 'SUPPLIER') && buyable.length ? setAdding(true) : say(t('請先到「基本資料」建立供應商，並到「料件」建立採購件。', 'First add a supplier in Setup and a purchased item in Items.'), true)}>{t('新增採購單', 'New purchase order')}</button></>}
      note={t('採購單由 MRP 的採購建議轉入，同一家供應商會合併成一張。收貨時同步做進料檢驗（IQC）：合格品入庫，退貨不入庫，仍算在供應商未交量裡。',
        'Purchase orders come from MRP suggestions, one per supplier. Receiving includes incoming inspection: accepted parts enter stock, rejected parts stay on order.')}>
      <Load of={pos}>{() => {
        const rows = pos.data!.filter(p => closed || p.status === 'OPEN');
        return rows.length ? (
          <Table label={t('採購單', 'Purchase orders')} head={[t('採購單', 'PO'), t('供應商', 'Supplier'), t('料件', 'Item'), [t('數量', 'Qty')], [t('已收', 'Received')], [t('累計退貨', 'Rejected')], [t('單價', 'Price')], t('交期', 'Due'), t('狀態', 'Status'), '']}>
            {rows.flatMap(p => p.lines.map((l: Row, i: number) => (
              <tr key={l.id} className={l.open ? '' : 'done'}>
                <td>{i === 0 && <b>{p.no}</b>}</td><td>{i === 0 && name(p, 'supplier')}</td><td><Item r={l} /></td>
                <td className="n">{qty(l.qty)} <small>{l.uom}</small></td><td className="n">{qty(l.received)}</td><td className="n">{l.rejected ? qty(l.rejected) : ''}</td><td className="n">{num(l.price, 2)}</td><td>{day(l.due_date)}</td>
                <td>{l.received >= l.qty ? <Tag tone="ok">{t('已收齊', 'Received')}</Tag> : l.closed ? <Tag tone="idle">{t('餘量已取消', 'Rest cancelled')}</Tag> : l.overdue ? <Tag tone="bad">{t('逾期', 'Overdue')}</Tag> : <Tag tone="run">{t('在途', 'On order')}</Tag>}</td>
                <td className="row-actions">{l.open && <><button disabled={busy} onClick={() => setLine({ ...l, no: p.no })}>{t('收貨', 'Receive')}</button>
                  <button className="quiet" onClick={() => confirm(t(`確定取消 ${p.no} ${l.sku} 未交的 ${qty(l.qty - l.received)}？`, `Cancel the ${qty(l.qty - l.received)} still open on ${p.no} ${l.sku}?`)) && act(`/po-lines/${l.id}/close`, {}, t('已取消餘量', 'Rest cancelled'))}>{t('取消', 'Cancel')}</button></>}</td>
              </tr>
            )))}
          </Table>) : <p className="empty">{t('沒有未結案的採購單。到 MRP 頁把採購建議轉單。', 'No open purchase orders. Convert buy suggestions on the MRP page.')}</p>;
      }}</Load>
      {adding && <FormModal title={t('新增採購單', 'New purchase order')} submit={t('建立採購單', 'Create purchase order')} onClose={() => setAdding(false)}
        fields={[{ key: 'supplier_id', label: t('供應商', 'Supplier'), type: 'select', options: partners.data!.filter(p => p.kind === 'SUPPLIER').map(p => [p.id, `${p.code} ${name(p)}`]) }]}
        lines={{ add: t('加一個品項', 'Add line'), cols: lineCols(t, name, buyable, t('單價', 'Price'), t('到貨日', 'Delivery date')), rows: [first(buyable, 'std_cost')], onPick: (k, v) => (k === 'item_id' ? { price: buyable.find(i => String(i.id) === v)?.std_cost } : {}) }}
        onSubmit={v => act('/purchase-orders', v, r => t(`${r.no} 已建立`, `${r.no} created`))} />}
      {line && <FormModal title={t(`收貨 ${line.no}・${line.sku}`, `Receive ${line.no}, ${line.sku}`)} submit={t('確認收貨', 'Confirm receipt')} onClose={() => setLine(null)}
        intro={t(`未交 ${qty(line.qty - line.received)} ${line.uom}`, `${qty(line.qty - line.received)} ${line.uom} open`)}
        fields={[
          { key: 'good', label: t('合格入庫', 'Accepted'), type: 'number', value: Math.round((line.qty - line.received) * 1000) / 1000 },
          { key: 'rejected', label: t('不合格退貨', 'Rejected'), type: 'number', value: 0 },
          { key: 'reason', label: t('不良原因（有退貨時必填）', 'Reason (required if rejecting)'), type: 'select', optional: true, options: reasonOptions(lang) },
        ]}
        onSubmit={async v => { let ok = false; await run(async () => { ok = await act(`/po-lines/${line.id}/receive`, v, t(`${line.sku} 已收貨`, `${line.sku} received`)); }); return ok; }} />}
    </Page>
  );
}
