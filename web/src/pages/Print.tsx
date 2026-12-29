import { useState, type ReactNode } from 'react';
import { cash, Load, num, Page, qty, Table, useData, useName, useT, type Row } from '../lib.tsx';

/** Paper documents. Everything outside the sheet is hidden when printing. */
function Sheet({ title, no, date, partner, partnerLabel, extra, lines, prices, signs, note }: {
  title: string; no: string; date: string; partner: Row; partnerLabel: string; extra?: [string, string][]; lines: Row[]; prices: boolean; signs: [string, string]; note?: ReactNode;
}) {
  const t = useT();
  const name = useName();
  const own = useData('/settings').data;
  const contact = (r?: Row) => [r?.tax_id && t(`統編 ${r.tax_id}`, `Tax ID ${r.tax_id}`), r?.phone, r?.address].filter(Boolean).join('　');
  const total = lines.reduce((n, l) => n + l.qty * l.price, 0);
  return (
    <article className="sheet">
      <header>
        <div><h1>{own?.factory_name ?? t('（請到「基本資料」填寫工廠名稱）', '(Enter your factory name in Setup)')}</h1><p>{contact(own)}</p></div>
        <div className="doc"><h2>{title}</h2><p>{no}</p><p>{date}</p></div>
      </header>
      <dl><dt>{partnerLabel}</dt><dd><b>{name(partner, 'who')}</b></dd>
        {contact(partner) && <><dt>{t('聯絡資料', 'Contact')}</dt><dd>{contact(partner)}</dd></>}
        {extra?.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <Table label={title} head={[t('料號', 'SKU'), t('品名', 'Description'), [t('數量', 'Qty')], ...(prices ? [[t('單價', 'Price')], [t('金額', 'Amount')]] as [string][] : []), ...(lines[0]?.due_date ? [t('交期', 'Due')] : [])]}>
        {lines.map((l, i) => <tr key={i}><td>{l.sku}</td><td>{name(l)}</td><td className="n">{qty(l.qty)} {l.uom}</td>{prices && <><td className="n">{num(l.price, 2)}</td><td className="n">{num(l.qty * l.price)}</td></>}{l.due_date && <td>{l.due_date}</td>}</tr>)}
        {prices && <tr className="strong"><td colSpan={4}>{t('合計', 'Total')}</td><td className="n">{cash(total)}</td>{lines[0]?.due_date && <td />}</tr>}
      </Table>
      {note}
      <div className="sign">{signs.map(x => <p key={x}>{x}</p>)}</div>
    </article>
  );
}

function PriceSwitch({ on, set }: { on: boolean; set: (v: boolean) => void }) {
  const t = useT();
  return <label className="check"><input type="checkbox" checked={on} onChange={e => set(e.target.checked)} />{t('顯示金額', 'Show prices')}</label>;
}

export function PrintDelivery({ id }: { id: string }) {
  const t = useT();
  const d = useData(`/sales-orders/${id}/deliveries`);
  const [prices, setPrices] = useState(true);
  const [picked, setPicked] = useState('');
  return <Load of={d}>{() => {
    const o = d.data;
    const dates = [...new Set(o.lines.map((l: Row) => l.date))] as string[];
    const date = dates.includes(picked) ? picked : dates[0];
    return <Page title={t(`出貨單 ${o.no}`, `Delivery note ${o.no}`)} actions={<><a href="#/sales">{t('回銷售訂單', 'Back to orders')}</a>
      {dates.length > 1 && <select aria-label={t('出貨日期', 'Delivery date')} value={date} onChange={e => setPicked(e.target.value)}>{dates.map(x => <option key={x}>{x}</option>)}</select>}
      <PriceSwitch on={prices} set={setPrices} /><button className="primary" disabled={!date} onClick={() => print()}>{t('列印', 'Print')}</button></>}>
      {date ? <Sheet title={t('出貨單', 'Delivery note')} no={o.no} date={date} partner={{ ...o, who: o.customer, who_en: o.customer_en }} partnerLabel={t('客戶', 'Customer')} prices={prices}
        extra={o.customer_ref ? [[t('客戶訂單號', 'Your reference'), o.customer_ref]] : []} lines={o.lines.filter((l: Row) => l.date === date)} signs={[t('出貨人', 'Shipped by'), t('客戶簽收', 'Received by')]} />
        : <p className="empty">{t('這張訂單還沒有出貨。', 'Nothing has been shipped on this order.')}</p>}
    </Page>;
  }}</Load>;
}

export function PrintPurchase({ id }: { id: string }) {
  const t = useT();
  const d = useData<Row[]>('/purchase-orders');
  const [prices, setPrices] = useState(true);
  return <Load of={d}>{() => {
    const o = d.data!.find(p => String(p.id) === id);
    if (!o) return <p className="empty">{t('找不到這張採購單。', 'Purchase order not found.')}</p>;
    return <Page title={t(`採購單 ${o.no}`, `Purchase order ${o.no}`)} actions={<><a href="#/purchasing">{t('回採購收貨', 'Back to purchasing')}</a><PriceSwitch on={prices} set={setPrices} /><button className="primary" onClick={() => print()}>{t('列印', 'Print')}</button></>}>
      <Sheet title={t('採購單', 'Purchase order')} no={o.no} date={o.order_date} partner={{ ...o, who: o.supplier, who_en: o.supplier_en }} partnerLabel={t('供應商', 'Supplier')} prices={prices} lines={o.lines}
        signs={[t('採購人', 'Ordered by'), t('供應商確認', 'Supplier confirmation')]} />
    </Page>;
  }}</Load>;
}
