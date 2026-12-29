import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addWorkdays } from '../server/dates.ts';
import { all, get } from '../server/db.ts';
import { openDb } from '../server/node-db.ts';
import { allocateKits, kitDate } from '../server/kitting.ts';
import * as q from '../server/queries.ts';
import { resetDemo } from '../server/seed.ts';
import * as s from '../server/services.ts';

const MON = '2026-03-02';
const need = (woId: number, qty: number, start: string, itemId = 1) => ({ woId, itemId, qty, start });

test('the earliest work order gets the stock; the next one waits for the delivery', () => {
  const r = allocateKits([need(2, 10, '2026-03-05'), need(1, 10, '2026-03-04')], new Map([[1, 12]]), [{ key: 'PO1', itemId: 1, qty: 20, date: '2026-03-09' }]);
  assert.deepEqual(r.map(l => [l.woId, l.fromStock, l.covers.length]), [[1, 10, 0], [2, 2, 1]]);
  assert.equal(kitDate([r[0]], MON), MON);
  assert.equal(kitDate([r[1]], MON), '2026-03-09');
});

test('the kit is ready only when the last part arrives', () => {
  const r = allocateKits([need(1, 5, MON), need(1, 5, MON, 2)], new Map(), [
    { key: 'A', itemId: 1, qty: 5, date: '2026-03-04' }, { key: 'B', itemId: 2, qty: 3, date: '2026-03-06' }, { key: 'C', itemId: 2, qty: 3, date: '2026-03-11' }]);
  assert.equal(kitDate(r, MON), '2026-03-11');
});

test('a part nobody has ordered leaves the kit without a date', () => {
  const r = allocateKits([need(1, 5, MON)], new Map([[1, 2]]), []);
  assert.equal(r[0].missing, 3);
  assert.equal(kitDate(r, MON), null);
});

test('chasing a supplier: a new date moves the kit date, and MRP asks to be run again', () => {
  const c = { db: openDb(), today: '2026-12-28' };
  resetDemo(c.db, c.today);
  s.executeMrp(c);
  const before = q.kitting(c);
  const late = before.chase.find(x => x.kind === 'PO')!;
  assert.ok(late, 'the demo factory should have a supplier to chase');
  const far = addWorkdays(c.today, 40);
  assert.throws(() => s.updatePoLine(c, late.id, { due_date: '2026-12-01' }), /past/);
  s.updatePoLine(c, late.id, { due_date: far });
  assert.equal(get(c.db, 'SELECT due_date FROM po_lines WHERE id = ?', late.id)!.due_date, far);
  assert.equal(q.mrp(c)!.stale, true);
  assert.match(get(c.db, "SELECT detail FROM audit_log WHERE action = 'PO_EDIT'")!.detail, new RegExp(late.due_date));
});

test('work orders can be moved, but a started one keeps its start date', () => {
  const c = { db: openDb(), today: '2026-12-28' };
  resetDemo(c.db, c.today);
  const planned = get(c.db, "SELECT * FROM work_orders WHERE status = 'PLANNED'")!;
  const running = get(c.db, "SELECT * FROM work_orders WHERE status = 'IN_PROGRESS'")!;
  const closed = get(c.db, "SELECT * FROM work_orders WHERE status = 'CLOSED'")!;
  const dates = { start_date: '2027-01-11', due_date: '2027-01-15' };
  s.rescheduleWorkOrder(c, planned.id, dates);
  assert.deepEqual({ ...all(c.db, 'SELECT start_date, due_date FROM work_orders WHERE id = ?', planned.id)[0] }, dates);
  assert.throws(() => s.rescheduleWorkOrder(c, planned.id, { start_date: '2027-01-15', due_date: '2027-01-11' }), /Finish date/);
  assert.throws(() => s.rescheduleWorkOrder(c, planned.id, { start_date: '2026-12-01', due_date: '2027-01-11' }), /past/);
  assert.throws(() => s.rescheduleWorkOrder(c, running.id, dates), /only the finish/);
  assert.throws(() => s.rescheduleWorkOrder(c, closed.id, dates), /Closed/);
});
