import express, { type NextFunction, type Request, type Response } from 'express';
import type { DB } from './db.ts';
import { localToday } from './dates.ts';
import * as q from './queries.ts';
import { resetDemo } from './seed.ts';
import * as s from './services.ts';

export function createApp(db: DB, today: () => string = localToday, staticDir?: string) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  const api = express.Router();
  const ctx = (): s.Ctx => ({ db, today: today() });
  const read = (path: string, fn: (c: s.Ctx, req: Request) => unknown) =>
    api.get(path, (req, res) => { res.json(fn(ctx(), req)); });
  const write = (method: 'post' | 'patch', path: string, fn: (c: s.Ctx, body: Record<string, any>, req: Request) => unknown) =>
    api[method](path, (req, res) => {
      // Requiring JSON means another website cannot post here without a CORS preflight, which we never grant.
      if (!req.is('application/json')) throw new s.BizError('請使用 JSON 格式', 'JSON body required', 415);
      res.json(fn(ctx(), req.body ?? {}, req) ?? { ok: true });
    });

  read('/dashboard', q.dashboard);
  read('/items', q.items);
  read('/items/:id', (c, r) => q.item(c, Number(r.params.id)));
  read('/partners', q.partners);
  read('/sales-orders', q.salesOrders);
  read('/purchase-orders', q.purchaseOrders);
  read('/work-orders', q.workOrders);
  read('/work-orders/:id', (c, r) => q.workOrder(c, Number(r.params.id)));
  read('/mrp', q.mrp);
  read('/kitting', q.kitting);
  read('/capacity', c => q.capacity(c));

  write('patch', '/items/:id', (c, b, r) => s.updateItem(c, r.params.id, b));
  write('post', '/items/:id/count', (c, b, r) => s.countStock(c, r.params.id, b.counted));
  write('post', '/sales-orders', (c, b) => s.createSalesOrder(c, b));
  write('post', '/sales-orders/:id/ship', (c, b, r) => s.shipSalesOrder(c, r.params.id, b.qty));
  write('post', '/sales-orders/:id/cancel', (c, _b, r) => s.cancelSalesOrder(c, r.params.id));
  write('post', '/mrp/run', c => ({ id: s.executeMrp(c) }));
  write('post', '/mrp/firm', (c, b) => ({ created: s.firmPlannedOrders(c, b.ids) }));
  write('post', '/po-lines/:id/receive', (c, b, r) => s.receivePoLine(c, r.params.id, b.good, b.rejected, String(b.reason ?? '')));
  write('patch', '/po-lines/:id', (c, b, r) => s.reschedulePoLine(c, r.params.id, b.due_date));
  write('patch', '/work-orders/:id', (c, b, r) => s.rescheduleWorkOrder(c, r.params.id, b));
  write('post', '/work-orders/:id/release', (c, _b, r) => s.releaseWorkOrder(c, r.params.id));
  write('post', '/work-orders/:id/issue', (c, _b, r) => s.issueMaterials(c, r.params.id));
  write('post', '/operations/:id/report', (c, b, r) => s.reportOperation(c, r.params.id, b));
  write('post', '/demo/reset', c => resetDemo(db, c.today));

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
