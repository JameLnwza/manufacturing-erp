/** npm run restore -- <backup file>. The current data is set aside, never deleted. */
import { copyFileSync, existsSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkBackup } from './backup.ts';
import { factoryFile, factoryPort } from './paths.ts';

const from = process.argv[2] && resolve(process.argv[2]);
if (!from) {
  console.error('用法：npm run restore -- "備份檔路徑"');
  process.exit(1);
}
const running = await fetch(`http://127.0.0.1:${factoryPort}/api/meta`).then(() => true, () => false);
if (running) {
  console.error('ERP 還在執行。請先關閉它的視窗，再還原。');
  process.exit(1);
}
try {
  checkBackup(from);
  const aside = factoryFile.replace(/\.db$/, `.before-restore-${Date.now()}.db`);
  // The -wal file holds recent changes, so it has to move together with the database.
  for (const ext of ['', '-wal', '-shm']) if (existsSync(factoryFile + ext)) renameSync(factoryFile + ext, aside + ext);
  copyFileSync(from, factoryFile);
  checkBackup(factoryFile);
  console.log(`已還原：${from}\n原本的資料保留在：${aside}`);
} catch (e) {
  console.error(`沒有還原：${(e as Error).message}`);
  process.exit(1);
}
