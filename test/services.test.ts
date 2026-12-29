import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { addWorkdays } from '../server/dates.ts';
import { all, get, type DB } from '../server/db.ts';
import { openDb } from '../server/node-db.ts';
import * as q from '../server/queries.ts';
import { resetDemo, seedMasterData } from '../server/seed.ts';
import * as s from '../server/services.ts';

let c: s.Ctx;
let id: Map<string, number>;
let customer: number;
beforeEach(() => {
  c = { db: openDb(), today: '2026-03-02' };
  const m = seedMasterData(c);
  id = m.item as Map<string, number>;
  customer = m.partner.get('C01')!;
});
const stock = (sku: string) => s.onHand(c, id.get(sku)!);
const order = (qty: number, due = '2026-04-30') => ({ id: s.createSalesOrder(c, { customer_id: customer, lines: [{ item_id: id.get('BK-CITY'), qty, due_date: due }] }).line_ids[0] });
const planned = () => all(c.db, 'SELECT p.*, i.sku FROM planned_orders p JOIN items i ON i.id = p.item_id WHERE run_id = (SELECT MAX(id) FROM mrp_runs)');
const firmWo = (sku: string) => {
  s.executeMrp(c);
  const [no] = s.firmPlannedOrders(c, [planned().find(p => p.sku === sku)!.id]);
  return get(c.db, 'SELECT * FROM work_orders WHERE no = ?', no)!;
};
const ops = (woId: number) => all(c.db, 'SELECT * FROM wo_operations WHERE wo_id = ? ORDER BY seq', woId);

test('order to cash: order, plan, build, ship', () => {
  const so = order(30);
  const wo = firmWo('BK-CITY');
  assert.equal(wo.qty, 15); // 30 ordered + 6 safety - 22 on hand = 14, rounded to a multiple of 5
  s.releaseWorkOrder(c, wo.id);
  // Only 14 frames in stock, so the kit is refused and nothing at all is issued.
  assert.throws(() => s.issueMaterials(c, wo.id), /shortage: FR-CITY/);
  assert.equal(stock('WS-700'), 16);

  s.countStock(c, id.get('FR-CITY')!, 20);
  s.issueMaterials(c, wo.id);
  assert.equal(stock('FR-CITY'), 5);
  const [assembly, pack] = ops(wo.id);
  s.reportOperation(c, assembly.id, { good: 15, scrap: 0, minutes: 750 });
  s.reportOperation(c, pack.id, { good: 14, scrap: 1, minutes: 220, reason: 'test' });
  assert.equal(stock('BK-CITY'), 36);
  assert.equal(q.workOrder(c, wo.id).status, 'CLOSED');

  s.shipSalesOrder(c, so.id, 10);
  assert.equal(get(c.db, 'SELECT status FROM so_lines WHERE id = ?', so.id)!.status, 'OPEN');
  s.shipSalesOrder(c, so.id, 20);
  assert.equal(get(c.db, 'SELECT status FROM so_lines WHERE id = ?', so.id)!.status, 'CLOSED');
  assert.equal(stock('BK-CITY'), 6);
});

test('firming every suggestion leaves nothing more to order', () => {
  order(40);
  for (let i = 0; i < 2; i++) {
    s.executeMrp(c);
    if (i === 0) s.firmPlannedOrders(c, planned().map(p => p.id));
  }
  assert.deepEqual(planned().map(p => `${p.sku} ${p.qty}`), []);
});

test('buy suggestions are grouped into one PO per supplier, and cannot be converted twice', () => {
  order(60);
  s.executeMrp(c);
  const buys = planned().filter(p => p.kind === 'BUY');
  const created = s.firmPlannedOrders(c, buys.map(p => p.id));
  const suppliers = new Set(buys.map(p => get(c.db, 'SELECT supplier_id FROM items WHERE id = ?', p.item_id)!.supplier_id));
  assert.equal(created.length, suppliers.size);
  assert.throws(() => s.firmPlannedOrders(c, [buys[0].id]), /Already converted/);
});

test('receiving: rejected parts do not enter stock and stay on order', () => {
  order(90);
  s.executeMrp(c);
  s.firmPlannedOrders(c, planned().filter(p => p.sku === 'DRIVE').map(p => p.id));
  const line = get(c.db, 'SELECT * FROM po_lines')!;
  const before = stock('DRIVE');
  assert.throws(() => s.receivePoLine(c, line.id, line.qty, 1, 'bad'), /more than the open/);
  assert.throws(() => s.receivePoLine(c, line.id, 1, 1), /reason is required/);
  s.receivePoLine(c, line.id, line.qty - 2, 2, 'bad');
  assert.equal(stock('DRIVE'), before + line.qty - 2);
  assert.equal(get(c.db, 'SELECT status FROM purchase_orders')!.status, 'OPEN');
  s.receivePoLine(c, line.id, 2);
  assert.equal(get(c.db, 'SELECT status FROM purchase_orders')!.status, 'CLOSED');
});

test('an operation cannot process more than the previous one passed on', () => {
  order(30);
  const wo = firmWo('BK-CITY');
  s.releaseWorkOrder(c, wo.id);
  const [assembly, pack] = ops(wo.id);
  assert.throws(() => s.reportOperation(c, assembly.id, { good: 1, minutes: 5 }), /Issue material/);
  s.countStock(c, id.get('FR-CITY')!, 20);
  s.issueMaterials(c, wo.id);
  s.reportOperation(c, assembly.id, { good: 5, minutes: 200 });
  assert.throws(() => s.reportOperation(c, pack.id, { good: 6, minutes: 80 }), /available \(5\)/);
});

test('invalid quantities are refused', () => {
  for (const qty of [0, -1, 1.5, NaN, '3', null]) assert.throws(() => order(qty as number), s.BizError);
  assert.throws(() => order(1, '2026-02-30'), s.BizError);
  assert.throws(() => order(1, '2026-01-01'), s.BizError);
  const so = order(50);
  assert.throws(() => s.shipSalesOrder(c, so.id, 23), /Not enough BK-CITY/);
});

test('the stock ledger cannot be edited', () => {
  assert.throws(() => c.db.exec('UPDATE stock_moves SET qty = 1'), /append-only/);
  assert.throws(() => c.db.exec('DELETE FROM stock_moves'), /append-only/);
});

test('standard cost rolls up from parts to finished goods', () => {
  const cost = (sku: string) => get(c.db, 'SELECT std_cost AS v FROM items WHERE sku = ?', sku)!.v;
  // Frame: tube 4.2*1.05*165 + paint .25*1.04*320 = 810.85; labor (4.5+42)/60*520 + (4+12)/60*460 = 525.67
  assert.equal(cost('FR-CITY'), 1336.52);
  const bike = cost('BK-CITY');
  s.updateItem(c, id.get('DRIVE'), { std_cost: 1950 });
  assert.equal(Math.round((cost('BK-CITY') - bike) * 100) / 100, 100);
  assert.throws(() => s.updateItem(c, id.get('BK-CITY'), { std_cost: 1 }), /rolled up/);
});

test('demo history is consistent: no negative stock and ledger agrees with documents', () => {
  const db: DB = openDb();
  for (const today of ['2026-12-28', '2027-02-14', '2027-07-01']) {
    resetDemo(db, today);
    assert.equal(get(db, 'SELECT COUNT(*) AS n FROM (SELECT SUM(qty) OVER (PARTITION BY item_id ORDER BY id) AS b FROM stock_moves) WHERE b < -0.001')!.n, 0);
    const one = (sql: string) => Math.round(get(db, sql)!.v * 1000);
    assert.equal(one("SELECT -SUM(qty) AS v FROM stock_moves WHERE type = 'SHIPMENT'"), one('SELECT SUM(shipped) AS v FROM so_lines'));
    assert.equal(one("SELECT SUM(qty) AS v FROM stock_moves WHERE type = 'PO_RECEIPT'"), one('SELECT SUM(received) AS v FROM po_lines'));
    assert.equal(one("SELECT SUM(qty) AS v FROM stock_moves WHERE type = 'WO_RECEIPT'"), one('SELECT SUM(good) AS v FROM work_orders'));
    assert.equal(one("SELECT -SUM(qty) AS v FROM stock_moves WHERE type = 'WO_ISSUE'"), one('SELECT SUM(issued) AS v FROM wo_materials'));
    const ctx = { db, today };
    s.executeMrp(ctx);
    assert.ok(q.mrp(ctx)!.planned.some((p: any) => p.late), `the rush order should create late suggestions on ${today}`);
    assert.ok(addWorkdays(today, 1) > today);
  }
});
