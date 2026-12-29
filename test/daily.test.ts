/** What happens in a real workshop: changes, late entries, returns, partial work, and data from an older version. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { addWorkdays } from '../server/dates.ts';
import { all, get, SCHEMA_VERSION, schemaVersion, type DB } from '../server/db.ts';
import { migrate, openDb } from '../server/node-db.ts';
import * as q from '../server/queries.ts';
import * as s from '../server/services.ts';

const today = '2026-03-02'; // a Monday

/** A bag maker: leather by the foot, one zip per bag. */
function workshop() {
  const c: s.Ctx = { db: openDb(), today };
  const supplier = s.savePartner(c, null, { kind: 'SUPPLIER', code: 'S1', name: '皮料行' }).id;
  const customer = s.savePartner(c, null, { kind: 'CUSTOMER', code: 'C1', name: '選物店' }).id;
  const wc = s.saveWorkCenter(c, null, { code: 'BENCH', name: '工作桌', hours_per_day: 8, rate: 600 }).id;
  const rm = { type: 'RM', supplier_id: supplier, lead_time: 3 };
  const leather = s.createItem(c, { ...rm, sku: 'LEATHER', name: '牛皮', std_cost: 100, uom: 'SF', whole: false }).id;
  const zip = s.createItem(c, { ...rm, sku: 'ZIP', name: '拉鍊', std_cost: 20 }).id;
  const bag = s.createItem(c, { sku: 'BAG', name: '托特包', type: 'FG', price: 2000, lead_time: 2 }).id;
  s.saveBom(c, bag, [{ component_id: leather, qty: 2.5 }, { component_id: zip, qty: 1 }]);
  s.saveRouting(c, bag, [{ work_center_id: wc, name: '裁切', setup_min: 60, run_min: 6 }, { work_center_id: wc, name: '車縫', run_min: 30 }]);
  const order = (qty: number, due: string) => s.createSalesOrder(c, { customer_id: customer, lines: [{ item_id: bag, qty, due_date: due }] }).line_ids[0];
  const buy = (item_id: number, qty: number, due_date: string, price?: number) => {
    s.createPurchaseOrder(c, { supplier_id: supplier, lines: [{ item_id, qty, due_date, price }] });
    return get(c.db, 'SELECT MAX(id) AS id FROM po_lines')!.id as number;
  };
  const make = (qty: number, start: string, due: string) => {
    const { no } = s.openWorkOrder(c, { item_id: bag, qty, start_date: start, due_date: due });
    return get(c.db, 'SELECT * FROM work_orders WHERE no = ?', no)!;
  };
  const line = (id: number) => q.salesOrders(c).find(o => o.id === id)!;
  const ops = (wo: number) => all(c.db, 'SELECT * FROM wo_operations WHERE wo_id = ? ORDER BY seq', wo);
  const last = () => get(c.db, 'SELECT MAX(id) AS id FROM postings WHERE reversed_on IS NULL')!.id as number;
  return { c, supplier, customer, wc, leather, zip, bag, order, buy, make, line, ops, last };
}
const messages = (c: s.Ctx) => { s.executeMrp(c); return q.mrp(c)!.messages.map((m: any) => `${m.type} ${m.ref} ${m.qty}`); };

test('the same stock is never promised to two orders', () => {
  const { c, bag, order, line } = workshop();
  s.countStock(c, bag, 9);
  const later = order(4, '2026-03-06'), first = order(8, '2026-03-04');
  assert.deepEqual([line(first).ready, line(later).ready], [true, false]);
  assert.deepEqual(q.dashboard(c).attention.ready_so, [line(first).no]);
});

test('an order is at risk when its goods arrive after the due date, and only then', () => {
  const { c, bag, leather, zip, order, buy, make, line } = workshop();
  const a = order(5, '2026-03-13');
  assert.deepEqual([line(a).unplanned, line(a).at_risk], [true, false], 'nothing arranged yet');
  s.countStock(c, zip, 50);
  s.countStock(c, leather, 12.5);
  const wo = make(5, '2026-03-09', '2026-03-11');
  assert.deepEqual([line(a).expected, line(a).at_risk, line(a).unplanned], ['2026-03-11', false, false]);
  s.rescheduleWorkOrder(c, wo.id, { start_date: '2026-03-12', due_date: '2026-03-16' });
  assert.equal(line(a).at_risk, true, 'the work order finishes too late');

  // Dates look fine on paper, but the leather for the job is not there in time.
  s.rescheduleWorkOrder(c, wo.id, { start_date: '2026-03-09', due_date: '2026-03-11' });
  s.countStock(c, leather, 0);
  buy(leather, 12.5, '2026-03-13');
  assert.deepEqual([line(a).expected, line(a).at_risk], ['2026-03-15', true]);
  s.updatePoLine(c, 1, { due_date: '2026-03-06' });
  assert.equal(line(a).at_risk, false);

  const rush = order(3, '2026-03-04'); // shorter than buying and making takes
  s.executeMrp(c);
  assert.deepEqual([line(rush).at_risk, line(rush).unplanned], [true, false]);
  s.countStock(c, bag, 3);
  assert.deepEqual([line(rush).at_risk, line(rush).ready], [false, true]);
});

test('after a cancellation MRP names the orders that are no longer needed', () => {
  const { c, leather, order, buy, make, ops } = workshop();
  const a = order(4, '2026-03-20'), b = order(6, '2026-03-27');
  const first = make(4, '2026-03-16', '2026-03-18'), second = make(6, '2026-03-23', '2026-03-25');
  buy(leather, 25, '2026-03-13');
  assert.deepEqual(messages(c), []);
  s.cancelSalesOrder(c, b);
  assert.deepEqual(messages(c), [`EXCESS ${second.no} 6`]);
  s.closeWorkOrder(c, second.id);
  assert.deepEqual(messages(c), ['EXCESS PO-0001 15'], 'the purchase can be cut by what the second job needed');
  s.updateSalesLine(c, a, { qty: 3 });
  assert.ok(messages(c).includes(`EXCESS ${first.no} 1`));
  // Once work has started it is too late to cancel.
  s.receivePoLine(c, 1, 25);
  s.countStock(c, get(c.db, "SELECT id FROM items WHERE sku = 'ZIP'")!.id, 4);
  s.releaseWorkOrder(c, first.id);
  s.issueMaterials(c, first.id);
  assert.deepEqual(messages(c), []);
  assert.equal(ops(first.id).length, 2);
});

test('what a lot-size rule forces us to buy is not called excess', () => {
  const { c, leather, order, make, buy } = workshop();
  s.updateItem(c, leather, { lot_min: 40, lot_multiple: 40 });
  order(4, '2026-03-20');
  make(4, '2026-03-16', '2026-03-18');
  buy(leather, 40, '2026-03-13');
  assert.deepEqual(messages(c), []);
});

test('setup time is spread over the usual batch, and counted once per work order', () => {
  const { c, bag, leather, zip, make, ops } = workshop();
  const labor = () => get(c.db, 'SELECT std_labor AS v FROM items WHERE id = ?', bag)!.v;
  assert.equal(labor(), 960); // 60 + 6 + 30 minutes at 10 per minute
  s.updateItem(c, bag, { cost_lot: 10 });
  assert.equal(labor(), 420);
  s.countStock(c, leather, 25);
  s.countStock(c, zip, 10);
  const wo = make(10, today, '2026-03-04');
  s.releaseWorkOrder(c, wo.id);
  s.issueMaterials(c, wo.id);
  const [cut, sew] = ops(wo.id);
  s.reportOperation(c, cut.id, { good: 10, minutes: 130 });
  s.reportOperation(c, sew.id, { good: 10, minutes: 310 });
  const { cost } = q.workOrder(c, wo.id);
  assert.deepEqual([cost.std_labor, cost.act_labor], [4200, 4400]);
});

test('orders can be changed after they were entered', () => {
  const { c, leather, order, buy, line, bag } = workshop();
  const a = order(10, '2026-03-20');
  s.updateSalesLine(c, a, { qty: 12, price: 1900, due_date: '2026-03-25' });
  assert.deepEqual([line(a).qty, line(a).price, line(a).due_date], [12, 1900, '2026-03-25']);
  assert.throws(() => s.updateSalesLine(c, a, { due_date: '2026-02-01' }), /past/);
  s.countStock(c, bag, 5);
  s.shipSalesOrder(c, a, 5);
  assert.throws(() => s.updateSalesLine(c, a, { qty: 4 }), /already shipped/);
  s.updateSalesLine(c, a, { qty: 5 });
  assert.equal(line(a).status, 'CLOSED');

  const p = buy(leather, 30, '2026-03-10', 100);
  s.receivePoLine(c, p, 10);
  assert.throws(() => s.updatePoLine(c, p, { qty: 9 }), /already received/);
  s.updatePoLine(c, p, { qty: 20, price: 110 });
  assert.deepEqual({ ...get(c.db, 'SELECT qty, price, due_date FROM po_lines WHERE id = ?', p)! }, { qty: 20, price: 110, due_date: '2026-03-10' });
  s.updatePoLine(c, p, { qty: 10 });
  assert.equal(get(c.db, 'SELECT status FROM purchase_orders')!.status, 'CLOSED');
});

test('the planner can change a suggested quantity before converting it', () => {
  const { c, order } = workshop();
  order(10, '2026-04-20');
  s.executeMrp(c);
  const leather = q.mrp(c)!.planned.find((p: any) => p.sku === 'LEATHER')!;
  assert.throws(() => s.firmPlannedOrders(c, [leather.id], { [leather.id]: 0 }), s.BizError);
  s.firmPlannedOrders(c, [leather.id], { [leather.id]: 30 });
  assert.deepEqual([leather.qty, get(c.db, 'SELECT qty FROM po_lines')!.qty], [25, 30]);
});

test('suppliers may send more than ordered, at another price', () => {
  const { c, leather, buy, last } = workshop();
  const cost = () => get(c.db, 'SELECT avg_cost AS v FROM items WHERE id = ?', leather)!.v;
  s.countStock(c, leather, 50); // worth 100 each
  const p = buy(leather, 139, '2026-03-04');
  assert.throws(() => s.receivePoLine(c, p, 150), /more than the open/);
  s.receivePoLine(c, p, 150, 0, '', { over: true, price: 118 });
  assert.equal(s.onHand(c, leather), 200);
  assert.equal(cost(), 113.5); // (50 × 100 + 150 × 118) / 200
  assert.equal(get(c.db, 'SELECT std_cost AS v FROM items WHERE id = ?', leather)!.v, 100, 'the standard stays until you change it');
  assert.equal(q.items(c).find(i => i.id === leather)!.value, 22700);
  assert.deepEqual([q.purchaseOrders(c)[0].status, q.items(c).find(i => i.id === leather)!.on_order], ['CLOSED', 0]);
  buy(leather, 10, '2026-03-09');
  assert.equal(get(c.db, 'SELECT price FROM po_lines ORDER BY id DESC')!.price, 118, 'the next order starts from the latest price');
  s.reversePosting(c, last());
  assert.deepEqual([s.onHand(c, leather), cost()], [50, 100]);
});

test('part of a work order can start when material is short', () => {
  const { c, leather, zip, make, ops, last } = workshop();
  s.countStock(c, leather, 13);
  s.countStock(c, zip, 10);
  const wo = make(10, today, '2026-03-04');
  s.releaseWorkOrder(c, wo.id);
  assert.equal(q.workOrder(c, wo.id).possible, 5);
  assert.throws(() => s.issueMaterials(c, wo.id), /shortage: LEATHER/);
  assert.throws(() => s.issueMaterials(c, wo.id, { qty: 6 }), /shortage/);
  s.issueMaterials(c, wo.id, { qty: 5 });
  const issue1 = last();
  assert.deepEqual([s.onHand(c, leather), s.onHand(c, zip)], [0.5, 5]);
  const [cut, sew] = ops(wo.id);
  assert.throws(() => s.reportOperation(c, cut.id, { good: 6, minutes: 60 }), /available \(5\)/);
  s.reportOperation(c, cut.id, { good: 5, minutes: 90 });
  s.reportOperation(c, sew.id, { good: 5, minutes: 150 });
  assert.deepEqual([q.workOrder(c, wo.id).status, q.kitting(c).uncovered.map(u => `${u.sku} ${u.qty}`)], ['IN_PROGRESS', ['LEATHER 12']]);

  s.countStock(c, leather, 12.5);
  s.issueMaterials(c, wo.id); // the rest
  assert.deepEqual([s.onHand(c, leather), s.onHand(c, zip), q.workOrder(c, wo.id).issued_for], [0, 0, 10]);
  assert.throws(() => s.issueMaterials(c, wo.id), /still need material/);
  s.reversePosting(c, last());
  assert.deepEqual([q.workOrder(c, wo.id).issued_for, q.workOrder(c, wo.id).status, s.onHand(c, leather)], [5, 'IN_PROGRESS', 12.5]);
  assert.throws(() => s.reversePosting(c, issue1), /Reverse the reports first/);
  s.issueMaterials(c, wo.id);
  s.reportOperation(c, cut.id, { good: 5, minutes: 30 });
  s.reportOperation(c, sew.id, { good: 5, minutes: 150 });
  assert.equal(q.workOrder(c, wo.id).status, 'CLOSED');
});

test('yesterday’s work can be entered today, but not the future or the distant past', () => {
  const { c, bag, order } = workshop();
  s.countStock(c, bag, 5);
  const a = order(2, '2026-03-04');
  c.today = '2026-03-05';
  assert.throws(() => s.shipSalesOrder(c, a, 2, '2026-03-06'), /future/);
  assert.throws(() => s.shipSalesOrder(c, a, 2, '2026-01-02'), /Only the last/);
  assert.throws(() => s.shipSalesOrder(c, a, 2, '2026-03-01'), /before the order date/);
  s.shipSalesOrder(c, a, 2, '2026-03-04');
  assert.equal(get(c.db, "SELECT date FROM stock_moves WHERE type = 'SHIPMENT'")!.date, '2026-03-04');
  assert.equal(q.dashboard(c).otd, 1, 'it left on time, even if it was entered late');
});

test('customer returns: refund or replacement, sellable or not, and reversible', () => {
  const { c, bag, order, line, last } = workshop();
  s.countStock(c, bag, 10);
  const a = order(6, '2026-03-04');
  s.shipSalesOrder(c, a, 6);
  const shipment = last();
  assert.throws(() => s.returnSalesOrder(c, a, { good: 7, reason: '色差' }), /At most 6/);
  assert.throws(() => s.returnSalesOrder(c, a, { good: 1 }), /Reason/);
  s.returnSalesOrder(c, a, { good: 1, rejected: 1, reason: '色差' });
  const refund = last();
  assert.deepEqual([s.onHand(c, bag), line(a).returned, line(a).status], [5, 2, 'CLOSED']);
  const r = q.report(c, '2026-03');
  assert.deepEqual([r.qty, r.revenue, r.returns], [4, 8000, 4000]);
  assert.equal(r.cost, 5 * get(c.db, 'SELECT std_cost AS v FROM items WHERE id = ?', bag)!.v, 'the damaged one is a loss');
  assert.throws(() => s.reversePosting(c, shipment), /Reverse the return first/);

  s.returnSalesOrder(c, a, { rejected: 1, reason: '脫線', replace: 1, due_date: '2026-03-10' });
  const exchange = last();
  assert.deepEqual([line(a).status, line(a).shipped, line(a).ready], ['OPEN', 5, true]);
  s.shipSalesOrder(c, a, 1);
  assert.throws(() => s.reversePosting(c, exchange), /replacement has been shipped/);
  for (const p of [last(), exchange, refund, shipment]) s.reversePosting(c, p);
  assert.deepEqual([s.onHand(c, bag), line(a).shipped, line(a).returned, line(a).status], [10, 0, 0, 'OPEN']);
  assert.equal(q.report(c, '2026-03').revenue, 0);
});

test('a replacement does not bring a cancelled rest back to life', () => {
  const { c, bag, order, line } = workshop();
  s.countStock(c, bag, 4);
  const a = order(10, '2026-03-04');
  s.shipSalesOrder(c, a, 4);
  s.cancelSalesOrder(c, a);
  s.returnSalesOrder(c, a, { good: 2, reason: '換色', replace: 1, due_date: '2026-03-10' });
  assert.equal(line(a).qty - line(a).shipped, 2);
});

test('holidays are skipped when planning, and take capacity away', () => {
  const { c, bag, order } = workshop();
  assert.throws(() => s.addHolidays(c, { date: '2026-03-19', until: '2026-03-18', name: 'x' }), /follow/);
  s.addHolidays(c, { date: '2026-03-17', until: '2026-03-19', name: '連假' });
  assert.equal(addWorkdays('2026-03-20', -2, s.holidays(c)), '2026-03-13');
  order(2, '2026-03-20');
  s.executeMrp(c);
  assert.equal(q.mrp(c)!.planned.find((p: any) => p.item_id === bag)!.release_date, '2026-03-13');
  const { weeks, centers } = q.capacity(c);
  assert.deepEqual([weeks[2], centers[0].load[1].available, centers[0].load[2].available], ['2026-03-16', 40, 16]);
  s.deleteHoliday(c, '2026-03-17');
  assert.equal(q.calendar(c).length, 2);
});

test('reasons are your own list, and a count keeps its reason', () => {
  const { c, leather } = workshop();
  s.addReason(c, '縫線歪斜');
  assert.throws(() => s.addReason(c, '縫線歪斜'), /already exists/);
  for (const r of q.reasons(c).slice(1)) s.deleteReason(c, r.id);
  assert.throws(() => s.deleteReason(c, q.reasons(c)[0].id), /at least one/);
  s.countStock(c, leather, 10);
  s.countStock(c, leather, 8.5, '試裁用掉');
  assert.deepEqual(all(c.db, 'SELECT type, qty, note FROM stock_moves').map(m => ({ ...m })), [{ type: 'OPENING', qty: 10, note: '' }, { type: 'ADJUST', qty: -1.5, note: '試裁用掉' }]);
});

test('data saved by version 2 is upgraded without losing anything', () => {
  const db = new DatabaseSync(':memory:') as unknown as DB;
  db.exec(readFileSync(new URL('./fixtures/factory-v2.sql', import.meta.url), 'utf8'));
  const names = all(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map(r => r.name);
  const counts = () => names.filter(n => n !== 'reasons').map(n => [n, get(db, `SELECT COUNT(*) AS n FROM "${n}"`)!.n]);
  const before = [counts(), all(db, 'SELECT * FROM on_hand').map(r => ({ ...r }))];
  let saved = 0;
  migrate(db, () => { saved++; });
  assert.deepEqual([counts(), all(db, 'SELECT * FROM on_hand').map(r => ({ ...r }))], before);
  assert.deepEqual([saved, schemaVersion(db)], [1, SCHEMA_VERSION]);
  migrate(db, () => { saved++; });
  assert.equal(saved, 1, 'a current database is left alone');
  assert.throws(() => db.exec('DELETE FROM stock_moves'), /append-only/);
  assert.throws(() => db.exec('INSERT INTO bom_lines VALUES (1, 999, 1, 0)'), /FOREIGN KEY/);

  // Work that was under way continues, and old postings can still be corrected.
  const c: s.Ctx = { db, today: '2026-03-03' };
  assert.ok(q.reasons(c).some(r => r.name === '刮傷'));
  assert.equal(q.report(c, '2026-03').revenue, 3000);
  const running = q.workOrders(c).find(w => w.status === 'IN_PROGRESS')!;
  assert.equal(q.workOrder(c, running.id).operations[0].waiting, 1);
  const issue = get(db, "SELECT id FROM postings WHERE kind = 'ISSUE' AND source_id = ?", running.id)!.id;
  s.reversePosting(c, issue);
  assert.equal(q.workOrder(c, running.id).status, 'RELEASED');
  s.issueMaterials(c, running.id);
  s.reportOperation(c, q.workOrder(c, running.id).operations[0].id, { good: 1, minutes: 90 });
  s.returnSalesOrder(c, 1, { good: 1, reason: '換色' });
  for (const f of [q.dashboard, q.items, q.salesOrders, q.purchaseOrders, q.workOrders, q.mrp, q.kitting, q.capacity, q.postings]) f(c);
});
