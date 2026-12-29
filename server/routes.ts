/** Every endpoint, independent of how it is served: Express on a computer, or directly inside the browser. */
import * as q from './queries.ts';
import { resetDemo } from './seed.ts';
import * as s from './services.ts';
import { exportTable, importTable } from './tables.ts';

type Params = Record<string, string>;
export interface Route {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  run: (c: s.Ctx, body: Record<string, any>, p: Params) => unknown;
}
const get = (path: string, fn: (c: s.Ctx, p: Params) => unknown): Route => ({ method: 'GET', path, run: (c, _b, p) => fn(c, p) });
const post = (path: string, run: Route['run']): Route => ({ method: 'POST', path, run });
const patch = (path: string, run: Route['run']): Route => ({ method: 'PATCH', path, run });
const del = (path: string, run: Route['run']): Route => ({ method: 'DELETE', path, run });

export const routes: Route[] = [
  get('/dashboard', q.dashboard),
  get('/items', q.items),
  get('/items/:id', (c, p) => q.item(c, Number(p.id))),
  get('/partners', q.partners),
  get('/work-centers', q.workCenters),
  get('/settings', q.settings),
  get('/reasons', q.reasons),
  get('/holidays', q.calendar),
  get('/reports/:month', (c, p) => q.report(c, p.month)),
  get('/postings', q.postings),
  get('/export/:table', (c, p) => exportTable(c, p.table)),
  get('/sales-orders', q.salesOrders),
  get('/sales-orders/:id/deliveries', (c, p) => q.deliveries(c, Number(p.id))), // :id is the whole order
  get('/purchase-orders', q.purchaseOrders),
  get('/work-orders', q.workOrders),
  get('/work-orders/:id', (c, p) => q.workOrder(c, Number(p.id))),
  get('/mrp', q.mrp),
  get('/kitting', q.kitting),
  get('/capacity', c => q.capacity(c)),

  post('/items', (c, b) => s.createItem(c, b)),
  patch('/items/:id', (c, b, p) => s.updateItem(c, p.id, b)),
  del('/items/:id', (c, _b, p) => s.deleteItem(c, p.id)),
  post('/items/:id/bom', (c, b, p) => s.saveBom(c, p.id, b.lines)),
  post('/items/:id/routing', (c, b, p) => s.saveRouting(c, p.id, b.lines)),
  post('/partners', (c, b) => s.savePartner(c, null, b)),
  patch('/partners/:id', (c, b, p) => s.savePartner(c, p.id, b)),
  del('/partners/:id', (c, _b, p) => s.deletePartner(c, p.id)),
  post('/work-centers', (c, b) => s.saveWorkCenter(c, null, b)),
  patch('/work-centers/:id', (c, b, p) => s.saveWorkCenter(c, p.id, b)),
  del('/work-centers/:id', (c, _b, p) => s.deleteWorkCenter(c, p.id)),
  post('/settings', (c, b) => s.saveSettings(c, b)),
  post('/reasons', (c, b) => s.addReason(c, b.name)),
  del('/reasons/:id', (c, _b, p) => s.deleteReason(c, p.id)),
  post('/holidays', (c, b) => s.addHolidays(c, b)),
  del('/holidays/:date', (c, _b, p) => s.deleteHoliday(c, p.date)),
  post('/import/:table', (c, b, p) => importTable(c, p.table, b.csv)),
  post('/postings/:id/reverse', (c, _b, p) => s.reversePosting(c, p.id)),
  post('/items/:id/count', (c, b, p) => s.countStock(c, p.id, b.counted, b.reason)),
  post('/sales-orders', (c, b) => s.createSalesOrder(c, b)),
  post('/sales-orders/:id/ship', (c, b, p) => s.shipSalesOrder(c, p.id, b.qty, b.date)), // :id is the order line
  patch('/sales-orders/:id', (c, b, p) => s.updateSalesLine(c, p.id, b)),
  post('/sales-orders/:id/return', (c, b, p) => s.returnSalesOrder(c, p.id, b)),
  post('/sales-orders/:id/cancel', (c, _b, p) => s.cancelSalesOrder(c, p.id)),
  post('/mrp/run', c => ({ id: s.executeMrp(c) })),
  post('/mrp/firm', (c, b) => ({ created: s.firmPlannedOrders(c, b.ids, b.changed) })),
  post('/purchase-orders', (c, b) => s.createPurchaseOrder(c, b)),
  post('/po-lines/:id/close', (c, _b, p) => s.closePoLine(c, p.id)),
  post('/work-orders', (c, b) => s.openWorkOrder(c, b)),
  post('/work-orders/:id/close', (c, _b, p) => s.closeWorkOrder(c, p.id)),
  post('/po-lines/:id/receive', (c, b, p) => s.receivePoLine(c, p.id, b.good, b.rejected, String(b.reason ?? ''), b)),
  patch('/po-lines/:id', (c, b, p) => s.updatePoLine(c, p.id, b)),
  patch('/work-orders/:id', (c, b, p) => s.rescheduleWorkOrder(c, p.id, b)),
  post('/work-orders/:id/release', (c, _b, p) => s.releaseWorkOrder(c, p.id)),
  post('/work-orders/:id/issue', (c, b, p) => s.issueMaterials(c, p.id, b)),
  post('/operations/:id/report', (c, b, p) => s.reportOperation(c, p.id, b)),
  post('/demo/reset', c => resetDemo(c.db, c.today)),
];

/** Find the route for a request without a web server. */
export function dispatch(c: s.Ctx, method: string, path: string, body: Record<string, any> = {}): unknown {
  if (method === 'GET' && path === '/meta') return { live: false, today: c.today };
  const parts = path.split('/');
  for (const r of routes) {
    const want = r.path.split('/');
    if (r.method !== method || want.length !== parts.length) continue;
    const params: Params = {};
    if (want.every((w, i) => (w.startsWith(':') ? ((params[w.slice(1)] = decodeURIComponent(parts[i])), true) : w === parts[i]))) {
      const result = r.run(c, body, params);
      return result === undefined ? { ok: true } : result;
    }
  }
  throw new s.BizError('找不到這個 API', 'No such endpoint', 404);
}
