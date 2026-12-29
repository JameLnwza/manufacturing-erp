import { useState } from 'react';
import { day, FormModal, Item, Load, Page, qty, Table, Tag, useData, useName, useShell, useT, WoStatus, type Row } from '../lib.tsx';

const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const isOff = (d: string, holidays: string[]) => [0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay()) || holidays.includes(d);
/** Suggestions should not land on a day off. */
const toWorkday = (d: string, holidays: string[]) => { while (isOff(d, holidays)) d = addDays(d, 1); return d; };
const later = (a: string, b: string) => (a > b ? a : b);

function MoveWorkOrder({ w, today, holidays, onClose }: { w: Row; today: string; holidays: string[]; onClose: () => void }) {
  const t = useT();
  const { act } = useShell();
  const started = w.status === 'IN_PROGRESS';
  // Suggest the first day the kit is complete, keeping the planned duration.
  const start = started ? w.start_date : toWorkday(later(later(w.start_date, today), w.ready ?? today), holidays);
  const length = Math.round((Date.parse(w.due_date) - Date.parse(w.start_date)) / 864e5);
  return <FormModal title={t(`修改 ${w.no}`, `Change ${w.no}`)} submit={t('儲存', 'Save')} onClose={onClose}
    intro={started ? t('這張工單已開工，只能改完工日。', 'Work has started, so only the finish date can change.')
      : w.unsure ? t('有供應已經逾期，還不知道何時會到。建議先跟催、更新交期，再決定改到哪一天。', 'Some supply is overdue with no confirmed date. Chase it and update the date before you move this job.')
      : w.ready ? t(`預計 ${day(w.ready)} 齊套，已帶入建議日期。原排程 ${day(w.start_date)}–${day(w.due_date)}。`, `The kit should be complete on ${day(w.ready)}; suggested dates are filled in. Planned ${day(w.start_date)}–${day(w.due_date)}.`)
        : t('有料件還沒有任何供應，請先到 MRP 補單。', 'Some material is not on order yet. Run MRP first.')}
    fields={[
      ...(started ? [] : [{ key: 'qty', label: t('數量', 'Quantity'), type: 'number' as const, value: w.qty }, { key: 'start_date', label: t('開工日', 'Start'), type: 'date' as const, value: start, min: w.start_date < today ? undefined : today }]),
      { key: 'due_date', label: t('完工日', 'Finish'), type: 'date', value: toWorkday(later(addDays(start, length), today), holidays), min: today }]}
    onSubmit={v => act(`/work-orders/${w.id}`, { start_date: w.start_date, ...v }, t(`${w.no} 已修改`, `${w.no} changed`), 'PATCH')} />;
}

/** Can this work order start on its planned day? */
function KitTag({ w, today }: { w: Row; today: string }) {
  const t = useT();
  if (!w.waiting) return null;
  if (w.in_stock) return <Tag tone="ok">{t('已齊套', 'Kit ready')}</Tag>;
  if (!w.ready) return <Tag tone="bad">{t('有料未下單', 'Not on order')}</Tag>;
  if (w.unsure) return <Tag tone="bad">{t('供應逾期，日期不明', 'Supply overdue, date unknown')}</Tag>;
  if (w.ready > later(w.start_date, today)) return <Tag tone="warn">{t(`${day(w.ready)} 才齊套`, `Ready ${day(w.ready)}`)}</Tag>;
  return <Tag tone="run">{t(`待料，${day(w.ready)} 到齊`, `Due in ${day(w.ready)}`)}</Tag>;
}

export function Shortages() {
  const t = useT();
  const name = useName();
  const { act } = useShell();
  const d = useData('/kitting');
  const [po, setPo] = useState<Row | null>(null);
  const [wo, setWo] = useState<Row | null>(null);
  return (
    <Page title={t('缺料跟催', 'Shortages')}
      note={t('物管每天要回答兩件事：哪張工單會被料卡住，以及今天該催誰。系統先把庫存依開工日順序分給各工單，再分配在途的量，所以兩張工單不會重複算到同一批料。供應商回覆新交期後，在這裡更新，再重跑 MRP。',
        'Material control answers two questions daily: which jobs are blocked, and who to chase. Stock is promised to jobs in start-date order, then incoming orders, so no part is counted twice. Enter the supplier’s new date here, then run MRP again.')}>
      <Load of={d}>{() => {
        const { chase, uncovered, work_orders, today } = d.data;
        const waiting = work_orders.filter((w: Row) => w.waiting);
        return <>
          {uncovered.length > 0 && <p className="banner">{t('還沒有任何單據供應：', 'Not covered by any order: ')}{uncovered.map((u: Row) => `${u.sku} × ${qty(u.qty)}（${u.wo}）`).join('、')} <a href="#/mrp">{t('到 MRP 補單', 'Go to MRP')}</a></p>}
          <section><h2>{t('今天要催的單', 'Chase today')}</h2>
            {chase.length ? <Table label={t('今天要催的單', 'Chase today')} head={[t('單據', 'Order'), t('來源', 'Source'), t('料件', 'Item'), [t('未交', 'Open')], t('需要日', 'Needed'), t('承諾日', 'Promised'), t('狀況', 'Status'), t('卡住工單', 'Blocks'), t('影響訂單', 'Customer orders'), '']}>
              {chase.map((r: Row) => <tr key={r.key}>
                <td><b>{r.no}</b></td><td>{name(r, 'source')}</td><td><Item r={r} /></td><td className="n">{qty(r.qty)} <small>{r.uom}</small></td><td>{day(r.needed)}</td><td>{day(r.due_date)}</td>
                <td>{r.overdue ? <Tag tone="bad">{t('逾期未到', 'Overdue')}</Tag> : <Tag tone="warn">{t(`晚 ${r.days_late} 天`, `${r.days_late} d late`)}</Tag>}</td>
                <td>{r.wos.join('、')}</td><td>{r.orders.join('、')}</td>
                <td className="row-actions">{r.kind === 'PO' ? <button onClick={() => setPo(r)}>{t('更新交期', 'Update date')}</button> : <a href={`#/work/${r.id}`}>{t('看工單', 'Open')}</a>}</td>
              </tr>)}
            </Table> : <p className="empty">{t('沒有需要跟催的單。', 'Nothing to chase.')}</p>}</section>
          <section><h2>{t('待開工工單的齊套狀況', 'Material readiness by work order')}</h2>
            {waiting.length ? <Table label={t('齊套狀況', 'Readiness')} head={[t('工單', 'Work order'), t('產品', 'Item'), [t('數量', 'Qty')], t('開工日', 'Start'), t('齊套狀況', 'Material'), t('等哪些料', 'Waiting for'), '']}>
              {waiting.map((w: Row) => <tr key={w.id}><td><a href={`#/work/${w.id}`}><b>{w.no}</b></a></td><td><Item r={w} /></td><td className="n">{qty(w.qty)}</td><td>{day(w.start_date)}</td><td><KitTag w={w} today={today} /></td><td>{w.waiting_for.join('、')}</td>
                <td className="row-actions"><button onClick={() => setWo(w)}>{t('修改', 'Change')}</button></td></tr>)}
            </Table> : <p className="empty">{t('沒有待開工的工單。', 'No work orders waiting to start.')}</p>}</section>
          {po && <FormModal title={t(`更新交期 ${po.no}・${po.sku}`, `Update ${po.no}, ${po.sku}`)} submit={t('儲存交期', 'Save date')} onClose={() => setPo(null)}
            intro={t(`原承諾 ${day(po.due_date)}，現場 ${day(po.needed)} 要用。請輸入供應商最新確認的日期。`, `Promised ${day(po.due_date)}, needed ${day(po.needed)}. Enter the date the supplier has now confirmed.`)}
            fields={[{ key: 'due_date', label: t('供應商確認的交期', 'Confirmed date'), type: 'date', value: later(po.needed, today), min: today }]}
            onSubmit={v => act(`/po-lines/${po.id}`, v, t('交期已更新，記得重跑 MRP', 'Date updated. Run MRP again'), 'PATCH')} />}
          {wo && <MoveWorkOrder w={wo} today={today} holidays={d.data.holidays} onClose={() => setWo(null)} />}
        </>;
      }}</Load>
    </Page>
  );
}

export function Schedule() {
  const t = useT();
  const name = useName();
  const { lang } = useShell();
  const d = useData('/kitting');
  const [wo, setWo] = useState<Row | null>(null);
  return (
    <Page title={t('生產排程', 'Production schedule')}
      note={t('每一條是一張工單從開工到完工的時間。菱形是材料齊套的日期：如果落在開工日右邊，代表照原計畫開工會停工待料，要嘛催料，要嘛改期。點任一條可以改日期和數量。',
        'Each bar runs from start to finish. The diamond is the day all material is available: if it sits right of the start, the job would stop for parts, so chase or move it. Select a bar to change its dates or quantity.')}>
      <Load of={d}>{() => {
        const { today } = d.data;
        const list: Row[] = d.data.work_orders;
        if (!list.length) return <p className="empty">{t('沒有進行中的工單。', 'No open work orders.')}</p>;
        const first = addDays(list.reduce((m, w) => (w.start_date < m ? w.start_date : m), today), -1);
        const last = list.reduce((m, w) => later(m, later(w.due_date, w.ready ?? '')), addDays(today, 13));
        const span = Math.round((Date.parse(last) - Date.parse(first)) / 864e5) + 2;
        const days = Array.from({ length: span }, (_, i) => addDays(first, i));
        const col = (x: string) => Math.round((Date.parse(x) - Date.parse(first)) / 864e5) + 2;
        const off: string[] = d.data.holidays;
        const weekday = (x: string) => new Date(x + 'T00:00:00Z').getUTCDay();
        return <>
          <p className="legend"><i className="bar-PLANNED" />{t('已計畫', 'Planned')}<i className="bar-RELEASED" />{t('已下達', 'Released')}<i className="bar-IN_PROGRESS" />{t('生產中', 'In progress')}<span className="kit-key">◆</span>{t('齊套日', 'Material ready')}</p>
          <div className="table" tabIndex={0} role="region" aria-label={t('生產排程', 'Production schedule')}>
            <div className="gantt" style={{ gridTemplateColumns: `230px repeat(${span}, minmax(34px, 1fr))` }}>
              <div className="g-head g-name" style={{ gridColumn: 1, gridRow: 1 }}>{t('工單', 'Work order')}</div>
              {days.map(x => <div key={x} className={`g-head${x === today ? ' today' : ''}`} style={{ gridColumn: col(x), gridRow: 1 }}><small>{lang === 'zh' ? '日一二三四五六'[weekday(x)] : 'SMTWTFS'[weekday(x)]}</small>{Number(x.slice(8)) === 1 || x === first ? day(x) : Number(x.slice(8))}</div>)}
              {days.filter(x => x === today || isOff(x, off)).map(x => <div key={x} className={x === today ? 'g-today' : 'g-off'} style={{ gridColumn: col(x), gridRow: `2 / span ${list.length}` }} />)}
              {list.map((w, i) => {
                const blocked = w.waiting && (!w.ready || w.unsure || w.ready > later(w.start_date, today));
                return [
                  <div key={'n' + w.id} className="g-name" style={{ gridColumn: 1, gridRow: i + 2 }}><a href={`#/work/${w.id}`}><b>{w.no}</b></a> {w.sku} × {qty(w.qty)}</div>,
                  <button key={'b' + w.id} className={`g-bar bar-${w.status}${w.overdue ? ' over' : ''}`} style={{ gridColumn: `${col(w.start_date)} / ${col(w.due_date) + 1}`, gridRow: i + 2 }} onClick={() => setWo(w)}
                    aria-label={`${w.no} ${name(w)} ${w.start_date} – ${w.due_date}${w.ready ? t(`，${w.ready} 齊套`, `, material ${w.ready}`) : ''}`} title={`${name(w)} ${day(w.start_date)}–${day(w.due_date)}`}>{w.overdue ? t('逾期', 'Overdue') : ''}</button>,
                  w.waiting && w.ready && <span key={'k' + w.id} className={blocked ? 'g-kit bad' : 'g-kit'} style={{ gridColumn: col(w.ready), gridRow: i + 2 }} aria-hidden="true">◆</span>,
                ];
              })}
            </div>
          </div>
          <Table label={t('排程清單', 'Schedule list')} head={[t('工單', 'Work order'), t('產品', 'Item'), t('開工', 'Start'), t('完工', 'Finish'), t('狀態', 'Status'), t('材料', 'Material'), t('支援訂單', 'Sales orders'), '']}>
            {list.map(w => <tr key={w.id}><td><a href={`#/work/${w.id}`}><b>{w.no}</b></a></td><td><Item r={w} /></td><td>{day(w.start_date)}</td><td>{day(w.due_date)}</td><td><WoStatus s={w.status} /> {w.overdue && <Tag tone="bad">{t('逾期', 'Overdue')}</Tag>}</td><td><KitTag w={w} today={today} /></td><td>{w.pegs.split(',').join('、')}</td><td className="row-actions"><button onClick={() => setWo(w)}>{t('修改', 'Change')}</button></td></tr>)}
          </Table>
          {wo && <MoveWorkOrder w={wo} today={today} holidays={d.data.holidays} onClose={() => setWo(null)} />}
        </>;
      }}</Load>
    </Page>
  );
}
