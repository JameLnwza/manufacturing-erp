import { useEffect, useMemo, useState } from 'react';
import { day, Item, Load, num, Page, qty, Table, Tag, useBusy, useData, useName, useShell, useT, type Row } from '../lib.tsx';

export function Mrp() {
  const t = useT();
  const name = useName();
  const { act } = useShell();
  const mrp = useData('/mrp');
  const items = useData<Row[]>('/items');
  const [busy, run] = useBusy();
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [kind, setKind] = useState<'ALL' | 'MAKE' | 'BUY'>('ALL');
  const [changed, setChanged] = useState<Record<number, string>>({}); // quantities the planner overrides
  const [grid, setGrid] = useState<number | null>(null);
  const data = mrp.data;
  const open: Row[] = useMemo(() => (data?.planned ?? []).filter((p: Row) => !p.firmed_as), [data]);
  // Pre-select what has to start within a week: the usual planner's working horizon.
  useEffect(() => {
    if (!data) return;
    const limit = new Date(Date.parse(data.date) + 7 * 864e5).toISOString().slice(0, 10);
    setPicked(new Set(open.filter(p => p.release_date <= limit).map(p => p.id)));
  }, [data?.id]);

  const shown = open.filter(p => kind === 'ALL' || p.kind === kind);
  const chosen = shown.filter(p => picked.has(p.id));
  const byId = new Map((items.data ?? []).map(i => [i.id, i]));
  const record = data?.records.find((r: Row) => r.itemId === (grid ?? data.records[0]?.itemId));
  const toggle = (id: number) => setPicked(s => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });

  return (
    <Page title={t('物料需求計畫 MRP', 'Material requirements planning')}
      actions={<button className="primary" disabled={busy} onClick={() => run(() => act('/mrp/run', {}, t('MRP 計算完成', 'MRP finished')))}>{busy ? t('計算中…', 'Running…') : t('執行 MRP', 'Run MRP')}</button>}
      note={t('MRP 回答三個問題：要什麼、要多少、什麼時候開始。算法是「毛需求 − 現有庫存 − 在途 ＋ 安全庫存」，再依批量進位、依前置時間往前推，並沿著 BOM 一階一階展開。系統只給建議，由生管決定要不要轉成正式單據。',
        'MRP answers what, how many, and when to start: gross demand minus stock and open orders, plus safety stock, rounded to lot size, offset by lead time, level by level through the BOM. It only suggests; the planner decides.')}>
      <Load of={mrp}>{() => !data ? <p className="empty">{t('還沒有執行過 MRP。', 'MRP has not been run yet.')}</p> : <>
        {data.stale && <p className="banner">{t('上次計算之後，訂單或庫存有變動，請重新執行 MRP。', 'Orders or stock changed since the last run. Run MRP again.')}</p>}
        <section>
          <div className="section-head">
            <h2>{t('建議單據', 'Suggested orders')}</h2>
            <div className="seg" role="group" aria-label={t('篩選', 'Filter')}>{([['ALL', t('全部', 'All')], ['MAKE', t('自製', 'Make')], ['BUY', t('採購', 'Buy')]] as const).map(([k, l]) =>
              <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{l} {k === 'ALL' ? open.length : open.filter(p => p.kind === k).length}</button>)}</div>
            <button className="primary" disabled={busy || !chosen.length} onClick={() => run(() => act('/mrp/firm', { ids: chosen.map(p => p.id), changed: Object.fromEntries(chosen.filter(p => changed[p.id] !== undefined).map(p => [p.id, Number(changed[p.id])])) }, r => t(`已建立 ${r.created.join('、')}`, `Created ${r.created.join(', ')}`)))}>
              {t(`將勾選的 ${chosen.length} 筆轉為正式單據`, `Convert ${chosen.length} selected`)}</button>
          </div>
          {shown.length ? <Table label={t('建議單據', 'Suggested orders')} head={['', t('類型', 'Type'), t('料件', 'Item'), [t('數量', 'Qty')], t('開始日', 'Start'), t('需要日', 'Needed'), t('來源需求', 'Demand from'), t('支援訂單', 'Sales orders')]}>
            {shown.map(p => (
              <tr key={p.id}>
                <td><input type="checkbox" checked={picked.has(p.id)} onChange={() => toggle(p.id)} aria-label={t(`選擇 ${p.sku}`, `Select ${p.sku}`)} /></td>
                <td>{p.kind === 'MAKE' ? t('自製', 'Make') : t('採購', 'Buy')}</td><td><Item r={p} /></td><td className="n"><input className="cell" type="number" min="0" step="any" value={changed[p.id] ?? p.qty} onChange={e => setChanged(x => ({ ...x, [p.id]: e.target.value }))} aria-label={t(`${p.sku} 數量`, `Quantity of ${p.sku}`)} /> <small>{p.uom}</small></td>
                <td>{day(p.release_date)} {p.late ? <Tag tone="bad">{t('來不及', 'Late')}</Tag> : null}</td><td>{day(p.due_date)}</td>
                <td>{p.pegs.split(',').map((x: string) => x === 'SAFETY' ? t('安全庫存', 'Safety stock') : x).join('、')}</td><td>{p.roots.split(',').join('、')}</td>
              </tr>))}
          </Table> : <p className="empty">{data.messages.some((m: Row) => m.type === 'EXCESS') ? t('沒有待轉的建議，但有供應多出來，請看下面的例外訊息。', 'Nothing to convert, but some supply is no longer needed. See the exceptions below.') : t('沒有待轉的建議，供需已平衡。', 'Nothing to convert. Supply covers demand.')}</p>}
        </section>
        {data.messages.length > 0 && <section>
          <h2>{t('例外訊息', 'Exceptions')}</h2>
          <ul className="messages">{data.messages.map((m: Row, i: number) => <li key={i}>
            <Tag tone={m.type === 'OVERDUE' ? 'bad' : 'warn'}>{m.type === 'OVERDUE' ? t('逾期', 'Overdue') : m.type === 'EXCESS' ? t('多出來', 'Not needed') : t('需提前', 'Pull in')}</Tag>
            <span><a href={m.ref.startsWith('PO') ? '#/purchasing' : '#/schedule'}><b>{m.ref}</b></a> {byId.get(m.itemId)?.sku} × {qty(m.qty)}：{m.type === 'OVERDUE' ? t(`原訂 ${day(m.from)} 完成，還沒進來，請跟催。`, `was due ${day(m.from)} and is still open. Follow up.`) : m.type === 'EXCESS' ? t(`目前沒有訂單需要這 ${qty(m.qty)}，可以取消或減少。`, `no order needs these ${qty(m.qty)}. Cancel or reduce it.`) : t(`原訂 ${day(m.from)}，需要提前到 ${day(m.to)}。`, `due ${day(m.from)}, needed by ${day(m.to)}.`)}</span>
          </li>)}</ul>
        </section>}
        {record && <section>
          <div className="section-head"><h2>{t('供需明細表', 'MRP record')}</h2>
            <select aria-label={t('選擇料件', 'Choose item')} value={record.itemId} onChange={e => setGrid(Number(e.target.value))}>{data.records.map((r: Row) => { const i = byId.get(r.itemId); return <option key={r.itemId} value={r.itemId}>{i ? `${i.sku} ${name(i)}` : r.itemId}</option>; })}</select>
            <span className="muted">{t(`BOM 第 ${record.level} 階・期初庫存 ${qty(record.onHand)}`, `BOM level ${record.level}, opening stock ${qty(record.onHand)}`)}</span></div>
          <Table label={t('供需明細表', 'MRP record')} head={[t('週（起始日）', 'Week of'), ...record.buckets.map((b: Row): [string] => [day(b.week)])]}>
            {([['gross', t('毛需求', 'Gross requirements')], ['scheduled', t('在途／在製', 'Scheduled receipts')], ['planned', t('計畫入庫', 'Planned receipts')], ['projected', t('預計週末庫存', 'Projected stock')], ['releases', t('計畫開始（下單／開工）', 'Planned releases')]] as const).map(([k, l]) =>
              <tr key={k} className={k === 'projected' ? 'strong' : ''}><td>{l}</td>{record.buckets.map((b: Row) => <td key={b.week} className={b[k] < 0 ? 'n neg' : 'n'}>{b[k] === 0 && k !== 'projected' ? '' : qty(b[k])}</td>)}</tr>)}
          </Table>
        </section>}
      </>}</Load>
    </Page>
  );
}

export function Capacity() {
  const t = useT();
  const name = useName();
  const d = useData('/capacity');
  return (
    <Page title={t('產能負荷', 'Capacity')}
      note={t('MRP 假設產能無限，所以要另外檢查做不做得完。這裡把工單和 MRP 自製建議的工時，依開工週加總到各工作站（粗略產能 RCCP）。超過 100% 時，可以加班、外包，或調整交期。',
        'MRP assumes unlimited capacity, so check it separately. Hours from work orders and make suggestions are added up per work center by start week. Above 100%, consider overtime, outsourcing, or moving dates.')}>
      <Load of={d}>{() => <>
        <p className="legend"><i className="firm" />{t('正式工單', 'Work orders')}<i className="planned" />{t('MRP 建議（未轉單）', 'MRP suggestions')}</p>
        <Table label={t('產能負荷', 'Capacity')} head={[t('工作站', 'Work center'), [t('一週可用', 'Full week')], ...d.data.weeks.map((w: string) => t(`${day(w)} 週`, `Week ${day(w)}`))]}>
          {d.data.centers.map((c: Row) => <tr key={c.id}><td className="item"><b>{c.code}</b><span>{name(c)}</span></td><td className="n">{num(c.available)} h</td>
            {c.load.map((l: Row, i: number) => {
              const total = l.firm + l.planned, use = l.available ? total / l.available : total ? Infinity : 0, scale = total / Math.max(l.available, total) * 100 / (total || 1);
              return <td key={i} className="load" title={t(`正式 ${l.firm} h、建議 ${l.planned} h、可用 ${l.available} h`, `Firm ${l.firm} h, suggested ${l.planned} h, available ${l.available} h`)}>
                <div className="meter"><i className="firm" style={{ width: `${l.firm * scale}%` }} /><i className="planned" style={{ width: `${l.planned * scale}%` }} /></div>
                <span className={use > 1 ? 'neg' : ''}>{use === Infinity ? t('放假', 'Closed') : `${Math.round(use * 100)}%`}{use > 1 && t(' 超載', ' over')}</span> <small>{num(total, 1)} h</small></td>;
            })}</tr>)}
        </Table></>}</Load>
    </Page>
  );
}
