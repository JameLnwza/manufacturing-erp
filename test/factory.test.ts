import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app.ts';
import { checkBackup, dailyBackup } from '../server/backup.ts';
import { all, get, SCHEMA_VERSION, schemaVersion } from '../server/db.ts';
import { migrate, openDb } from '../server/node-db.ts';
import * as q from '../server/queries.ts';
import { resetDemo } from '../server/seed.ts';
import * as s from '../server/services.ts';
import { exportTable, importTable, parseCsv, TABLES, toCsv } from '../server/tables.ts';

const today = '2026-03-02';
const blank = (): s.Ctx => ({ db: openDb(), today });
const stock = (c: s.Ctx, id: number) => s.onHand(c, id);

/** A tiny business typed in from nothing: a table made of one top and four legs. */
function workshop() {
  const c = blank();
  const supplier = s.savePartner(c, null, { kind: 'SUPPLIER', code: 'S1', name: '木材行' }).id;
  const customer = s.savePartner(c, null, { kind: 'CUSTOMER', code: 'C1', name: '咖啡店' }).id;
  const wc = s.saveWorkCenter(c, null, { code: 'BENCH', name: '工作桌', hours_per_day: 8, rate: 300 }).id;
  const top = s.createItem(c, { sku: 'TOP', name: '桌面', type: 'RM', std_cost: 500, supplier_id: supplier, lead_time: 3 }).id;
  const leg = s.createItem(c, { sku: 'LEG', name: '桌腳', type: 'RM', std_cost: 80, supplier_id: supplier, lead_time: 3 }).id;
  const table = s.createItem(c, { sku: 'TABLE', name: '餐桌', type: 'FG', price: 3000, lead_time: 2 }).id;
  s.saveBom(c, table, [{ component_id: top, qty: 1 }, { component_id: leg, qty: 4 }]);
  s.saveRouting(c, table, [{ work_center_id: wc, name: '組裝', run_min: 30 }, { work_center_id: wc, name: '上漆', run_min: 20 }]);
  return { c, supplier, customer, wc, top, leg, table };
}

test('an empty factory shows every page without failing', () => {
  const c = blank();
  s.executeMrp(c);
  for (const f of [q.dashboard, q.items, q.salesOrders, q.purchaseOrders, q.workOrders, q.mrp, q.kitting, q.capacity, q.postings]) f(c);
});

test('your own product, from first entry to shipment', () => {
  const { c, supplier, customer, top, leg, table } = workshop();
  assert.equal(get(c.db, 'SELECT std_cost AS v FROM items WHERE id = ?', table)!.v, 500 + 320 + 250);
  const so = s.createSalesOrder(c, { customer_id: customer, lines: [{ item_id: table, qty: 3, due_date: '2026-03-20' }, { item_id: leg, qty: 2, price: 120, due_date: '2026-03-10' }] });
  assert.deepEqual(q.salesOrders(c).map(l => l.no).sort(), ['SO-0001-1', 'SO-0001-2']);

  const po = s.createPurchaseOrder(c, { supplier_id: supplier, lines: [{ item_id: top, qty: 3, price: 480, due_date: '2026-03-05' }, { item_id: leg, qty: 14, due_date: '2026-03-05' }] });
  const { no } = s.openWorkOrder(c, { item_id: table, qty: 3, start_date: '2026-03-06', due_date: '2026-03-10' });
  s.executeMrp(c);
  assert.deepEqual(q.mrp(c)!.planned, [], 'orders opened by hand already cover the demand');

  for (const l of all(c.db, 'SELECT * FROM po_lines WHERE po_id = ?', po.id)) s.receivePoLine(c, l.id, l.qty);
  const wo = get(c.db, 'SELECT * FROM work_orders WHERE no = ?', no)!;
  s.releaseWorkOrder(c, wo.id);
  s.issueMaterials(c, wo.id);
  for (const o of all(c.db, 'SELECT * FROM wo_operations WHERE wo_id = ? ORDER BY seq', wo.id)) s.reportOperation(c, o.id, { good: 3, minutes: 60 });
  s.shipSalesOrder(c, so.line_ids[0], 3);
  s.shipSalesOrder(c, so.line_ids[1], 2);
  assert.deepEqual([stock(c, table), stock(c, top), stock(c, leg)], [0, 0, 0]);
});

test('every kind of mistake can be reversed, in the right order', () => {
  const { c, customer, supplier, top, leg, table } = workshop();
  const last = () => get(c.db, 'SELECT MAX(id) AS id FROM postings WHERE reversed_on IS NULL')!.id;
  const po = s.createPurchaseOrder(c, { supplier_id: supplier, lines: [{ item_id: top, qty: 2, due_date: today }] });
  const line = get(c.db, 'SELECT * FROM po_lines WHERE po_id = ?', po.id)!;
  s.receivePoLine(c, line.id, 2);
  const receipt = last();
  s.reversePosting(c, receipt);
  assert.equal(stock(c, top), 0);
  assert.equal(get(c.db, 'SELECT status FROM purchase_orders WHERE id = ?', po.id)!.status, 'OPEN');
  assert.throws(() => s.reversePosting(c, receipt), /already been reversed/);

  s.receivePoLine(c, line.id, 2);
  const used = last();
  s.countStock(c, leg, 8);
  const wo = get(c.db, 'SELECT * FROM work_orders WHERE no = ?', s.openWorkOrder(c, { item_id: table, qty: 2, start_date: today, due_date: today }).no)!;
  s.releaseWorkOrder(c, wo.id);
  s.issueMaterials(c, wo.id);
  const issue = last();
  assert.throws(() => s.reversePosting(c, used), /Not enough TOP/); // already consumed
  const [first, second] = all(c.db, 'SELECT * FROM wo_operations WHERE wo_id = ? ORDER BY seq', wo.id);
  s.reportOperation(c, first.id, { good: 2, minutes: 60 });
  const report1 = last();
  s.reportOperation(c, second.id, { good: 1, scrap: 1, minutes: 40, reason: '刮傷' });
  const report2 = last();
  assert.throws(() => s.reversePosting(c, issue), /Reverse the reports first/);
  assert.throws(() => s.reversePosting(c, report1), /next operation/);

  const so = s.createSalesOrder(c, { customer_id: customer, lines: [{ item_id: table, qty: 1, due_date: today }] });
  s.shipSalesOrder(c, so.line_ids[0], 1);
  const shipment = last();
  assert.throws(() => s.reversePosting(c, report2), /Not enough TABLE/); // already shipped

  for (const p of [shipment, report2, report1, issue, used]) s.reversePosting(c, p);
  assert.deepEqual([stock(c, table), stock(c, top), stock(c, leg)], [0, 0, 8]);
  const after = q.workOrder(c, wo.id);
  assert.deepEqual([after.status, after.good, after.scrap, after.cost.act_material, after.cost.act_labor], ['RELEASED', 0, 0, 0, 0]);
  assert.equal(q.dashboard(c).yield, null, 'reversed reports do not count in yield');
});

test('a reversal uses the original cost even if the standard changed since', () => {
  const { c, supplier, top } = workshop();
  const po = s.createPurchaseOrder(c, { supplier_id: supplier, lines: [{ item_id: top, qty: 1, due_date: today }] });
  s.receivePoLine(c, get(c.db, 'SELECT id FROM po_lines WHERE po_id = ?', po.id)!.id, 1);
  s.updateItem(c, top, { std_cost: 900 });
  s.reversePosting(c, 1);
  assert.equal(get(c.db, 'SELECT SUM(qty * unit_cost) AS v FROM stock_moves WHERE item_id = ?', top)!.v, 0);
});

test('open quantities can be cancelled and stop driving MRP', () => {
  const { c, customer, supplier, top, table } = workshop();
  const so = s.createSalesOrder(c, { customer_id: customer, lines: [{ item_id: table, qty: 3, due_date: '2026-03-20' }] });
  const { no } = s.openWorkOrder(c, { item_id: table, qty: 3, start_date: today, due_date: today });
  const po = s.createPurchaseOrder(c, { supplier_id: supplier, lines: [{ item_id: top, qty: 5, due_date: today }] });
  const line = get(c.db, 'SELECT * FROM po_lines WHERE po_id = ?', po.id)!;
  s.receivePoLine(c, line.id, 2);
  s.closePoLine(c, line.id);
  assert.throws(() => s.receivePoLine(c, line.id, 1), /not found/);
  s.closeWorkOrder(c, get(c.db, 'SELECT id FROM work_orders WHERE no = ?', no)!.id);
  s.cancelSalesOrder(c, so.line_ids[0]);
  s.executeMrp(c);
  assert.deepEqual(q.mrp(c)!.planned, []);
  assert.equal(q.items(c).every(i => i.on_order === 0 && i.reserved === 0), true);
});

test('master data is protected against mistakes', () => {
  const { c, supplier, top, leg, table, wc } = workshop();
  const bad = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: Error) => e instanceof s.BizError && re.test(e.message), String(re));
  bad(() => s.createItem(c, { sku: 'TOP', name: 'x', type: 'RM' }), /already exists/);
  bad(() => s.createItem(c, { sku: 'A,B', name: 'x', type: 'RM' }), /commas/);
  bad(() => s.createItem(c, { sku: 'NEW', name: 'x', type: 'RM', std_cost: -1 }), /0 or more/);
  assert.equal(get(c.db, "SELECT COUNT(*) AS n FROM items WHERE sku = 'NEW'")!.n, 0);
  bad(() => s.deleteItem(c, top), /in use/);
  bad(() => s.deletePartner(c, supplier), /in use/);
  bad(() => s.deleteWorkCenter(c, wc), /in use/);
  bad(() => s.saveBom(c, table, [{ component_id: leg, qty: 1 }, { component_id: leg, qty: 2 }]), /twice/);
  assert.equal(all(c.db, 'SELECT * FROM bom_lines').length, 2, 'a refused BOM leaves the old one in place');
  const sub = s.createItem(c, { sku: 'SUB', name: '半成品', type: 'SA' }).id;
  s.saveBom(c, sub, [{ component_id: table, qty: 1 }]);
  bad(() => s.saveBom(c, table, [{ component_id: sub, qty: 1 }]), /contain itself/);
  bad(() => s.openWorkOrder(c, { item_id: sub, qty: 1, start_date: today, due_date: today }), /no routing/);
  s.saveBom(c, sub, []);
  s.deleteItem(c, sub);
  const glue = s.createItem(c, { sku: 'GLUE', name: '膠', type: 'RM', uom: 'KG', whole: false }).id;
  s.countStock(c, glue, 1.25);
  bad(() => s.countStock(c, top, 1.5), /whole/);
});

test('CSV: tricky text survives a round trip', () => {
  const rows = [['a,b', 'say "hi"', 'two\nlines'], ['1', '', '中文']];
  assert.deepEqual(parseCsv('\uFEFF' + toCsv(['x', 'y', 'z'], rows)).slice(1), rows);
});

test('a whole factory can be exported and imported into an empty one', () => {
  const from = blank();
  resetDemo(from.db, today);
  s.addHolidays(from, { date: '2026-02-27', until: '2026-03-01', name: '連假' });
  const to = blank();
  const tables = Object.keys(TABLES).filter(t => TABLES[t].save || TABLES[t].saveGroup);
  for (const t of tables) importTable(to, t, exportTable(from, t).csv);
  for (const t of tables) assert.equal(exportTable(to, t).csv, exportTable(from, t).csv, t);
});

test('a bad import line is named and nothing is saved', () => {
  const c = blank();
  const csv = toCsv(TABLES.items.headers, [['OK', '好', '採購件', 'PCS', '是', 1, 0, 0, 0, 10, 0, ''], ['NG', '壞', '採購件', 'PCS', '是', 'abc', 0, 0, 0, 10, 0, '']]);
  assert.throws(() => importTable(c, 'items', csv), /Line 3: .*"abc" is not a number/);
  assert.equal(q.items(c).length, 0);
  assert.throws(() => importTable(c, 'items', 'x,y\n1,2'), /Missing columns/);
  assert.throws(() => importTable(c, 'ledger', 'x'), /export only/);
  assert.throws(() => importTable(c, 'constructor', 'x'), /No such table/);
});

test('backups are complete, old ones are pruned, and other files are left alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'erp-'));
  try {
    const { c, top } = workshop();
    s.countStock(c, top, 7);
    writeFileSync(join(dir, 'notes.txt'), 'mine');
    for (let i = 1; i <= 28; i++) for (const m of ['01', '02', '03']) writeFileSync(join(dir, `my-factory-2025-${m}-${String(i).padStart(2, '0')}.db`), 'old');
    dailyBackup(c.db, dir, today);
    const file = dailyBackup(c.db, dir, today); // refreshing the same day works
    const files = readdirSync(dir);
    assert.equal(files.filter(f => f.endsWith('.db')).length, 60);
    assert.ok(files.includes('notes.txt'));
    checkBackup(file);
    const copy = openDb(file);
    assert.equal(s.onHand({ db: copy, today }, top), 7);
    (copy as any).close();
    writeFileSync(join(dir, 'broken.db'), 'not a database');
    assert.throws(() => checkBackup(join(dir, 'broken.db')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('data from an unknown version is refused, not damaged', () => {
  const { db } = blank();
  assert.equal(schemaVersion(db), SCHEMA_VERSION);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  assert.throws(() => migrate(db, () => {}), /較新版本/);
});

test('real data cannot be reset or reached under another host name', async () => {
  const server = createApp(openDb(), { today: () => today, factory: { backupDir: tmpdir(), status: { last: null, error: null }, backup: () => {} } }).listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const { port } = server.address() as AddressInfo;
  const send = (method: string, path: string, host: string) => new Promise<number>((resolve, reject) => {
    request({ host: '127.0.0.1', port, method, path, headers: { host, 'content-type': 'application/json' } }, r => { r.resume(); resolve(r.statusCode!); }).on('error', reject).end(method === 'POST' ? '{}' : undefined);
  });
  try {
    const base = `http://localhost:${port}/api`;
    assert.equal(await fetch(`${base}/mrp`).then(r => r.json()), null, 'MRP that never ran is null, not an object');
    assert.equal(await send('POST', '/api/demo/reset', `localhost:${port}`), 404);
    assert.equal(await send('GET', '/api/items', `localhost:${port}`), 200);
    assert.equal(await send('GET', '/api/items', 'evil.example'), 403);
  } finally {
    server.close();
  }
});
