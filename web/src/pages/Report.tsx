import { useState } from 'react';
import { cash, Load, num, Page, pct, qty, Table, useData, useName, useT, useToday, type Row } from '../lib.tsx';
import { Columns } from './Dashboard.tsx';

export function Report() {
  const t = useT();
  const name = useName();
  const now = useToday().slice(0, 7);
  const [picked, setPicked] = useState('');
  const month = picked || now;
  const d = useData(`/reports/${month}`);
  const margin = (r: Row) => pct(r.revenue ? r.profit / r.revenue : null);
  const table = (title: string, first: string, rows: Row[]) => <section><h2>{title}</h2>
    {rows.length ? <Table label={title} head={[first, [t('數量', 'Qty')], [t('營業額', 'Revenue')], [t('成本', 'Cost')], [t('毛利', 'Profit')], [t('毛利率', 'Margin')]]}>
      {rows.map(r => <tr key={r.key}><td><b>{r.key}</b> {name(r)}</td><td className="n">{qty(r.qty)}</td><td className="n">{cash(r.revenue)}</td><td className="n">{cash(r.cost)}</td><td className={r.profit < 0 ? 'n neg' : 'n'}>{cash(r.profit)}</td><td className="n">{margin(r)}</td></tr>)}
    </Table> : <p className="empty">{t('這個月沒有出貨。', 'Nothing shipped this month.')}</p>}</section>;
  return (
    <Page title={t(`月報表 ${month}`, `Monthly report, ${month}`)}
      actions={<><input type="month" aria-label={t('選擇月份', 'Month')} value={month} max={now} onChange={e => setPicked(e.target.value)} /><button onClick={() => print()}>{t('列印', 'Print')}</button></>}
      note={t('營業額以出貨日計算，扣掉當月的客戶退貨。成本是產品出貨時的標準成本，沒有包含房租、運費、稅和自己沒報工的時間，所以毛利不等於賺到的錢。沖銷的紀錄不計入。',
        'Revenue counts on the day goods ship, less returns in the month. Cost is the standard cost at shipment and leaves out rent, freight, tax and time you did not report, so gross profit is not what you earned. Reversed entries are excluded.')}>
      <Load of={d}>{() => {
        const r = d.data;
        const kpis: [string, string, string][] = [
          [t('營業額', 'Revenue'), cash(r.revenue), r.returns ? t(`已扣退貨 ${cash(r.returns)}`, `after returns of ${cash(r.returns)}`) : t('沒有退貨', 'no returns')],
          [t('毛利', 'Gross profit'), cash(r.profit), t(`毛利率 ${margin(r)}`, `margin ${margin(r)}`)],
          [t('進貨金額', 'Purchases received'), cash(r.purchases), t('依實際單價', 'at the price paid')],
          [t('成品入庫', 'Finished goods made'), num(r.made), t(`報工 ${num(r.minutes / 60, 1)} 小時，報廢 ${num(r.scrap)} 件`, `${num(r.minutes / 60, 1)} hours reported, ${num(r.scrap)} scrapped`)],
        ];
        return <>
          <dl className="kpis">{kpis.map(([k, v, s]) => <div key={k}><dt>{k}</dt><dd>{v}<small>{s}</small></dd></div>)}</dl>
          {table(t('各客戶', 'By customer'), t('客戶', 'Customer'), r.customers)}
          {table(t('各產品', 'By product'), t('產品', 'Product'), r.products)}
          <section><h2>{t('最近 12 個月營業額', 'Revenue, last 12 months')}</h2><Columns rows={r.months.map((m: Row) => ({ label: m.month.slice(2), value: Math.max(0, Math.round(m.revenue)) }))} /></section>
        </>;
      }}</Load>
    </Page>
  );
}
