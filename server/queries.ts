/** Read-only views for the UI. */
import { all, get, type Row } from './db.ts';
import { addDays, addWorkdays, daysBetween, isWorkday, maxDate, weekStart } from './dates.ts';
import { allocateKits, kitDate } from './kitting.ts';
import { BizError, holidays, possibleKits, shortages, type Ctx } from './services.ts';

const notFound = () => new BizError('找不到資料', 'Not found', 404);
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** What one unit in stock is worth. Same rule as unitValue() in services. */
const UNIT_VALUE = "CASE i.type WHEN 'RM' THEN i.avg_cost ELSE i.std_cost END";

export const items = (c: Ctx) => all(c.db, `
  SELECT i.*, h.qty AS on_hand, ROUND(h.qty * ${UNIT_VALUE}, 2) AS value, p.name AS supplier, p.name_en AS supplier_en,
    ROUND((SELECT COALESCE(SUM(open_qty), 0) FROM open_po_lines WHERE item_id = i.id) +
    (SELECT COALESCE(SUM(qty - good - scrap), 0) FROM open_work_orders WHERE item_id = i.id), 3) AS on_order,
    ROUND((SELECT COALESCE(SUM(qty - shipped), 0) FROM so_lines WHERE item_id = i.id AND status = 'OPEN') +
    (SELECT COALESCE(SUM(required - issued), 0) FROM wo_materials m JOIN open_work_orders w ON w.id = m.wo_id WHERE m.item_id = i.id), 3) AS reserved
  FROM items i JOIN on_hand h ON h.item_id = i.id LEFT JOIN partners p ON p.id = i.supplier_id
  ORDER BY CASE i.type WHEN 'FG' THEN 0 WHEN 'SA' THEN 1 ELSE 2 END, i.sku`);

export function item(c: Ctx, id: number) {
  const row = items(c).find(i => i.id === id);
  if (!row) throw notFound();
  const tree = (parent: number, qty: number, level: number): Row[] => all(c.db, `
    SELECT b.component_id AS id, b.qty, b.scrap_pct, i.sku, i.name, i.name_en, i.type, i.uom, i.std_cost
    FROM bom_lines b JOIN items i ON i.id = b.component_id WHERE b.parent_id = ? ORDER BY i.type DESC, i.sku`, parent)
    .flatMap(l => {
      const total = qty * l.qty * (1 + l.scrap_pct / 100);
      return [{ ...l, level, total: round(total, 4), cost: round(total * l.std_cost) }, ...tree(l.id, total, level + 1)];
    });
  return {
    ...row,
    bom: tree(id, 1, 1),
    routing: all(c.db, `SELECT r.*, w.code, w.rate, w.name AS wc, w.name_en AS wc_en FROM routings r
      JOIN work_centers w ON w.id = r.work_center_id WHERE item_id = ? ORDER BY seq`, id),
    where_used: all(c.db, 'SELECT i.id, i.sku, i.name, i.name_en, b.qty FROM bom_lines b JOIN items i ON i.id = b.parent_id WHERE b.component_id = ?', id),
    moves: all(c.db, `SELECT * FROM (SELECT *, ROUND(SUM(qty) OVER (ORDER BY id), 3) AS balance
      FROM stock_moves WHERE item_id = ?) ORDER BY id DESC LIMIT 60`, id),
  };
}

export const workCenters = (c: Ctx) => all(c.db, 'SELECT * FROM work_centers ORDER BY code');
export const settings = (c: Ctx): Row => ({ factory_name: null, phone: '', address: '', tax_id: '', ...Object.fromEntries(all(c.db, 'SELECT * FROM settings').map(r => [r.key, r.value])) });
export const reasons = (c: Ctx) => all(c.db, 'SELECT * FROM reasons ORDER BY id');
export const calendar = (c: Ctx) => all(c.db, 'SELECT * FROM holidays ORDER BY date');
export const postings = (c: Ctx) => all(c.db, `SELECT p.*, i.sku, i.name, i.name_en, i.uom, o.name AS op, o.name_en AS op_en, o.seq
  FROM postings p JOIN items i ON i.id = p.item_id LEFT JOIN wo_operations o ON p.kind = 'REPORT' AND o.id = p.source_id ORDER BY p.id DESC LIMIT 200`);

export const partners = (c: Ctx) => all(c.db, 'SELECT * FROM partners ORDER BY code');

export const salesOrders = (c: Ctx): Row[] => {
  const cover = coverage(c);
  return all(c.db, `SELECT s.*, s.ref AS no, o.no AS so_no, o.order_date, o.customer_ref, o.customer_id, i.sku, i.name, i.name_en, i.uom, i.whole, p.name AS customer, p.name_en AS customer_en,
      p.phone, p.address, p.tax_id, h.qty AS on_hand
    FROM so_lines s JOIN sales_orders o ON o.id = s.so_id JOIN items i ON i.id = s.item_id JOIN partners p ON p.id = o.customer_id JOIN on_hand h ON h.item_id = s.item_id
    ORDER BY s.status = 'OPEN' DESC, CASE WHEN s.status = 'OPEN' THEN s.due_date END, s.id DESC`)
    .map(s => ({ ...s, overdue: s.status === 'OPEN' && s.due_date < c.today, ready: false, expected: null, unplanned: false, at_risk: false, ...cover.get(s.id) }));
};

/**
 * When can each open order line really ship? Stock goes to the earliest due date first, then whatever arrives next,
 * so two orders never count on the same goods. Suggestions of the last MRP run count as supply too.
 */
function coverage(c: Ctx): Map<number, Row> {
  const off = holidays(c);
  const open = all(c.db, "SELECT id, item_id, qty - shipped AS qty, due_date FROM so_lines WHERE status = 'OPEN'");
  if (!open.length) return new Map();
  const lead = new Map(all(c.db, 'SELECT id, lead_time FROM items').map(i => [i.id, i.lead_time]));
  const parts = all(c.db, 'SELECT parent_id, component_id FROM bom_lines');
  const run = get(c.db, 'SELECT * FROM mrp_runs ORDER BY id DESC LIMIT 1');
  const planned = run ? all(c.db, 'SELECT * FROM planned_orders WHERE run_id = ? AND firmed_as IS NULL', run.id) : [];
  const slow: Row[] = run ? JSON.parse(run.messages).filter((m: Row) => m.type === 'RESCHEDULE_IN') : [];

  // A suggestion that should already have started finishes a full lead time from now, and later if its material is late.
  const known = new Map<number, string>();
  const finish = (p: Row): string => {
    const cached = known.get(p.id);
    if (cached) return cached;
    const start = maxDate(p.release_date, c.today);
    let done = p.late ? maxDate(p.due_date, addWorkdays(c.today, lead.get(p.item_id)!, off)) : p.due_date;
    const material = parts.filter(b => b.parent_id === p.item_id).map(b => arrival(b.component_id, start)).reduce(maxDate, start);
    if (material > start) done = maxDate(done, addWorkdays(material, lead.get(p.item_id)!, off));
    known.set(p.id, done);
    return done;
  };
  /** Latest arrival of what MRP wants to have in for `itemId` by `start`. */
  const arrival = (itemId: number, start: string): string => [
    ...planned.filter(p => p.item_id === itemId && p.due_date <= start).map(finish),
    ...slow.filter(m => m.itemId === itemId && m.to <= start).map(m => m.from as string),
  ].reduce(maxDate, start);

  const kits = kitting(c);
  const works = kits.work_orders.map(w => {
    const start = maxDate(w.start_date, c.today);
    const missing = kits.uncovered.filter(u => u.wo === w.no).map(u => arrival(u.item_id, start)).reduce(maxDate, start);
    const ready = maxDate(w.ready ?? start, missing);
    // Material comes after the planned start: the whole job slides by the same number of days.
    const due = w.waiting && ready > start ? addDays(ready, Math.max(0, daysBetween(w.start_date, w.due_date))) : w.due_date;
    return { key: w.no, itemId: w.item_id, qty: w.qty - w.good - w.scrap, date: maxDate(due, c.today) };
  });
  const lines = allocateKits(
    open.map(o => ({ woId: o.id, itemId: o.item_id, qty: o.qty, start: o.due_date })),
    new Map(all(c.db, 'SELECT * FROM on_hand').map(r => [r.item_id, r.qty])),
    [...works,
      ...all(c.db, 'SELECT id, item_id, open_qty, due_date FROM open_po_lines').map(l => ({ key: `P${l.id}`, itemId: l.item_id, qty: l.open_qty, date: maxDate(l.due_date, c.today) })),
      ...planned.map(p => ({ key: `S${p.id}`, itemId: p.item_id, qty: p.qty, date: finish(p) }))],
  );
  const due = new Map(open.map(o => [o.id, o.due_date]));
  return new Map(lines.map(l => {
    const expected = kitDate([l], c.today);
    return [l.woId, { ready: l.fromStock >= l.need, expected, unplanned: l.missing > 0, at_risk: !!expected && expected > due.get(l.woId)! }];
  }));
}

/** What was delivered on one sales order, grouped by day: one delivery note each. */
export function deliveries(c: Ctx, id: number) {
  const order = get(c.db, `SELECT o.*, p.name AS customer, p.name_en AS customer_en, p.phone, p.address, p.tax_id
    FROM sales_orders o JOIN partners p ON p.id = o.customer_id WHERE o.id = ?`, id);
  if (!order) throw notFound();
  return {
    ...order,
    lines: all(c.db, `SELECT p.date, l.ref, i.sku, i.name, i.name_en, i.uom, p.price, SUM(p.good) AS qty FROM postings p JOIN so_lines l ON l.id = p.source_id JOIN items i ON i.id = p.item_id
      WHERE p.kind = 'SHIPMENT' AND p.reversed_on IS NULL AND l.so_id = ? GROUP BY p.date, l.id, p.price ORDER BY p.date DESC, l.id`, id),
  };
}

export const purchaseOrders = (c: Ctx): Row[] => {
  const lines = all(c.db, 'SELECT l.*, i.sku, i.name, i.name_en, i.uom, i.whole FROM po_lines l JOIN items i ON i.id = l.item_id ORDER BY l.id');
  return all(c.db, `SELECT o.*, p.name AS supplier, p.name_en AS supplier_en, p.phone, p.address, p.tax_id FROM purchase_orders o JOIN partners p ON p.id = o.supplier_id
    ORDER BY o.status = 'OPEN' DESC, o.id DESC`)
    .map(o => ({ ...o, lines: lines.filter(l => l.po_id === o.id).map(l => ({ ...l, open: l.received < l.qty && !l.closed, overdue: l.received < l.qty && !l.closed && l.due_date < c.today })) }));
};

/** Some or all of its material has not been issued yet. */
const needsMaterial = (w: Row) => ['PLANNED', 'RELEASED'].includes(w.status) || (w.status === 'IN_PROGRESS' && w.issued_for < w.qty);
const isOpen = (w: Row) => w.status !== 'CLOSED' && w.status !== 'CANCELLED';

export const workOrders = (c: Ctx): Row[] => all(c.db, `
  SELECT w.*, i.sku, i.name, i.name_en, i.uom,
    (SELECT COUNT(*) FROM wo_operations WHERE wo_id = w.id) AS ops,
    (SELECT COUNT(*) FROM wo_operations WHERE wo_id = w.id AND good + scrap > 0) AS ops_started
  FROM work_orders w JOIN items i ON i.id = w.item_id
  ORDER BY w.status IN ('CLOSED','CANCELLED'), CASE WHEN w.status NOT IN ('CLOSED','CANCELLED') THEN w.start_date END, w.id DESC`)
  .map(w => ({
    ...w, overdue: isOpen(w) && w.due_date < c.today,
    short: needsMaterial(w) ? shortages(c, w.id).length : 0,
  }));

export function workOrder(c: Ctx, id: number): Row {
  const wo = workOrders(c).find(w => w.id === id);
  if (!wo) throw notFound();
  const materials = all(c.db, `SELECT m.*, i.sku, i.name, i.name_en, i.uom, h.qty AS on_hand FROM wo_materials m
    JOIN items i ON i.id = m.item_id JOIN on_hand h ON h.item_id = m.item_id WHERE m.wo_id = ? ORDER BY i.sku`, id);
  const ops = all(c.db, `SELECT o.*, w.code, w.name AS wc, w.name_en AS wc_en FROM wo_operations o
    JOIN work_centers w ON w.id = o.work_center_id WHERE o.wo_id = ? ORDER BY seq`, id);
  let arrived = wo.issued_for;
  const operations = ops.map(o => {
    const waiting = wo.status === 'IN_PROGRESS' ? round(arrived - o.good - o.scrap, 3) : 0;
    arrived = o.good;
    return { ...o, waiting, planned_min: round(o.setup_min + o.run_min * wo.qty) };
  });
  return { ...wo, possible: needsMaterial(wo) ? possibleKits(c, wo) : 0, materials, operations, cost: cost(c, wo, ops) };
}

/** Actual cost against what the good output should have cost. Only meaningful once the order is closed. */
function cost(c: Ctx, wo: Row, ops: Row[]) {
  const std = get(c.db, 'SELECT std_material FROM items WHERE id = ?', wo.item_id)!;
  // One setup per operation however many are made, so it must not be scaled with the quantity.
  const planned = ops.reduce((n, o) => n + ((o.good + o.scrap > 0 ? o.setup_min : 0) + o.run_min * wo.good) / 60 * o.rate, 0);
  const material = get(c.db, "SELECT COALESCE(-SUM(qty * unit_cost), 0) AS v FROM stock_moves WHERE ref = ? AND type = 'WO_ISSUE'", wo.no)!.v;
  const labor = ops.reduce((n, o) => n + o.actual_min / 60 * o.rate, 0);
  return {
    std_material: round(std.std_material * wo.good), std_labor: round(planned),
    act_material: round(material), act_labor: round(labor),
  };
}

/** Work orders with their real material-ready date, and the supplier or shop orders to chase, worst first. */
export function kitting(c: Ctx) {
  const wos = workOrders(c).filter(isOpen).map((w): Row => ({ ...w }));
  const byId = new Map(wos.map(w => [w.id, w]));
  const itemById = new Map(all(c.db, 'SELECT id, sku, name, name_en, uom FROM items').map(i => [i.id, i]));
  const supplies = [
    ...all(c.db, `SELECT 'PO' AS kind, l.id, l.no, l.item_id, l.open_qty AS qty, l.due_date, s.name AS source, s.name_en AS source_en
      FROM open_po_lines l JOIN partners s ON s.id = l.supplier_id`),
    ...all(c.db, "SELECT 'WO' AS kind, id, no, item_id, qty - good - scrap AS qty, due_date, '廠內' AS source, 'In-house' AS source_en, start_date, status FROM open_work_orders"),
  ];
  const byKey = new Map(supplies.map(s => [`${s.kind}${s.id}`, s]));
  const lines = allocateKits(
    all(c.db, `SELECT m.wo_id, m.item_id, m.required - m.issued AS qty, w.start_date FROM wo_materials m
      JOIN work_orders w ON w.id = m.wo_id WHERE w.status IN ('PLANNED','RELEASED','IN_PROGRESS')`)
      .map(r => ({ woId: r.wo_id, itemId: r.item_id, qty: r.qty, start: r.start_date })),
    new Map(all(c.db, 'SELECT * FROM on_hand').map(r => [r.item_id, r.qty])),
    // An overdue order can arrive today at the earliest.
    supplies.map(s => ({ key: `${s.kind}${s.id}`, itemId: s.item_id, qty: s.qty, date: maxDate(s.due_date, c.today) })),
  );

  const chase = new Map<string, Row>();
  const uncovered: Row[] = [];
  for (const l of lines) {
    const wo = byId.get(l.woId)!;
    const needed = maxDate(wo.start_date, c.today);
    if (l.missing) uncovered.push({ ...itemById.get(l.itemId), item_id: l.itemId, qty: l.missing, wo: wo.no, needed });
    for (const cover of l.covers) {
      const s = byKey.get(cover.key)!;
      const overdue = s.due_date < c.today;
      if (cover.date <= needed && !overdue) continue; // arrives in time, nothing to chase
      const row = chase.get(cover.key) ?? { ...s, ...itemById.get(l.itemId), id: s.id, key: cover.key, overdue, needed, wos: [], orders: [] };
      row.needed = row.needed < needed ? row.needed : needed;
      row.wos = [...new Set([...row.wos, wo.no])];
      row.orders = [...new Set([...row.orders, ...wo.pegs.split(',').filter(Boolean)])];
      chase.set(cover.key, row);
    }
  }
  return {
    today: c.today,
    holidays: [...holidays(c)],
    uncovered,
    chase: [...chase.values()].map((r): Row => ({ ...r, days_late: daysBetween(r.needed, maxDate(r.due_date, c.today)) }))
      .sort((a, b) => a.needed.localeCompare(b.needed) || b.days_late - a.days_late),
    work_orders: wos.map((w): Row => {
      const own = lines.filter(l => l.woId === w.id);
      const waiting = needsMaterial(w);
      return {
        ...w, waiting, ready: waiting ? kitDate(own, c.today) : null, in_stock: waiting && own.every(l => l.fromStock >= l.need),
        // The date rests on an order that is already late, so nobody can really promise it.
        unsure: own.some(l => l.covers.some(x => byKey.get(x.key)!.due_date < c.today)),
        waiting_for: own.filter(l => l.fromStock < l.need).map(l => itemById.get(l.itemId)!.sku),
      };
    }),
  };
}

export function mrp(c: Ctx) {
  const last = get(c.db, 'SELECT * FROM mrp_runs ORDER BY id DESC LIMIT 1');
  if (!last) return null;
  const changed = get(c.db, "SELECT COUNT(*) AS n FROM audit_log WHERE id > ? AND action NOT IN ('WO_CREATE','PO_CREATE','WO_RELEASE')", last.audit_id)!.n;
  return {
    id: last.id, date: last.date, stale: changed > 0 || last.date !== c.today,
    messages: JSON.parse(last.messages), records: JSON.parse(last.records),
    planned: all(c.db, `SELECT p.*, i.sku, i.name, i.name_en, i.uom, i.type FROM planned_orders p JOIN items i ON i.id = p.item_id
      WHERE run_id = ? ORDER BY p.release_date, p.id`, last.id),
  };
}

/** Rough-cut capacity: hours needed against hours available. It shows overload; it does not reschedule. */
export function capacity(c: Ctx, weeks = 6) {
  const off = holidays(c);
  const first = weekStart(c.today);
  const load = [
    ...all(c.db, `SELECT o.work_center_id AS wc, w.start_date AS date, 'firm' AS kind,
        CASE WHEN o.good + o.scrap = 0 THEN o.setup_min ELSE 0 END + o.run_min * MAX(0, w.qty - w.scrap - o.good) AS min
      FROM wo_operations o JOIN open_work_orders w ON w.id = o.wo_id`),
    ...all(c.db, `SELECT r.work_center_id AS wc, p.release_date AS date, 'planned' AS kind, r.setup_min + r.run_min * p.qty AS min
      FROM planned_orders p JOIN routings r ON r.item_id = p.item_id
      WHERE p.firmed_as IS NULL AND p.kind = 'MAKE' AND p.run_id = (SELECT MAX(id) FROM mrp_runs)`),
  ];
  const starts = Array.from({ length: weeks }, (_, i) => addDays(first, i * 7));
  const workdays = starts.map(s => Array.from({ length: 7 }, (_, i) => addDays(s, i)).filter(d => isWorkday(d, off)).length);
  return {
    weeks: starts,
    centers: all(c.db, 'SELECT * FROM work_centers ORDER BY id').map(w => ({
      ...w, available: w.hours_per_day * 5,
      load: starts.map((s, i) => {
        const hours = (kind: string) => round(load.filter(l => l.wc === w.id && l.kind === kind
          && weekStart(maxDate(l.date, c.today)) === s).reduce((n, l) => n + l.min, 0) / 60, 1);
        return { firm: hours('firm'), planned: hours('planned'), available: w.hours_per_day * workdays[i] };
      }),
    })),
  };
}

export function dashboard(c: Ctx) {
  const since = addDays(c.today, -30);
  const otd = get(c.db, `SELECT COUNT(*) AS n, COALESCE(SUM(closed_date IS NOT NULL AND closed_date <= due_date), 0) AS ok FROM so_lines
    WHERE (status = 'CLOSED' AND closed_date >= ?) OR (status = 'OPEN' AND due_date < ?)`, since, c.today)!;
  const q = get(c.db, "SELECT COALESCE(SUM(good),0) AS good, COALESCE(SUM(rejected),0) AS bad FROM postings WHERE kind = 'REPORT' AND reversed_on IS NULL AND date >= ?", since)!;
  const orders = salesOrders(c).filter(s => s.status === 'OPEN');
  const wos = workOrders(c).filter(isOpen);
  const pos = purchaseOrders(c).filter(p => p.status === 'OPEN');
  const first = addDays(weekStart(c.today), -49);
  const output = all(c.db, "SELECT m.date, m.qty FROM stock_moves m JOIN items i ON i.id = m.item_id WHERE m.type = 'WO_RECEIPT' AND i.type = 'FG' AND m.date >= ?", first);
  return {
    today: c.today,
    otd: otd.n ? otd.ok / otd.n : null, otd_n: otd.n,
    yield: q.good + q.bad ? q.good / (q.good + q.bad) : null,
    inventory: all(c.db, `SELECT i.type, ROUND(SUM(h.qty * ${UNIT_VALUE}), 0) AS value FROM items i JOIN on_hand h ON h.item_id = i.id GROUP BY i.type`),
    backlog: orders.reduce((n, s) => n + (s.qty - s.shipped) * s.price, 0), backlog_n: new Set(orders.map(o => o.so_id)).size,
    output: Array.from({ length: 8 }, (_, i) => {
      const week = addDays(first, i * 7);
      return { label: week.slice(5), value: output.filter(o => weekStart(o.date) === week).reduce((n, o) => n + o.qty, 0) };
    }),
    defects: all(c.db, "SELECT reason AS label, SUM(rejected) AS value FROM postings WHERE rejected > 0 AND kind = 'REPORT' AND reversed_on IS NULL AND date >= ? GROUP BY reason ORDER BY value DESC", since),
    today_work: {
      ship: orders.filter(s => s.due_date === c.today).map(s => ({ id: s.id, ref: s.no, sku: s.sku, name: s.name, name_en: s.name_en, qty: round(s.qty - s.shipped, 3), uom: s.uom, who: s.customer, who_en: s.customer_en, ok: s.ready })),
      receive: pos.flatMap(p => p.lines.filter((l: Row) => l.open && l.due_date === c.today).map((l: Row) => ({ id: l.id, ref: p.no, sku: l.sku, name: l.name, name_en: l.name_en, qty: round(l.qty - l.received, 3), uom: l.uom, who: p.supplier, who_en: p.supplier_en, ok: true }))),
      start: wos.filter(w => ['PLANNED', 'RELEASED'].includes(w.status) && w.start_date <= c.today).map(w => ({ id: w.id, ref: w.no, sku: w.sku, name: w.name, name_en: w.name_en, qty: w.qty, uom: w.uom, who: '', who_en: '', ok: !w.short })),
    },
    attention: {
      overdue_so: orders.filter(s => s.overdue).map(s => s.no),
      risk_so: orders.filter(s => s.at_risk && !s.overdue).map(s => s.no),
      unplanned_so: orders.filter(s => s.unplanned).map(s => s.no),
      ready_so: orders.filter(s => s.due_date <= addDays(c.today, 7) && s.ready).map(s => s.no),
      short_wo: wos.filter(w => w.short && w.start_date <= c.today).map(w => w.no),
      overdue_wo: wos.filter(w => w.overdue).map(w => w.no),
      overdue_po: pos.filter(p => p.lines.some((l: Row) => l.overdue)).map(p => p.no),
    },
    audit: all(c.db, 'SELECT * FROM audit_log ORDER BY id DESC LIMIT 12'),
  };
}

/** Sales, cost and profit of one month, with the twelve months up to it. Reversed postings do not count. */
export function report(c: Ctx, month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new BizError('月份格式不正確', 'Invalid month');
  const back = (n: number) => { const m = Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1 - n; return `${Math.floor(m / 12)}-${String(m % 12 + 1).padStart(2, '0')}`; };
  const months = Array.from({ length: 12 }, (_, i) => back(11 - i));
  // Goods that came back and can be sold again give their cost back; damaged ones do not.
  const sales = all(c.db, `SELECT substr(p.date, 1, 7) AS month, p.kind, p.good, p.rejected, p.price, i.sku, i.name, i.name_en, u.code, u.name AS customer, u.name_en AS customer_en,
      (SELECT COALESCE(-SUM(qty * unit_cost), 0) FROM stock_moves WHERE posting_id = p.id) AS cost
    FROM postings p JOIN so_lines l ON l.id = p.source_id JOIN sales_orders o ON o.id = l.so_id JOIN partners u ON u.id = o.customer_id JOIN items i ON i.id = p.item_id
    WHERE p.kind IN ('SHIPMENT','RETURN') AND p.reversed_on IS NULL AND substr(p.date, 1, 7) BETWEEN ? AND ?`, months[0], month)
    .map(p => { const qty = p.kind === 'RETURN' ? -(p.good + p.rejected) : p.good; return { ...p, qty, revenue: qty * p.price }; }) as Row[];
  const total = (rows: Row[]) => {
    const revenue = round(rows.reduce((n, r) => n + r.revenue, 0)), cost = round(rows.reduce((n, r) => n + r.cost, 0));
    return { qty: round(rows.reduce((n, r) => n + r.qty, 0), 3), revenue, cost, profit: round(revenue - cost) };
  };
  const now = sales.filter(s => s.month === month);
  const by = (key: string, label: (r: Row) => Row) => [...new Set(now.map(r => r[key]))].map(k => {
    const rows = now.filter(r => r[key] === k);
    return { key: k, ...label(rows[0]), ...total(rows) };
  }).sort((a, b) => b.revenue - a.revenue);
  const inMonth = (sql: string) => get(c.db, sql, month)!;
  return {
    month, ...total(now),
    returns: round(-now.filter(r => r.kind === 'RETURN').reduce((n, r) => n + r.revenue, 0)),
    purchases: round(inMonth("SELECT COALESCE(SUM(good * price), 0) AS v FROM postings WHERE kind = 'RECEIPT' AND reversed_on IS NULL AND substr(date, 1, 7) = ?").v),
    made: inMonth("SELECT COALESCE(SUM(m.qty), 0) AS v FROM stock_moves m JOIN items i ON i.id = m.item_id WHERE m.type = 'WO_RECEIPT' AND i.type = 'FG' AND substr(m.date, 1, 7) = ?").v,
    ...inMonth("SELECT COALESCE(SUM(rejected), 0) AS scrap, COALESCE(SUM(minutes), 0) AS minutes FROM postings WHERE kind = 'REPORT' AND reversed_on IS NULL AND substr(date, 1, 7) = ?"),
    months: months.map(m => ({ month: m, ...total(sales.filter(s => s.month === m)) })),
    customers: by('code', r => ({ name: r.customer, name_en: r.customer_en })),
    products: by('sku', r => ({ name: r.name, name_en: r.name_en })),
  };
}
