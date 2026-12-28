import type { Database } from 'sql.js';
import type { DB, Row } from './db.ts';

/** Gives SQLite-in-the-browser (sql.js) the same small interface as node:sqlite. */
export function wrapSqlJs(raw: Database): DB {
  raw.run('PRAGMA foreign_keys = ON');
  return {
    exec: sql => { raw.exec(sql); },
    prepare: sql => {
      const rows = (params: any[], limit = Infinity) => {
        const st = raw.prepare(sql);
        try {
          st.bind(params);
          const out: Row[] = [];
          while (out.length < limit && st.step()) out.push(st.getAsObject());
          return out;
        } finally {
          st.free();
        }
      };
      return {
        all: (...p) => rows(p),
        get: (...p) => rows(p, 1)[0],
        run: (...p) => { rows(p); return { lastInsertRowid: raw.exec('SELECT last_insert_rowid()')[0].values[0][0] as number }; },
      };
    },
  };
}
