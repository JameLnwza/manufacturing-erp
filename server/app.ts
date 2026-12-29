import express, { type NextFunction, type Request, type Response } from 'express';
import type { DB } from './db.ts';
import { localToday } from './dates.ts';
import { routes } from './routes.ts';
import * as s from './services.ts';

interface Options {
  today?: () => string;
  staticDir?: string;
  /** Present when serving real data: no demo reset, and backups are available. */
  factory?: { backupDir: string; status: { last: string | null; error: string | null }; backup: () => void };
}

export function createApp(db: DB, { today = localToday, staticDir, factory }: Options = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Refuse other host names, so a website cannot reach this program by pointing its own domain at this computer.
  if (!process.env.HOST) {
    app.use((req, _res, next) => {
      if (!['localhost', '127.0.0.1', '[::1]'].includes((req.headers.host ?? '').replace(/:\d+$/, ''))) throw new s.BizError('不允許的主機名稱', 'Host not allowed', 403);
      next();
    });
  }
  app.use(express.json({ limit: '5mb' }));

  const api = express.Router();
  api.get('/meta', (_req, res) => { res.json({ live: !!factory, today: today(), backupDir: factory?.backupDir, ...factory?.status }); });
  if (factory) {
    api.get('/backup', (_req, res) => {
      factory.backup();
      const name = `my-factory-${today()}.db`;
      // Never hand out an old copy as if it were current.
      if (factory.status.error) throw new s.BizError(`備份失敗：${factory.status.error}`, `Backup failed: ${factory.status.error}`, 500);
      res.download(name, name, { root: factory.backupDir });
    });
  }
  for (const r of routes) {
    if (factory && r.path === '/demo/reset') continue;
    const method = r.method.toLowerCase() as 'get' | 'post' | 'patch' | 'delete';
    api[method](r.path, (req, res) => {
      // Requiring JSON means another website cannot post here without a CORS preflight, which we never grant.
      if (r.method !== 'GET' && !req.is('application/json')) throw new s.BizError('請使用 JSON 格式', 'JSON body required', 415);
      const result = r.run({ db, today: today() }, req.body ?? {}, req.params as Record<string, string>);
      res.json(result === undefined ? { ok: true } : result); // null is a real answer: nothing there yet
    });
  }

  api.use((_req, _res) => { throw new s.BizError('找不到這個 API', 'No such endpoint', 404); });
  app.use('/api', api);
  if (staticDir) app.use(express.static(staticDir));

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const known = err instanceof s.BizError;
    const status = known ? err.status : err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error(err);
    res.status(status).json({
      zh: known ? err.zh : status === 500 ? '系統發生錯誤，資料沒有變更' : '請求格式不正確',
      en: known ? err.message : status === 500 ? 'Something went wrong; nothing was changed' : 'Malformed request',
    });
  });
  return app;
}
