import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import initSqlJs, { type SqlJsStatic } from 'sql.js';
import { wrapSqlJs } from '../server/browser-db.ts';
import { get, type DB } from '../server/db.ts';
import { openDb } from '../server/node-db.ts';
import { dispatch, routes } from '../server/routes.ts';
import { resetDemo } from '../server/seed.ts';

const today = '2026-12-28';
let SQL: SqlJsStatic;
before(async () => { SQL = await initSqlJs(); });
const call = (db: DB, method: string, path: string, body = {}) => JSON.parse(JSON.stringify(dispatch({ db, today }, method, path, body)));

test('the browser version gives exactly the same answers as the server version', () => {
  const server = openDb();
  const browser = wrapSqlJs(new SQL.Database());
  for (const db of [server, browser]) resetDemo(db, today);
  const same = () => {
    for (const r of routes.filter(r => r.method === 'GET')) {
      const path = r.path.replace(':table', 'ledger').replace(':month', '2026-12').replace(':id', '41').replace('/items/41', '/items/1').replace('/sales-orders/41', '/sales-orders/1');
      assert.deepEqual(call(browser, 'GET', path), call(server, 'GET', path), path);
    }
  };
  same();
  const steps: [string, string, object][] = [
    ['POST', '/sales-orders', { customer_id: 1, lines: [{ item_id: 1, qty: 20, due_date: '2027-01-22' }, { item_id: 2, qty: 5, due_date: '2027-01-25' }] }],
    ['POST', '/mrp/run', {}],
  ];
  for (const [m, p, b] of steps) assert.deepEqual(call(browser, m, p, b), call(server, m, p, b));
  const ids = call(server, 'GET', '/mrp').planned.map((p: any) => p.id);
  assert.deepEqual(call(browser, 'POST', '/mrp/firm', { ids }), call(server, 'POST', '/mrp/firm', { ids }));
  same();
});

test('saved browser data can be reopened, with its rules intact', () => {
  const raw = new SQL.Database();
  resetDemo(wrapSqlJs(raw), today);
  const before = call(wrapSqlJs(raw), 'GET', '/dashboard');
  const reopened = wrapSqlJs(new SQL.Database(raw.export()));
  assert.deepEqual(call(reopened, 'GET', '/dashboard'), before);
  assert.throws(() => reopened.exec('DELETE FROM stock_moves'), /append-only/);
  assert.throws(() => reopened.exec("INSERT INTO bom_lines VALUES (1, 999, 1, 0)"), /FOREIGN KEY/);
});

test('a refused transaction changes nothing in the browser version', () => {
  const db = wrapSqlJs(new SQL.Database());
  resetDemo(db, today);
  const moves = () => get(db, 'SELECT COUNT(*) AS n FROM stock_moves')!.n;
  const n = moves();
  const wo = call(db, 'GET', '/work-orders').find((w: any) => w.status === 'RELEASED' && w.short);
  assert.throws(() => call(db, 'POST', `/work-orders/${wo.id}/issue`), /shortage/);
  assert.equal(moves(), n);
  assert.throws(() => call(db, 'GET', '/nope'), /No such endpoint/);
});
