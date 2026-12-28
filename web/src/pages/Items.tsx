import { useState } from 'react';
import { cash, day, FormModal, Item, Load, num, Page, qty, Table, Tag, useData, useName, useShell, useT, type Field, type Row } from '../lib.tsx';

const useTypes = (): Record<string, string> => { const t = useT(); return { FG: t('成品', 'Finished good'), SA: t('半成品', 'Sub-assembly'), RM: t('採購件', 'Purchased') }; };

export function Items() {
  const t = useT();
  const types = useTypes();
  const d = useData<Row[]>('/items');
  const [type, setType] = useState('');
  return (
    <Page title={t('料件・BOM・庫存', 'Items, BOM, stock')}
      note={t('可用量＝現有庫存＋在途／在製－已被訂單與工單預定的量。點料號可以看 BOM、途程、成本和庫存異動帳。', 'Available = on hand + on order − reserved. Open an item for its BOM, routing, cost and stock ledger.')}
      actions={<div className="seg" role="group" aria-label={t('篩選', 'Filter')}>{[['', t('全部', 'All')], ...Object.entries(types)].map(([k, l]) => <button key={k} aria-pressed={type === k} onClick={() => setType(k)}>{l}</button>)}</div>}>
      <Load of={d}>{() => <Table label={t('料件', 'Items')} head={[t('料件', 'Item'), t('類型', 'Type'), [t('現有', 'On hand')], [t('在途／在製', 'On order')], [t('已預定', 'Reserved')], [t('可用量', 'Available')], [t('安全庫存', 'Safety')], [t('單位成本', 'Unit cost')], [t('庫存金額', 'Value')], '']}>
        {d.data!.filter(i => !type || i.type === type).map(i => { const avail = i.on_hand + i.on_order - i.reserved; return <tr key={i.id}>
          <td><Item r={i} id={i.id} /></td><td>{types[i.type]}</td><td className="n">{qty(i.on_hand)} <small>{i.uom}</small></td><td className="n">{i.on_order ? qty(i.on_order) : ''}</td><td className="n">{i.reserved ? qty(i.reserved) : ''}</td><td className={avail < 0 ? 'n neg' : 'n'}>{qty(avail)}</td><td className="n">{qty(i.safety_stock)}</td><td className="n">{num(i.std_cost, 2)}</td><td className="n">{cash(i.value)}</td>
          <td>{i.on_hand < i.safety_stock && <Tag tone="warn">{t('低於安全庫存', 'Below safety')}</Tag>}</td></tr>; })}
      </Table>}</Load>
    </Page>
  );
}

export function ItemDetail({ id }: { id: string }) {
  const t = useT();
  const name = useName();
  const types = useTypes();
  const { act } = useShell();
  const d = useData(`/items/${id}`);
  const [form, setForm] = useState<'edit' | 'count' | null>(null);
  const moves: Record<string, string> = {
    OPENING: t('期初', 'Opening'), PO_RECEIPT: t('採購入庫', 'PO receipt'), WO_ISSUE: t('工單領料', 'Issued to work order'), WO_RECEIPT: t('完工入庫', 'Production receipt'), SHIPMENT: t('銷售出貨', 'Shipment'), ADJUST: t('盤點調整', 'Count adjustment'),
  };
  return <Load of={d}>{() => {
    const i = d.data;
    const made = i.type !== 'RM';
    const fields: Field[] = [
      { key: 'lead_time', label: t('前置時間（工作天）', 'Lead time (workdays)'), type: 'number', value: i.lead_time, step: '1' }, { key: 'safety_stock', label: t('安全庫存', 'Safety stock'), type: 'number', value: i.safety_stock },
      { key: 'lot_min', label: t('最小批量', 'Minimum lot'), type: 'number', value: i.lot_min }, { key: 'lot_multiple', label: t('批量倍數', 'Lot multiple'), type: 'number', value: i.lot_multiple },
      ...(made ? [] : [{ key: 'std_cost', label: t('標準單價', 'Standard price'), type: 'number' as const, value: i.std_cost }])];
    return (
      <Page title={`${i.sku} ${name(i)}`} actions={<><a href="#/items">{t('所有料件', 'All items')}</a><button onClick={() => setForm('count')}>{t('盤點', 'Count stock')}</button><button onClick={() => setForm('edit')}>{t('修改計畫參數', 'Edit planning data')}</button></>}>
        <dl className="facts">{([
          [t('類型', 'Type'), types[i.type]], [t('現有庫存', 'On hand'), `${qty(i.on_hand)} ${i.uom}`], [t('安全庫存', 'Safety stock'), qty(i.safety_stock)], [t('前置時間', 'Lead time'), t(`${i.lead_time} 工作天`, `${i.lead_time} workdays`)],
          [t('批量', 'Lot size'), t(`最少 ${qty(i.lot_min)}，倍數 ${qty(i.lot_multiple)}`, `min ${qty(i.lot_min)}, multiple ${qty(i.lot_multiple)}`)],
          [t('標準成本', 'Standard cost'), made ? t(`${num(i.std_cost, 2)}（料 ${num(i.std_material, 2)}＋工費 ${num(i.std_labor, 2)}）`, `${num(i.std_cost, 2)} (material ${num(i.std_material, 2)} + labor ${num(i.std_labor, 2)})`) : num(i.std_cost, 2)],
          ...(i.price ? [[t('售價／毛利率', 'Price / margin'), `${cash(i.price)} / ${Math.round((1 - i.std_cost / i.price) * 100)}%`]] : []), ...(i.supplier ? [[t('供應商', 'Supplier'), name(i, 'supplier')]] : []),
        ] as [string, string][]).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        {i.bom.length > 0 && <section><h2>{t('多階 BOM（每 1 單位用量，含損耗）', 'Multi-level BOM (per unit, scrap included)')}</h2>
          <Table label="BOM" head={[t('階', 'Level'), t('料件', 'Item'), t('類型', 'Type'), [t('單階用量', 'Qty per parent')], [t('損耗率', 'Scrap')], [t('累計用量', 'Total qty')], [t('累計成本', 'Total cost')]]}>
            {i.bom.map((b: Row, n: number) => <tr key={n}><td>{b.level}</td><td style={{ paddingLeft: (b.level - 1) * 24 + 12 }}><Item r={b} /></td><td>{types[b.type]}</td><td className="n">{qty(b.qty)} <small>{b.uom}</small></td><td className="n">{b.scrap_pct ? b.scrap_pct + '%' : ''}</td><td className="n">{qty(b.total)}</td><td className="n">{num(b.cost, 2)}</td></tr>)}
          </Table></section>}
        {i.routing.length > 0 && <section><h2>{t('途程', 'Routing')}</h2>
          <Table label={t('途程', 'Routing')} head={[t('序', 'Seq'), t('工序', 'Operation'), t('工作站', 'Work center'), [t('準備（分）', 'Setup min')], [t('單件（分）', 'Run min')], [t('費率／時', 'Rate per hour')]]}>
            {i.routing.map((r: Row) => <tr key={r.seq}><td>{r.seq}</td><td>{name(r)}</td><td>{r.code} {name(r, 'wc')}</td><td className="n">{r.setup_min}</td><td className="n">{r.run_min}</td><td className="n">{cash(r.rate)}</td></tr>)}
          </Table></section>}
        {i.where_used.length > 0 && <section><h2>{t('用在哪些產品', 'Where used')}</h2><ul className="plain">{i.where_used.map((w: Row) => <li key={w.id}><Item r={w} id={w.id} /> × {qty(w.qty)}</li>)}</ul></section>}
        <section><h2>{t('庫存異動帳（最近 60 筆）', 'Stock ledger (latest 60)')}</h2>
          <Table label={t('庫存異動帳', 'Stock ledger')} head={[t('日期', 'Date'), t('異動', 'Type'), t('單據', 'Document'), [t('數量', 'Qty')], [t('結存', 'Balance')]]}>
            {i.moves.map((m: Row) => <tr key={m.id}><td>{day(m.date)}</td><td>{moves[m.type]}</td><td>{['OPENING', 'COUNT'].includes(m.ref) ? '' : m.ref}</td><td className="n">{m.qty > 0 ? '+' : ''}{qty(m.qty)}</td><td className="n">{qty(m.balance)}</td></tr>)}
          </Table></section>
        {form === 'edit' && <FormModal title={t('修改計畫參數', 'Edit planning data')} submit={t('儲存', 'Save')} fields={fields} onClose={() => setForm(null)}
          intro={t('改完後重新執行 MRP，觀察建議怎麼變。', 'Run MRP again afterwards and see how the suggestions change.')}
          onSubmit={v => act(`/items/${i.id}`, v, t('已儲存', 'Saved'), 'PATCH')} />}
        {form === 'count' && <FormModal title={t('盤點', 'Count stock')} submit={t('過帳差異', 'Post difference')} onClose={() => setForm(null)}
          intro={t(`帳上數量 ${qty(i.on_hand)}。輸入實際點到的數量，系統會記一筆調整。`, `Book quantity ${qty(i.on_hand)}. Enter what you counted and the difference is posted.`)}
          fields={[{ key: 'counted', label: t('實際數量', 'Counted quantity'), type: 'number', value: i.on_hand }]}
          onSubmit={v => act(`/items/${i.id}/count`, v, r => r.diff ? t(`已調整 ${r.diff}`, `Adjusted by ${r.diff}`) : t('帳實相符，沒有調整', 'Counts match, nothing posted'))} />}
      </Page>
    );
  }}</Load>;
}
