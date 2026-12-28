/**
 * The online version: the same business logic as the server, running inside the visitor's browser.
 * Data is kept in this browser (IndexedDB) and never sent anywhere, so every visitor has a private factory.
 */
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';
import { wrapSqlJs } from '../../server/browser-db.ts';
import { localToday } from '../../server/dates.ts';
import { ensureSchema, type DB } from '../../server/db.ts';
import { dispatch } from '../../server/routes.ts';
import { isEmpty, resetDemo } from '../../server/seed.ts';
import { BizError } from '../../server/services.ts';

const KEY = 'erp-v1'; // change when the schema changes, so old saved data is not loaded

function store<T>(mode: IDBTransactionMode, use: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('manufacturing-erp', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('files', mode);
      const req = use(tx.objectStore('files'));
      tx.oncomplete = () => { open.result.close(); resolve(req.result); };
      tx.onabort = () => { open.result.close(); reject(tx.error); };
    };
  });
}

let sql: Promise<SqlJsStatic> | undefined;
let current: Promise<{ raw: Database; db: DB }> | undefined;
// Another tab changed the data: forget our copy and read the saved one next time.
const tabs = new BroadcastChannel('manufacturing-erp');
tabs.onmessage = () => { current = undefined; };

async function save(raw: Database) {
  const bytes = raw.export();
  raw.run('PRAGMA foreign_keys = ON'); // export() reopens the database, which resets this
  try {
    await store('readwrite', s => s.put(bytes, KEY));
    tabs.postMessage('changed');
  } catch (e) {
    console.warn('Changes will be lost when this page closes:', e); // e.g. storage blocked by the browser
  }
}

async function load() {
  sql ??= initSqlJs({ locateFile: () => wasmUrl });
  const SQL = await sql;
  const saved = await store<Uint8Array | undefined>('readonly', s => s.get(KEY)).catch(() => undefined);
  const raw = new SQL.Database(saved);
  const db = wrapSqlJs(raw);
  ensureSchema(db);
  if (isEmpty(db)) {
    resetDemo(db, localToday());
    await save(raw);
  }
  return { raw, db };
}

export async function localApi(path: string, method: string, body: unknown): Promise<{ data?: any; error?: { zh: string; en: string } }> {
  try {
    current ??= load().catch(e => { current = undefined; sql = undefined; throw e; });
    const { raw, db } = await current;
    // Copy through JSON, exactly as a network call would.
    const data = JSON.parse(JSON.stringify(dispatch({ db, today: localToday() }, method, path, (body ?? {}) as Record<string, any>)));
    if (method !== 'GET') await save(raw);
    return { data };
  } catch (e) {
    if (e instanceof BizError) return { error: { zh: e.zh, en: e.message } };
    console.error(e);
    return { error: { zh: '系統發生錯誤，請重新整理頁面', en: 'Something went wrong. Please reload the page' } };
  }
}
