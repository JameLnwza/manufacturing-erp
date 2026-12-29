import { useState } from 'react';
import { cash, day, FormModal, Item, Load, num, Page, qty, Table, Tag, useData, useName, useShell, useT, type Field, type Row } from '../lib.tsx';

const useTypes = (): Record<string, string> => { const t = useT(); return { FG: t('成品', 'Finished good'), SA: t('半成品', 'Sub-assembly'), RM: t('採購件', 'Purchased') }; };

function itemFields(t: (zh: string, en: string) => string, suppliers: Row[], i?: Row): Field[] {
  const type = i?.type;
  return [
    { key: 'sku', label: t('料號', 'SKU'), value: i?.sku }, { key: 'name', label: t('品名', 'Name'), value: i?.name },
    ...(i ? [] : [{ key: 'type', label: t('類型', 'Type'), type: 'select' as const, options: [['RM', t('採購件（買來的材料、零件）', 'Purchased part')], ['SA', t('半成品（自己做，用在別的產品裡）', 'Sub-assembly (made, used in other products)')], ['FG', t('成品（自己做，賣給客戶）', 'Finished good (made and sold)')]] as [string, string][], hint: t('建立後不能更改', 'Cannot be changed later') }]),
    { key: 'uom', label: t('單位', 'Unit'), value: i?.uom ?? 'PCS', hint: t('例如 PCS、KG、M、張', 'Such as PCS, KG, M') },
    { key: 'whole', label: t('數量', 'Quantities'), type: 'select', value: i?.whole ?? 1, options: [[1, t('只能是整數', 'Whole numbers only')], [0, t('可以有小數', 'Decimals allowed')]] },
    { key: 'lead_time', label: t('前置時間（工作天）', 'Lead time (workdays)'), type: 'number', value: i?.lead_time ?? 1, step: '1', hint: t('從下單或開工，到拿到貨要幾天', 'Days from ordering or starting until you have it') },
    { key: 'safety_stock', label: t('安全庫存', 'Safety stock'), type: 'number', value: i?.safety_stock ?? 0 },
    { key: 'lot_min', label: t('最小批量', 'Minimum lot'), type: 'number', value: i?.lot_min ?? 0 }, { key: 'lot_multiple', label: t('批量倍數', 'Lot multiple'), type: 'number', value: i?.lot_multiple ?? 0, hint: t('0 表示不限制', '0 means no rule') },
    ...(!type || type === 'RM' ? [{ key: 'std_cost', label: t('標準單價', 'Standard price'), type: 'number' as const, value: i?.std_cost ?? 0, hint: type ? undefined : t('採購件才需要；自製件由 BOM 自動計算', 'Purchased parts only; made items are calculated from the BOM') },
      { key: 'supplier_id', label: t('主要供應商', 'Main supplier'), type: 'select' as const, optional: true, value: i?.supplier_id, options: suppliers.map((s): [number, string] => [s.id, `${s.code} ${s.name}`]) }] : []),
    ...(type !== 'RM' ? [{ key: 'cost_lot', label: t('平常一次做的數量', 'Usual batch size'), type: 'number' as const, value: i?.cost_lot ?? 0, hint: t('自製件才需要。用來把準備工時平均分攤到每一件的成本', 'Made items only. Spreads setup time over the units when costing') }] : []),
    { key: 'price', label: t('售價', 'Selling price'), type: 'number', value: i?.price ?? 0 },
  ];
}
/** The form sends every field; keep only what applies to the item type. */
const clean = ({ whole, std_cost, supplier_id, cost_lot, ...v }: Row, type: string): Row => ({ ...v, whole: Number(whole), ...(type === 'RM' ? { std_cost, supplier_id } : { cost_lot }) });

export function Items() {
  const t = useT();
  const types = useTypes();
  const d = useData<Row[]>('/items');
  const [type, setType] = useState('');
  const [find, setFind] = useState('');
  const [adding, setAdding] = useState(false);
  const partners = useData<Row[]>('/partners');
  const { act } = useShell();
  const name = useName();
  return (
    <Page title={t('料件・BOM・庫存', 'Items, BOM, stock')}
      note={t('可用量＝現有庫存＋在途／在製－已被訂單與工單預定的量。點料號可以看 BOM、途程、成本和庫存異動帳。', 'Available = on hand + on order − reserved. Open an item for its BOM, routing, cost and stock ledger.')}
      actions={<><input type="search" placeholder={t('搜尋料號或品名', 'Search')} aria-label={t('搜尋料號或品名', 'Search')} value={find} onChange={e => setFind(e.target.value)} /><div className="seg" role="group" aria-label={t('篩選', 'Filter')}>{[['', t('全部', 'All')], ...Object.entries(types)].map(([k, l]) => <button key={k} aria-pressed={type === k} onClick={() => setType(k)}>{l}</button>)}</div><button className="primary" disabled={!partners.data} onClick={() => setAdding(true)}>{t('新增料件', 'New item')}</button></>}>
      <Load of={d}>{() => !d.data!.length ? <p className="empty">{t('還沒有料件。先建立採購件，再建立成品並設定它的 BOM。資料多的話，可以到「基本資料」用 Excel 匯入。', 'No items yet. Add purchased parts first, then a finished good with its BOM. For many items, import from Excel in Setup.')}</p> : <Table label={t('料件', 'Items')} head={[t('料件', 'Item'), t('類型', 'Type'), [t('現有', 'On hand')], [t('在途／在製', 'On order')], [t('已預定', 'Reserved')], [t('可用量', 'Available')], [t('安全庫存', 'Safety')], [t('單位成本', 'Unit cost')], [t('庫存金額', 'Value')], '']}>
        {d.data!.filter(i => (!type || i.type === type) && `${i.sku} ${name(i)}`.toLowerCase().includes(find.trim().toLowerCase())).map(i => { const avail = i.on_hand + i.on_order - i.reserved; return <tr key={i.id}>
          <td><Item r={i} id={i.id} /></td><td>{types[i.type]}</td><td className="n">{qty(i.on_hand)} <small>{i.uom}</small></td><td className="n">{i.on_order ? qty(i.on_order) : ''}</td><td className="n">{i.reserved ? qty(i.reserved) : ''}</td><td className={avail < 0 ? 'n neg' : 'n'}>{qty(avail)}</td><td className="n">{qty(i.safety_stock)}</td><td className="n">{num(i.type === 'RM' ? i.avg_cost : i.std_cost, 2)}</td><td className="n">{cash(i.value)}</td>
          <td>{i.on_hand < i.safety_stock && <Tag tone="warn">{t('低於安全庫存', 'Below safety')}</Tag>}</td></tr>; })}
      </Table>}</Load>
      {adding && <FormModal title={t('新增料件', 'New item')} submit={t('建立料件', 'Create item')} onClose={() => setAdding(false)} fields={itemFields(t, partners.data!.filter(p => p.kind === 'SUPPLIER'))}
        onSubmit={async v => { let id = 0; const ok = await act('/items', { type: v.type, ...clean(v, v.type) }, r => { id = r.id; return t(`${r.sku} 已建立`, `${r.sku} created`); }); if (ok && v.type !== 'RM') location.hash = `#/items/${id}`; return ok; }} />}
    </Page>
  );
}

export function ItemDetail({ id }: { id: string }) {
  const t = useT();
  const name = useName();
  const types = useTypes();
  const { act } = useShell();
  const d = useData(`/items/${id}`);
  const [form, setForm] = useState<'edit' | 'count' | 'bom' | 'routing' | null>(null);
  const items = useData<Row[]>('/items');
  const partners = useData<Row[]>('/partners');
  const centers = useData<Row[]>('/work-centers');
  const { say } = useShell();
  const moves: Record<string, string> = {
    OPENING: t('期初', 'Opening'), PO_RECEIPT: t('採購入庫', 'PO receipt'), WO_ISSUE: t('工單領料', 'Issued to work order'), WO_RECEIPT: t('完工入庫', 'Production receipt'), SHIPMENT: t('銷售出貨', 'Shipment'), RETURN: t('客戶退貨', 'Customer return'), ADJUST: t('盤點調整', 'Count adjustment'),
  };
  return <Load of={d}>{() => {
    const i = d.data;
    const made = i.type !== 'RM';
    return (
      <Page title={`${i.sku} ${name(i)}`} actions={<><a href="#/items">{t('所有料件', 'All items')}</a><button onClick={() => setForm('count')}>{t('盤點', 'Count stock')}</button><button onClick={() => setForm('edit')}>{t('修改', 'Edit')}</button><button className="quiet" onClick={async () => { if (confirm(t(`確定刪除 ${i.sku}？`, `Delete ${i.sku}?`)) && await act(`/items/${i.id}`, {}, t(`${i.sku} 已刪除`, `${i.sku} deleted`), 'DELETE')) location.hash = '#/items'; }}>{t('刪除', 'Delete')}</button></>}>
        <dl className="facts">{([
          [t('類型', 'Type'), types[i.type]], [t('現有庫存', 'On hand'), `${qty(i.on_hand)} ${i.uom}`], [t('安全庫存', 'Safety stock'), qty(i.safety_stock)], [t('前置時間', 'Lead time'), t(`${i.lead_time} 工作天`, `${i.lead_time} workdays`)],
          [t('批量', 'Lot size'), t(`最少 ${qty(i.lot_min)}，倍數 ${qty(i.lot_multiple)}`, `min ${qty(i.lot_min)}, multiple ${qty(i.lot_multiple)}`)],
          [t('標準成本', 'Standard cost'), made ? t(`${num(i.std_cost, 2)}（料 ${num(i.std_material, 2)}＋工費 ${num(i.std_labor, 2)}）`, `${num(i.std_cost, 2)} (material ${num(i.std_material, 2)} + labor ${num(i.std_labor, 2)})`) : num(i.std_cost, 2)],
          ...(made ? [] : [[t('實際平均進價', 'Average price paid'), num(i.avg_cost, 2)]]),
          ...(i.price ? [[t('售價／毛利率', 'Price / margin'), `${cash(i.price)} / ${Math.round((1 - i.std_cost / i.price) * 100)}%`]] : []), ...(i.supplier ? [[t('供應商', 'Supplier'), name(i, 'supplier')]] : []),
        ] as [string, string][]).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        {made && !i.cost_lot && i.lot_min <= 1 && i.routing.some((r: Row) => r.setup_min > 0) && <p className="banner">{t('準備工時目前整個算在一件上，單位成本會偏高。請按「修改」，填寫「平常一次做的數量」。', 'All setup time is charged to a single unit, so the unit cost is too high. Choose Edit and enter the usual batch size.')}</p>}
        {!made && Math.abs(i.avg_cost - i.std_cost) > i.std_cost * 0.02 && <p className="banner">{t(`實際平均進價 ${num(i.avg_cost, 2)}，標準單價還是 ${num(i.std_cost, 2)}。產品成本是用標準單價算的。`, `The average price paid is ${num(i.avg_cost, 2)}, but the standard is still ${num(i.std_cost, 2)}. Product costs use the standard.`)} <button onClick={() => act(`/items/${i.id}`, { std_cost: Math.round(i.avg_cost * 100) / 100 }, t('標準單價已更新，產品成本已重算', 'Standard price updated and product costs recalculated'), 'PATCH')}>{t('更新標準單價', 'Update standard')}</button></p>}
        {made && <section><div className="section-head"><h2>{t('多階 BOM（每 1 單位用量，含損耗）', 'Multi-level BOM (per unit, scrap included)')}</h2><button disabled={!items.data} onClick={() => setForm('bom')}>{t('編輯 BOM', 'Edit BOM')}</button></div>
          {!i.bom.length ? <p className="empty">{t('還沒有 BOM。按「編輯 BOM」加入做這個料件要用的材料。', 'No BOM yet. Add the materials needed to make this item.')}</p> : <Table label="BOM" head={[t('階', 'Level'), t('料件', 'Item'), t('類型', 'Type'), [t('單階用量', 'Qty per parent')], [t('損耗率', 'Scrap')], [t('累計用量', 'Total qty')], [t('累計成本', 'Total cost')]]}>
            {i.bom.map((b: Row, n: number) => <tr key={n}><td>{b.level}</td><td style={{ paddingLeft: (b.level - 1) * 24 + 12 }}><Item r={b} /></td><td>{types[b.type]}</td><td className="n">{qty(b.qty)} <small>{b.uom}</small></td><td className="n">{b.scrap_pct ? b.scrap_pct + '%' : ''}</td><td className="n">{qty(b.total)}</td><td className="n">{num(b.cost, 2)}</td></tr>)}
          </Table>}</section>}
        {made && <section><div className="section-head"><h2>{t('途程', 'Routing')}</h2><button disabled={!centers.data} onClick={() => centers.data!.length ? setForm('routing') : say(t('請先到「基本資料」建立至少一個工作站。', 'First add a work center in Setup.'), true)}>{t('編輯途程', 'Edit routing')}</button></div>
          {!i.routing.length ? <p className="empty">{t('還沒有途程。至少要有一道工序，才能開工單。', 'No routing yet. A work order needs at least one operation.')}</p> : <Table label={t('途程', 'Routing')} head={[t('序', 'Seq'), t('工序', 'Operation'), t('工作站', 'Work center'), [t('準備（分）', 'Setup min')], [t('單件（分）', 'Run min')], [t('費率／時', 'Rate per hour')]]}>
            {i.routing.map((r: Row) => <tr key={r.seq}><td>{r.seq}</td><td>{name(r)}</td><td>{r.code} {name(r, 'wc')}</td><td className="n">{r.setup_min}</td><td className="n">{r.run_min}</td><td className="n">{cash(r.rate)}</td></tr>)}
          </Table>}</section>}
        {i.where_used.length > 0 && <section><h2>{t('用在哪些產品', 'Where used')}</h2><ul className="plain">{i.where_used.map((w: Row) => <li key={w.id}><Item r={w} id={w.id} /> × {qty(w.qty)}</li>)}</ul></section>}
        <section><h2>{t('庫存異動帳（最近 60 筆）', 'Stock ledger (latest 60)')}</h2>
          <Table label={t('庫存異動帳', 'Stock ledger')} head={[t('日期', 'Date'), t('異動', 'Type'), t('單據', 'Document'), [t('數量', 'Qty')], [t('結存', 'Balance')], t('備註', 'Note')]}>
            {i.moves.map((m: Row) => <tr key={m.id}><td>{day(m.date)}</td><td>{moves[m.type]}</td><td>{['OPENING', 'COUNT'].includes(m.ref) ? '' : m.ref}</td><td className="n">{m.qty > 0 ? '+' : ''}{qty(m.qty)}</td><td className="n">{qty(m.balance)}</td><td>{m.note}</td></tr>)}
          </Table></section>
        {form === 'edit' && partners.data && <FormModal title={t('修改料件', 'Edit item')} submit={t('儲存', 'Save')} fields={itemFields(t, partners.data.filter(p => p.kind === 'SUPPLIER'), i)} onClose={() => setForm(null)}
          intro={t('前置時間、庫存或批量改了之後，要重新執行 MRP。', 'After changing lead time, stock or lot rules, run MRP again.')}
          onSubmit={v => act(`/items/${i.id}`, clean(v, i.type), t('已儲存', 'Saved'), 'PATCH')} />}
        {form === 'bom' && items.data && <FormModal title={t(`${i.sku} 的 BOM`, `BOM of ${i.sku}`)} submit={t('儲存 BOM', 'Save BOM')} onClose={() => setForm(null)} fields={[]}
          intro={t(`做 1 ${i.uom} 的 ${name(i)}，要用哪些料？已經開立的工單不受影響。`, `What does 1 ${i.uom} of ${name(i)} need? Existing work orders are not affected.`)}
          lines={{ min: 0, add: t('加一種料', 'Add part'), rows: i.bom.length ? i.bom.filter((b: Row) => b.level === 1).map((b: Row) => ({ component_id: b.id, qty: b.qty, scrap_pct: b.scrap_pct })) : [{}],
            cols: [{ key: 'component_id', label: t('料件', 'Item'), type: 'select', options: items.data.filter(x => x.id !== i.id).map(x => [x.id, `${x.sku} ${name(x)} (${x.uom})`]) }, { key: 'qty', label: t('單位用量', 'Quantity'), type: 'number' }, { key: 'scrap_pct', label: t('損耗率 %', 'Scrap %'), type: 'number', value: 0 }] }}
          onSubmit={v => act(`/items/${i.id}/bom`, v, t('BOM 已儲存，成本已更新', 'BOM saved and cost updated'))} />}
        {form === 'routing' && centers.data && <FormModal title={t(`${i.sku} 的途程`, `Routing of ${i.sku}`)} submit={t('儲存途程', 'Save routing')} onClose={() => setForm(null)} fields={[]}
          intro={t('照實際順序列出工序。最後一道做完，就會入庫。', 'List operations in order. Finishing the last one puts the item into stock.')}
          lines={{ min: 0, add: t('加一道工序', 'Add operation'), rows: i.routing.length ? i.routing.map((r: Row) => ({ name: r.name, work_center_id: r.work_center_id, setup_min: r.setup_min, run_min: r.run_min })) : [{}],
            cols: [{ key: 'name', label: t('工序名稱', 'Operation') }, { key: 'work_center_id', label: t('工作站', 'Work center'), type: 'select', options: centers.data.map(w => [w.id, `${w.code} ${name(w)}`]) }, { key: 'setup_min', label: t('準備（分）', 'Setup min'), type: 'number', value: 0 }, { key: 'run_min', label: t('單件（分）', 'Run min'), type: 'number', value: 0 }] }}
          onSubmit={v => act(`/items/${i.id}/routing`, v, t('途程已儲存，成本已更新', 'Routing saved and cost updated'))} />}
        {form === 'count' && <FormModal title={t('盤點', 'Count stock')} submit={t('過帳差異', 'Post difference')} onClose={() => setForm(null)}
          intro={t(`帳上數量 ${qty(i.on_hand)}。輸入實際點到的數量，系統會記一筆調整。`, `Book quantity ${qty(i.on_hand)}. Enter what you counted and the difference is posted.`)}
          fields={[{ key: 'counted', label: t('實際數量', 'Counted quantity'), type: 'number', value: i.on_hand }, { key: 'reason', label: t('差異原因（可不填）', 'Why it differs (optional)'), optional: true, hint: t('例如：試做用掉、破損、漏登', 'Such as: used for a sample, damaged, not recorded') }]}
          onSubmit={v => act(`/items/${i.id}/count`, v, r => r.diff ? t(`已調整 ${r.diff}`, `Adjusted by ${r.diff}`) : t('帳實相符，沒有調整', 'Counts match, nothing posted'))} />}
      </Page>
    );
  }}</Load>;
}
