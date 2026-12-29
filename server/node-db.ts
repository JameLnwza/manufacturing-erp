import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureSchema, MIGRATIONS, SCHEMA_VERSION, schemaVersion, tx, type DB } from './db.ts';

export function openDb(path = ':memory:'): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // FULL: a confirmed transaction survives a power cut.
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
  ensureSchema(db);
  return db;
}

/** Bring real data up to the current version, after `backup` has saved a copy. */
export function migrate(db: DB, backup: () => void) {
  let version = schemaVersion(db);
  if (version > SCHEMA_VERSION) throw new Error('資料是用較新版本的程式建立的，請更新程式');
  if (version === SCHEMA_VERSION) return;
  backup();
  tx(db, () => {
    for (; version < SCHEMA_VERSION; version++) {
      const step = MIGRATIONS[version];
      if (!step) throw new Error(`無法從版本 ${version} 升級資料`);
      db.exec(step);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    }
  });
}
