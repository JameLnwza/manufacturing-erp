import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addWorkdays } from '../server/dates.ts';
import { componentQty, lotSize, lowLevelCodes, runMrp, type MrpInput, type MrpItem } from '../server/mrp.ts';

const MON = '2026-03-02';
const item = (id: number, over: Partial<MrpItem> = {}): MrpItem =>
  ({ id, sku: `I${id}`, made: false, whole: true, leadTime: 2, safetyStock: 0, lotMin: 0, lotMultiple: 0, ...over });
const plan = (over: Partial<MrpInput>) =>
  runMrp({ today: MON, items: [item(1)], bom: [], onHand: new Map(), demands: [], supplies: [], ...over });

test('workday math skips weekends in both directions', () => {
  assert.equal(addWorkdays('2026-03-06', 1), '2026-03-09');
  assert.equal(addWorkdays('2026-03-09', -1), '2026-03-06');
  assert.equal(addWorkdays('2026-03-08', -1), '2026-03-06');
});

test('stock on hand is used before anything is ordered', () => {
  const r = plan({ onHand: new Map([[1, 10]]), demands: [{ itemId: 1, qty: 10, date: '2026-03-20', ref: 'SO' }] });
  assert.equal(r.planned.length, 0);
});

test('net requirement is rounded to the lot rule and offset by lead time', () => {
  const r = plan({
    items: [item(1, { lotMin: 20, lotMultiple: 10, leadTime: 3 })], onHand: new Map([[1, 5]]),
    demands: [{ itemId: 1, qty: 30, date: '2026-03-16', ref: 'SO' }],
  });
  assert.equal(r.planned.length, 1);
  assert.equal(r.planned[0].qty, 30); // short 25 -> next multiple of 10
  assert.equal(r.planned[0].dueDate, '2026-03-16');
  assert.equal(r.planned[0].releaseDate, '2026-03-11');
  assert.equal(r.planned[0].late, false);
});

test('demand explodes through every BOM level, pegged to the sales order', () => {
  const r = plan({
    items: [item(1, { made: true }), item(2, { made: true }), item(3)],
    bom: [{ parentId: 1, componentId: 2, qty: 2, scrapPct: 0 }, { parentId: 2, componentId: 3, qty: 3, scrapPct: 10 }],
    onHand: new Map([[2, 4]]),
    demands: [{ itemId: 1, qty: 10, date: '2026-03-20', ref: 'SO-1' }],
  });
  assert.deepEqual(r.planned.map(p => [p.itemId, p.kind, p.qty, p.dueDate]), [
    [1, 'MAKE', 10, '2026-03-20'], [2, 'MAKE', 16, '2026-03-18'], [3, 'BUY', 53, '2026-03-16'], // 16*3*1.1 = 52.8
  ]);
  assert.deepEqual(r.planned[2].roots, ['SO-1']);
});

test('a shared component is netted once, after all of its parents', () => {
  const r = plan({
    items: [item(3), item(2, { made: true }), item(1, { made: true })],
    bom: [{ parentId: 1, componentId: 2, qty: 1, scrapPct: 0 }, { parentId: 1, componentId: 3, qty: 1, scrapPct: 0 }, { parentId: 2, componentId: 3, qty: 1, scrapPct: 0 }],
    onHand: new Map([[3, 10]]),
    demands: [{ itemId: 1, qty: 10, date: '2026-03-20', ref: 'SO' }],
  });
  assert.equal(r.planned.filter(p => p.itemId === 3).reduce((n, p) => n + p.qty, 0), 10);
});

test('an existing order that arrives too late is pulled in, not duplicated', () => {
  const r = plan({
    demands: [{ itemId: 1, qty: 10, date: '2026-03-10', ref: 'SO' }],
    supplies: [{ itemId: 1, qty: 10, date: '2026-03-20', ref: 'PO-1' }],
  });
  assert.equal(r.planned.length, 0);
  assert.deepEqual(r.messages, [{ itemId: 1, type: 'RESCHEDULE_IN', ref: 'PO-1', qty: 10, from: '2026-03-20', to: '2026-03-10' }]);
});

test('an order that should already have started is flagged late', () => {
  const r = plan({ items: [item(1, { leadTime: 10 })], demands: [{ itemId: 1, qty: 1, date: '2026-03-06', ref: 'SO' }] });
  assert.equal(r.planned[0].late, true);
});

test('refilling safety stock is not urgent, until real demand needs it', () => {
  const items = [item(1, { leadTime: 5, safetyStock: 10 })];
  const calm = plan({ items, onHand: new Map([[1, 4]]) });
  assert.deepEqual([calm.planned[0].qty, calm.planned[0].late, calm.planned[0].dueDate], [6, false, '2026-03-09']);
  const urgent = plan({ items, onHand: new Map([[1, 4]]), demands: [{ itemId: 1, qty: 8, date: '2026-03-04', ref: 'SO' }] });
  assert.equal(urgent.planned[0].dueDate, '2026-03-04');
  assert.equal(urgent.planned[0].late, true);
  assert.deepEqual(urgent.planned[0].roots, ['SO']);
});

test('BOM loops are rejected', () => {
  const line = (parentId: number, componentId: number) => ({ parentId, componentId, qty: 1, scrapPct: 0 });
  assert.throws(() => lowLevelCodes([1, 2], [line(1, 2), line(2, 1)]), /BOM loop/);
});

test('quantity helpers do not over-round floating point values', () => {
  assert.equal(componentQty(100, 0.07, 0, true), 7); // 100 * 0.07 = 7.000000000000001
  assert.equal(lotSize(4.2, { lotMin: 0, lotMultiple: 0.1, whole: false }), 4.2);
});
