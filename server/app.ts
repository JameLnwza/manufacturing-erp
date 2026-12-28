import express, { type NextFunction, type Request, type Response } from 'express';
import type { DB } from './db.ts';
import { localToday } from './dates.ts';
import { routes } from './routes.ts';
import * as s from './services.ts';

export function createApp(db: DB, today: () => string = localToday, staticDir?: string) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  const api = express.Router();
  for (const r of routes) {
    const method = r.method.toLowerCase() as 'get' | 'post' | 'patch';
    api[method](r.path, (req, res) => {
      // Requiring JSON means another website cannot post here without a CORS preflight, which we never grant.
      if (r.method !== 'GET' && !req.is('application/json')) throw new s.BizError('請使用 JSON 格式', 'JSON body required', 415);
      res.json(r.run({ db, today: today() }, req.body ?? {}, req.params as Record<string, string>) ?? { ok: true });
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
