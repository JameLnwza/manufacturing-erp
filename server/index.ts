import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app.ts';
import { localToday } from './dates.ts';
import { openDb } from './node-db.ts';
import { isEmpty, resetDemo } from './seed.ts';

const root = join(import.meta.dirname, '..');
mkdirSync(join(root, 'data'), { recursive: true });
const db = openDb(process.env.ERP_DB ?? join(root, 'data', 'erp.db'));
if (isEmpty(db)) {
  resetDemo(db, localToday());
  console.log('Demo factory created.');
}
// There is no login, so only listen on this computer unless HOST says otherwise.
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 4100);
createApp(db, localToday, join(root, 'dist')).listen(port, host, () => console.log(`ERP running at http://${host}:${port}`));
