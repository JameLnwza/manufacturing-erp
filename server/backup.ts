import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DB } from './db.ts';

const DAILY = /^my-factory-\d{4}-\d{2}-\d{2}\.db$/;
const KEEP_DAYS = 60;

/** Write a complete, consistent copy. The old copy is replaced only once the new one is finished. */
export function writeCopy(db: DB, file: string) {
  const temp = file + '.tmp';
  rmSync(temp, { force: true });
  db.prepare('VACUUM INTO ?').run(temp);
  renameSync(temp, file);
}

/** One file per day, refreshed while the program runs. The newest 60 days are kept. */
export function dailyBackup(db: DB, dir: string, today: string): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `my-factory-${today}.db`);
  writeCopy(db, file);
  const old = readdirSync(dir).filter(f => DAILY.test(f)).sort().slice(0, -KEEP_DAYS);
  for (const f of old) rmSync(join(dir, f));
  return file;
}

/** Throws unless the file is a healthy database of this program. */
export function checkBackup(file: string) {
  if (!existsSync(file)) throw new Error(`找不到檔案：${file}`);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok') throw new Error('備份檔已損壞');
    db.prepare('SELECT COUNT(*) FROM stock_moves').get();
  } finally {
    db.close();
  }
}
