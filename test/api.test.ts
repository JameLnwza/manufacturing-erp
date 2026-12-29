import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.ts';
import { openDb } from '../server/node-db.ts';
import { resetDemo } from '../server/seed.ts';

const today = '2026-12-28';
const db = openDb();
const server = createApp(db, { today: () => today }).listen(0, '127.0.0.1');
let base = '';
before(async () => {
  resetDemo(db, today);
  if (!server.listening) await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
after(() => server.close());
const post = (path: string, body: unknown, type = 'application/json') =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) });

test('every read endpoint answers', async () => {
  for (const p of ['/dashboard', '/items', '/items/1', '/partners', '/sales-orders', '/purchase-orders', '/work-orders', '/work-orders/1', '/mrp', '/capacity', '/kitting', '/work-centers', '/settings', '/reasons', '/holidays', '/reports/2026-12', '/postings', '/export/items']) {
    const r = await fetch(base + p);
    assert.equal(r.status, 200, p);
    await r.json();
  }
});

test('errors are bilingual and use sensible status codes', async () => {
  const bad = await post('/sales-orders', { customer_id: 1, lines: [{ item_id: 1, qty: -5, due_date: today }] });
  assert.equal(bad.status, 422);
  const body = await bad.json() as any;
  assert.ok(body.zh && body.en);
  assert.equal((await fetch(base + '/items/999')).status, 404);
  assert.equal((await fetch(base + '/nope')).status, 404);
  assert.equal((await post('/mrp/run', {}, 'text/plain')).status, 415);
});

test('MRP result goes stale when demand changes', async () => {
  const mrp = async () => await (await fetch(base + '/mrp')).json() as any;
  await post('/mrp/run', {});
  assert.equal((await mrp()).stale, false);
  assert.equal((await post('/sales-orders', { customer_id: 1, lines: [{ item_id: 1, qty: 5, due_date: '2027-02-01' }] })).status, 200);
  assert.equal((await mrp()).stale, true);
});
