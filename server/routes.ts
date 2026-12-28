/** Every endpoint, independent of how it is served: Express on a computer, or directly inside the browser. */
import * as q from './queries.ts';
import { resetDemo } from './seed.ts';
import * as s from './services.ts';

type Params = Record<string, string>;
export interface Route {
  method: 'GET' | 'POST' | 'PATCH';
  path: string;
  run: (c: s.Ctx, body: Record<string, any>, p: Params) => unknown;
}
const get = (path: string, fn: (c: s.Ctx, p: Params) => unknown): Route => ({ method: 'GET', path, run: (c, _b, p) => fn(c, p) });
const post = (path: string, run: Route['run']): Route => ({ method: 'POST', path, run });
const patch = (path: string, run: Route['run']): Route => ({ method: 'PATCH', path, run });

export const routes: Route[] = [
  get('/dashboard', q.dashboard),
  get('/items', q.items),
  get('/items/:id', (c, p) => q.item(c, Number(p.id))),
  get('/partners', q.partners),
  get('/sales-orders', q.salesOrders),
  get('/purchase-orders', q.purchaseOrders),
  get('/work-orders', q.workOrders),
  get('/work-orders/:id', (c, p) => q.workOrder(c, Number(p.id))),
  get('/mrp', q.mrp),
  get('/kitting', q.kitting),
  get('/capacity', c => q.capacity(c)),

  patch('/items/:id', (c, b, p) => s.updateItem(c, p.id, b)),
  post('/items/:id/count', (c, b, p) => s.countStock(c, p.id, b.counted)),
  post('/sales-orders', (c, b) => s.createSalesOrder(c, b)),
  post('/sales-orders/:id/ship', (c, b, p) => s.shipSalesOrder(c, p.id, b.qty)),
  post('/sales-orders/:id/cancel', (c, _b, p) => s.cancelSalesOrder(c, p.id)),
  post('/mrp/run', c => ({ id: s.executeMrp(c) })),
  post('/mrp/firm', (c, b) => ({ created: s.firmPlannedOrders(c, b.ids) })),
  post('/po-lines/:id/receive', (c, b, p) => s.receivePoLine(c, p.id, b.good, b.rejected, String(b.reason ?? ''))),
  patch('/po-lines/:id', (c, b, p) => s.reschedulePoLine(c, p.id, b.due_date)),
  patch('/work-orders/:id', (c, b, p) => s.rescheduleWorkOrder(c, p.id, b)),
  post('/work-orders/:id/release', (c, _b, p) => s.releaseWorkOrder(c, p.id)),
  post('/work-orders/:id/issue', (c, _b, p) => s.issueMaterials(c, p.id)),
  post('/operations/:id/report', (c, b, p) => s.reportOperation(c, p.id, b)),
  post('/demo/reset', c => resetDemo(c.db, c.today)),
];

/** Find the route for a request without a web server. */
export function dispatch(c: s.Ctx, method: string, path: string, body: Record<string, any> = {}): unknown {
  const parts = path.split('/');
  for (const r of routes) {
    const want = r.path.split('/');
    if (r.method !== method || want.length !== parts.length) continue;
    const params: Params = {};
    if (want.every((w, i) => (w.startsWith(':') ? ((params[w.slice(1)] = decodeURIComponent(parts[i])), true) : w === parts[i]))) {
      return r.run(c, body, params) ?? { ok: true };
    }
  }
  throw new s.BizError('找不到這個 API', 'No such endpoint', 404);
}
