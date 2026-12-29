/** Demo factory: sample data that can be reset at any time. For real data, see factory.ts. */
import { createApp } from './app.ts';
import { writeCopy } from './backup.ts';
import { localToday } from './dates.ts';
import { SCHEMA_VERSION, schemaVersion } from './db.ts';
import { openDb } from './node-db.ts';
import { demoFile, webDir } from './paths.ts';
import { isEmpty, resetDemo } from './seed.ts';

const db = openDb(demoFile);
const outdated = schemaVersion(db) !== SCHEMA_VERSION;
if (outdated) {
  const copy = demoFile.replace(/\.db$/, '') + `.old-${Date.now()}.db`;
  writeCopy(db, copy);
  console.log(`Demo data was made by another version. Saved to ${copy} and rebuilt.`);
}
if (outdated || isEmpty(db)) resetDemo(db, localToday());

// There is no login, so only listen on this computer unless HOST says otherwise.
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 4100);
createApp(db, { staticDir: webDir }).listen(port, host, () => console.log(`ERP demo running at http://${host}:${port}`));
