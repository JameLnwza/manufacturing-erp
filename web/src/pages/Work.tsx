import { useState } from 'react';
import { cash, day, FormModal, Item, Load, num, Page, qty, Table, Tag, useBusy, useData, useDateField, useName, useReasons, useShell, useT, WoStatus, type Row } from '../lib.tsx';

export function WorkOrders() {
  const t = useT();
  const d = useData<Row[]>('/work-orders');
  const [closed, setClosed] = useState(false);
  const [adding, setAdding] = useState(false);
  const items = useData<Row[]>('/items');
  const { act, say } = useShell();
  const name = useName();
  const made = (items.data ?? []).filter(i => i.type !== 'RM');
  return (
    <Page title={t('生產工單', 'Work orders')}
      actions={<><label className="check"><input type="checkbox" checked={closed} onChange={e => setClosed(e.target.checked)} />{t('顯示已結案', 'Show closed')}</label>
        <button className="primary" disabled={!items.data} onClick={() => made.length ? setAdding(true) : say(t('請先到「料件」建立成品或半成品，並設定 BOM 和途程。', 'First add a finished good or sub-assembly in Items, with its BOM and routing.'), true)}>{t('新增工單', 'New work order')}</button></>}
      note={t('工單（製令）告訴現場做什麼、做多少、何時完成。生命週期是：已計畫 → 下達 → 領料 → 逐道工序報工 → 完工入庫。',
        'A work order tells the shop floor what to make, how many, and by when: planned, released, material issued, each operation reported, finished goods received.')}>
      <Load of={d}>{() => {
        const rows = d.data!.filter(w => closed || !['CLOSED', 'CANCELLED'].includes(w.status));
        return rows.length ? <Table label={t('生產工單', 'Work orders')} head={[t('工單', 'Work order'), t('產品', 'Item'), [t('數量', 'Qty')], [t('良品', 'Good')], [t('報廢', 'Scrap')], t('開工', 'Start'), t('完工', 'Due'), t('狀態', 'Status'), t('提醒', 'Alerts')]}>
          {rows.map(w => <tr key={w.id} className={['CLOSED', 'CANCELLED'].includes(w.status) ? 'done' : ''}>
            <td><a href={`#/work/${w.id}`}><b>{w.no}</b></a></td><td><Item r={w} /></td><td className="n">{qty(w.qty)}</td><td className="n">{qty(w.good)}</td><td className="n">{w.scrap || ''}</td>
            <td>{day(w.start_date)}</td><td>{day(w.due_date)}</td><td><WoStatus s={w.status} /></td>
            <td>{w.overdue && <Tag tone="bad">{t('逾期', 'Overdue')}</Tag>} {w.short > 0 && <Tag tone="warn">{t(`缺 ${w.short} 種料`, `${w.short} short`)}</Tag>}</td>
          </tr>)}
        </Table> : <p className="empty">{t('沒有進行中的工單。到 MRP 頁把自製建議轉單。', 'No open work orders. Convert make suggestions on the MRP page.')}</p>;
      }}</Load>
      {adding && <FormModal title={t('新增工單', 'New work order')} submit={t('建立工單', 'Create work order')} onClose={() => setAdding(false)}
        fields={[{ key: 'item_id', label: t('要做什麼', 'Item'), type: 'select', options: made.map(i => [i.id, `${i.sku} ${name(i)}`]) }, { key: 'qty', label: t('數量', 'Quantity'), type: 'number' },
          { key: 'start_date', label: t('開工日', 'Start'), type: 'date' }, { key: 'due_date', label: t('完工日', 'Finish'), type: 'date' }]}
        onSubmit={v => act('/work-orders', v, r => t(`${r.no} 已建立`, `${r.no} created`))} />}
    </Page>
  );
}

export function WorkOrder({ id }: { id: string }) {
  const t = useT();
  const name = useName();
  const { act } = useShell();
  const reasons = useReasons();
  const dateField = useDateField();
  const [issuing, setIssuing] = useState(false);
  const d = useData(`/work-orders/${id}`);
  const [op, setOp] = useState<Row | null>(null);
  const [busy, run] = useBusy();
  return <Load of={d}>{() => {
    const w = d.data;
    const post = (what: string, msg: string) => run(() => act(`/work-orders/${w.id}/${what}`, {}, msg));
    const steps = w.status === 'CANCELLED' ? ['CANCELLED'] : ['PLANNED', 'RELEASED', 'IN_PROGRESS', 'CLOSED'];
    const running = w.status === 'IN_PROGRESS';
    const left = Math.round((w.qty - w.issued_for) * 1000) / 1000;
    const costs: [string, number, number][] = [
      [t('材料', 'Material'), w.cost.std_material, w.cost.act_material], [t('人工與製費', 'Labor and overhead'), w.cost.std_labor, w.cost.act_labor],
      [t('合計', 'Total'), w.cost.std_material + w.cost.std_labor, w.cost.act_material + w.cost.act_labor]];
    return (
      <Page title={`${w.no}・${name(w)} × ${qty(w.qty)}`} actions={<>
        <a href="#/work">{t('所有工單', 'All work orders')}</a>
        {w.status === 'PLANNED' && <button className="primary" disabled={busy} onClick={() => post('release', t('工單已下達', 'Released'))}>{t('下達工單', 'Release')}</button>}
        {(w.status === 'RELEASED' || (running && left > 0)) && <button className="primary" disabled={busy || !w.possible} onClick={() => setIssuing(true)}>{!w.possible ? t('缺料，無法領料', 'Short of material') : running ? t(`領剩下的料（${qty(left)}）`, `Issue the rest (${qty(left)})`) : t('領料', 'Issue material')}</button>}
        <button onClick={() => print()}>{t('列印', 'Print')}</button>
        {!['CLOSED', 'CANCELLED'].includes(w.status) && <button className="quiet" disabled={busy} onClick={() => confirm(running ? t('提前結案後，剩下的數量不會再生產，已領的材料仍算在這張工單。確定嗎？', 'The rest will not be made, and material already issued stays on this order. Continue?') : t(`確定取消 ${w.no}？`, `Cancel ${w.no}?`)) && post('close', running ? t('已提前結案', 'Closed early') : t('工單已取消', 'Work order cancelled'))}>{running ? t('提前結案', 'Close early') : t('取消工單', 'Cancel order')}</button>}
      </>}>
        <ol className="steps">{steps.map((s, i) => <li key={s} className={i <= steps.indexOf(w.status) ? 'on' : ''}><WoStatus s={s} /></li>)}</ol>
        <p className="muted">{t(`${w.start_date} 開工，${w.due_date} 完工`, `Start ${w.start_date}, due ${w.due_date}`)}{w.pegs && t(`。支援訂單：${w.pegs.split(',').join('、')}`, `. For sales orders: ${w.pegs.split(',').join(', ')}`)}</p>
        {running && left > 0 && <p className="banner">{t(`目前只領了 ${qty(w.issued_for)} 件的料，還有 ${qty(left)} 件沒領。`, `Material was issued for ${qty(w.issued_for)}; ${qty(left)} still to issue.`)}</p>}
        <section><h2>{t('工序與報工', 'Operations')}</h2>
          <Table label={t('工序', 'Operations')} head={[t('序', 'Seq'), t('工序', 'Operation'), t('工作站', 'Work center'), [t('待加工', 'Waiting')], [t('良品', 'Good')], [t('報廢', 'Scrap')], [t('計畫工時（分）', 'Planned min')], [t('實際工時（分）', 'Actual min')], '']}>
            {w.operations.map((o: Row) => <tr key={o.id}><td>{o.seq}</td><td>{name(o)}</td><td>{o.code} {name(o, 'wc')}</td><td className="n">{o.waiting || ''}</td><td className="n">{qty(o.good)}</td><td className="n">{o.scrap || ''}</td><td className="n">{num(o.planned_min)}</td><td className="n">{o.actual_min ? num(o.actual_min) : ''}</td>
              <td className="row-actions">{o.waiting > 0 && <button onClick={() => setOp(o)}>{t('報工', 'Report')}</button>}</td></tr>)}
          </Table></section>
        <section><h2>{t('用料', 'Materials')}</h2>
          <Table label={t('用料', 'Materials')} head={[t('料件', 'Item'), [t('需求', 'Required')], [t('已領', 'Issued')], [t('現有庫存', 'On hand')], '']}>
            {w.materials.map((m: Row) => { const need = m.required - m.issued; return <tr key={m.item_id}><td><Item r={m} /></td><td className="n">{qty(m.required)} <small>{m.uom}</small></td><td className="n">{qty(m.issued)}</td><td className="n">{qty(m.on_hand)}</td>
              <td>{need > m.on_hand + 1e-6 ? <Tag tone="bad">{t(`缺 ${qty(need - m.on_hand)}`, `Short ${qty(need - m.on_hand)}`)}</Tag> : need > 0 ? <Tag tone="ok">{t('足夠', 'Available')}</Tag> : null}</td></tr>; })}
          </Table></section>
        {w.status === 'CLOSED' && <section><h2>{t('成本差異', 'Cost variance')}</h2>
          <p className="muted">{t('標準＝做出這些良品該用的材料與工時（準備工時只算一次）。實際高於標準，通常是報廢、工時超出，或材料漲價。', 'Standard = the material and time these good units should have taken, with setup counted once. Actual above standard usually means scrap, extra time, or dearer material.')}</p>
          <Table label={t('成本差異', 'Cost variance')} head={['', [t('標準', 'Standard')], [t('實際', 'Actual')], [t('差異', 'Variance')]]}>
            {costs.map(([l, s, a], i) => <tr key={l} className={i === 2 ? 'strong' : ''}><td>{l}</td><td className="n">{cash(s)}</td><td className="n">{cash(a)}</td><td className={a > s ? 'n neg' : 'n'}>{a > s ? '+' : ''}{num(a - s)}</td></tr>)}
          </Table></section>}
        {issuing && <FormModal title={t(`領料 ${w.no}`, `Issue material, ${w.no}`)} submit={t('確認領料', 'Issue')} onClose={() => setIssuing(false)}
          intro={w.possible < left ? t(`還要做 ${qty(left)} 件，目前的庫存只夠 ${qty(w.possible)} 件。可以先領一部分開工，料到了再領剩下的。`, `${qty(left)} still to make, but stock covers only ${qty(w.possible)}. Start with part of it and issue the rest later.`) : t('依 BOM 領取整套材料。', 'Issues complete kits according to the BOM.')}
          fields={[{ key: 'qty', label: t('領幾件的料', 'Kits for how many units'), type: 'number', value: Math.min(left, w.possible) }, dateField]}
          onSubmit={v => act(`/work-orders/${w.id}/issue`, v, t('已領料，可以開始報工', 'Material issued. You can report work now'))} />}
        {op && <FormModal title={t(`報工：${name(op)}`, `Report: ${name(op)}`)} submit={t('送出報工', 'Submit')} onClose={() => setOp(null)}
          intro={t(`這道工序有 ${qty(op.waiting)} 件待加工。`, `${qty(op.waiting)} waiting at this operation.`)}
          fields={[
            { key: 'good', label: t('良品', 'Good'), type: 'number', value: op.waiting }, { key: 'scrap', label: t('報廢', 'Scrap'), type: 'number', value: 0 },
            { key: 'minutes', label: t('實際工時（分鐘）', 'Actual minutes'), type: 'number', value: Math.round((op.good + op.scrap ? 0 : op.setup_min) + op.run_min * op.waiting) || '', min: 0.1 },
            { key: 'reason', label: t('不良原因（有報廢時必填）', 'Reason (required if scrapping)'), type: 'select', optional: true, options: reasons }, dateField]}
          onSubmit={v => act(`/operations/${op.id}/report`, v, t('報工完成', 'Work reported'))} />}
      </Page>
    );
  }}</Load>;
}
