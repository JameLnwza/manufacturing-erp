import { DatabaseSync } from 'node:sqlite';
import { ensureSchema, type DB } from './db.ts';

export function openDb(path = ':memory:'): DB {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  ensureSchema(db);
  return db;
}
