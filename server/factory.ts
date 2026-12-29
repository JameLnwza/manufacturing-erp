/** Your own factory: starts empty, has no reset button, and is backed up automatically. */
import { exec } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app.ts';
import { dailyBackup, writeCopy } from './backup.ts';
import { localToday } from './dates.ts';
import { get } from './db.ts';
import { migrate, openDb } from './node-db.ts';
import { backupDir, factoryFile, factoryPort, webDir } from './paths.ts';

const url = `http://localhost:${factoryPort}`;
const openBrowser = () => {
  if (process.argv.includes('--open') && !process.env.ERP_NO_OPEN) exec(process.platform === 'win32' ? `start "" ${url}` : process.platform === 'darwin' ? `open ${url}` : `xdg-open ${url}`);
};
// Double-clicking twice must not start two programs on the same data.
const other = await fetch(`http://127.0.0.1:${factoryPort}/api/meta`).then(r => r.json(), () => null) as { live?: boolean } | null;
if (other?.live) {
  console.log('ERP 已經在執行，直接開啟瀏覽器。');
  openBrowser();
} else {
  const db = openDb(factoryFile);
  const status = { last: null as string | null, error: null as string | null };
  let saved = -1;
  const backup = () => {
    const change = get(db, 'SELECT COALESCE(MAX(id), 0) AS n FROM audit_log')!.n;
    if (change === saved && status.last?.startsWith(localToday())) return;
    try {
      dailyBackup(db, backupDir, localToday());
      saved = change;
      status.last = `${localToday()} ${new Date().toTimeString().slice(0, 5)}`;
      status.error = null;
    } catch (e) {
      status.error = String((e as Error).message);
      console.error('備份失敗：', e);
    }
  };
  mkdirSync(backupDir, { recursive: true });
  migrate(db, () => writeCopy(db, join(backupDir, `before-upgrade-${Date.now()}.db`)));
  backup();
  setInterval(backup, 10 * 60_000).unref();
  const stop = () => { backup(); process.exit(0); };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) process.on(signal, stop);

  createApp(db, { staticDir: webDir, factory: { backupDir, status, backup } }).listen(factoryPort, '127.0.0.1', () => {
    console.log(`\n  我的工廠 ERP 已啟動：${url}\n  資料檔：${factoryFile}\n  備份：${backupDir}\n\n  使用時請不要關閉這個視窗。按 Ctrl+C 結束。\n`);
    openBrowser();
  }).on('error', e => { console.error(`無法啟動，連接埠 ${factoryPort} 可能被其他程式使用：`, e.message); process.exit(1); });
}
