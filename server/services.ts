/** Business transactions. Each one validates, writes, and leaves an audit entry, or changes nothing. */
import { all, get, run, tx, type DB, type Row } from './db.ts';
import { addDays, addWorkdays, isDate, maxDate, type Holidays } from './dates.ts';
import { componentQty, lowLevelCodes, round3, runMrp, type Demand, type Supply } from './mrp.ts';

export interface Ctx { db: DB; today: string }

export class BizError extends Error {
  zh: string;
  status: number;
  constructor(zh: string, en: string, status = 422) {
    super(en);
    this.zh = zh;
    this.status = status;
  }
}

const EPS = 1e-6;
const money = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const audit = (c: Ctx, action: string, ref: string, detail = '') =>
  run(c.db, 'INSERT INTO audit_log (date, action, ref, detail) VALUES (?,?,?,?)', c.today, action, ref, detail);
const must = (row: Row | undefined, zh: string, en: string) => {
  if (!row) throw new BizError(`找不到${zh}`, `${en} not found`, 404);
  return row;
};
const nextNo = (c: Ctx, prefix: string, table: string) =>
  `${prefix}-${String(get(c.db, `SELECT COALESCE(MAX(id),0)+1 AS n FROM ${table}`)!.n).padStart(4, '0')}`;

function quantity(v: unknown, item: Row, { zero = false } = {}): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (!zero && v === 0)) {
    throw new BizError('數量必須是大於 0 的數字', 'Quantity must be a number greater than 0');
  }
  if (item.whole && !Number.isInteger(v)) throw new BizError(`${item.sku} 只能輸入整數`, `${item.sku} needs whole quantities`);
  return round3(v);
}

const itemById = (c: Ctx, id: unknown) => must(get(c.db, 'SELECT * FROM items WHERE id = ?', Number(id) || 0), '料件', 'Item');
export const onHand = (c: Ctx, itemId: number): number => get(c.db, 'SELECT qty FROM on_hand WHERE item_id = ?', itemId)!.qty;

/** What one unit in stock is worth: the average really paid for purchased items, standard cost for made ones. */
const unitValue = (item: Row): number => (item.type === 'RM' ? item.avg_cost : item.std_cost);

interface MoveMore { postingId?: number; note?: string; /** The real cost, when known. It is blended into the moving average. */ unitCost?: number }

function move(c: Ctx, itemId: number, type: string, qty: number, ref: string, { postingId, note = '', unitCost }: MoveMore = {}) {
  const item = itemById(c, itemId);
  const before = onHand(c, itemId);
  if (qty < 0 && before + qty < -EPS) {
    throw new BizError(`${item.sku} 庫存不足：現有 ${before}，需要 ${-qty}`, `Not enough ${item.sku}: ${before} on hand, ${-qty} needed`);
  }
  run(c.db, 'INSERT INTO stock_moves (date, item_id, type, qty, unit_cost, ref, posting_id, note) VALUES (?,?,?,?,?,?,?,?)',
    c.today, itemId, type, round3(qty), unitCost ?? unitValue(item), ref, postingId ?? null, note);
  const after = before + qty;
  if (item.type === 'RM' && unitCost !== undefined && after > EPS) {
    const average = (before * item.avg_cost + qty * unitCost) / after;
    run(c.db, 'UPDATE items SET avg_cost = ? WHERE id = ?', Math.max(0, Math.round(average * 1e4) / 1e4), itemId);
  }
}

interface PostMore { rejected?: number; minutes?: number; reason?: string; price?: number; reopened?: boolean }
function post(c: Ctx, kind: string, ref: string, sourceId: number, itemId: number, good: number, more: PostMore = {}) {
  return run(c.db, 'INSERT INTO postings (date, kind, ref, source_id, item_id, good, rejected, minutes, price, reopened, reason) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    c.today, kind, ref, sourceId, itemId, good, more.rejected ?? 0, more.minutes ?? 0, more.price ?? 0, more.reopened ? 1 : 0, more.reason || null);
}

const BACKDATE_DAYS = 31;
/** The same context on the day something really happened, for work entered later. */
function on(c: Ctx, date: unknown, notBefore = ''): Ctx {
  if (date === undefined || date === null || date === '' || date === c.today) return c;
  if (!isDate(date) || date > c.today) throw new BizError('發生日期不能晚於今天', 'The date cannot be in the future');
  if (date < addDays(c.today, -BACKDATE_DAYS)) throw new BizError(`只能補錄最近 ${BACKDATE_DAYS} 天`, `Only the last ${BACKDATE_DAYS} days can be entered later`);
  if (date < notBefore) throw new BizError(`發生日期不能早於單據日期 ${notBefore}`, `The date cannot be before the order date ${notBefore}`);
  return { ...c, today: date };
}

export const holidays = (c: Ctx): Holidays => new Set(all(c.db, 'SELECT date FROM holidays').map(r => r.date));

const text = (v: unknown, zh: string, en: string, max = 80) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s || s.length > max) throw new BizError(`請填寫${zh}（最多 ${max} 字）`, `${en} is required (up to ${max} characters)`);
  return s;
};
const optional = (v: unknown, max = 120) => String(v ?? '').trim().slice(0, max);
/** Codes appear in comma-separated lists, so they may not contain a comma. */
const codeText = (v: unknown, zh: string, en: string) => {
  const s = text(v, zh, en, 40);
  if (/[,\s]/.test(s)) throw new BizError(`${zh}不能有逗號或空白`, `${en} cannot contain commas or spaces`);
  return s;
};
const amount = (v: unknown, zh: string, en: string) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new BizError(`${zh}必須是 0 以上的數字`, `${en} must be a number of 0 or more`);
  return v;
};
const lines = (v: unknown): Row[] => {
  if (!Array.isArray(v) || !v.length) throw new BizError('至少要有一個品項', 'At least one line is needed');
  return v;
};
function unique(c: Ctx, table: string, column: string, value: string, id: unknown) {
  if (get(c.db, `SELECT 1 FROM ${table} WHERE ${column} = ? AND id <> ?`, value, Number(id) || 0)) throw new BizError(`「${value}」已經存在`, `"${value}" already exists`);
}
/** Delete a record that nothing refers to. Anything with history stays. */
function removeUnused(c: Ctx, label: string, fn: () => void) {
  try {
    tx(c.db, fn);
  } catch (e) {
    if (/FOREIGN KEY/i.test(String(e))) throw new BizError(`${label} 已經有資料在使用，不能刪除`, `${label} is in use and cannot be deleted`);
    throw e;
  }
}

// ---------- Master data & standard cost ----------

/** Roll standard cost up from purchased parts to finished goods: material + labor/overhead. */
export function rollUpCosts(c: Ctx) {
  tx(c.db, () => {
    const items = all(c.db, 'SELECT * FROM items');
    const bom = all(c.db, 'SELECT * FROM bom_lines');
    const levels = lowLevelCodes(items.map(i => i.id), bom.map(b => ({ parentId: b.parent_id, componentId: b.component_id, qty: b.qty, scrapPct: b.scrap_pct })));
    const cost = new Map<number, number>();
    for (const item of [...items].sort((a, b) => levels.get(b.id)! - levels.get(a.id)!)) {
      if (item.type === 'RM') { cost.set(item.id, item.std_cost); continue; }
      const material = money(bom.filter(b => b.parent_id === item.id)
        .reduce((n, b) => n + b.qty * (1 + b.scrap_pct / 100) * cost.get(b.component_id)!, 0));
      const labor = money(all(c.db, `SELECT r.*, w.rate FROM routings r JOIN work_centers w ON w.id = r.work_center_id WHERE item_id = ?`, item.id)
        .reduce((n, r) => n + (r.setup_min / (item.cost_lot || Math.max(1, item.lot_min)) + r.run_min) / 60 * r.rate, 0));
      cost.set(item.id, money(material + labor));
      run(c.db, 'UPDATE items SET std_material = ?, std_labor = ?, std_cost = ? WHERE id = ?', material, labor, money(material + labor), item.id);
    }
  });
}

const NUMBER_FIELDS: Record<string, [string, string]> = {
  lead_time: ['前置時間', 'Lead time'], safety_stock: ['安全庫存', 'Safety stock'], lot_min: ['最小批量', 'Minimum lot'],
  lot_multiple: ['批量倍數', 'Lot multiple'], cost_lot: ['平常一次做的數量', 'Usual batch'], std_cost: ['標準單價', 'Standard price'], price: ['售價', 'Price'],
};

/** Only the fields present in `patch` are changed. */
export function updateItem(c: Ctx, id: unknown, patch: Row) {
  return tx(c.db, () => {
    const item = itemById(c, id);
    const next: Row = {};
    if (patch.sku !== undefined) { next.sku = codeText(patch.sku, '料號', 'SKU'); unique(c, 'items', 'sku', next.sku, item.id); }
    if (patch.name !== undefined) {
      next.name = text(patch.name, '品名', 'Name');
      if (item.name_en === item.name) next.name_en = next.name;
    }
    if (patch.name_en) next.name_en = text(patch.name_en, '英文品名', 'English name');
    if (patch.uom !== undefined) next.uom = text(patch.uom, '單位', 'Unit', 10);
    if (patch.whole !== undefined) next.whole = Number(patch.whole) ? 1 : 0;
    if (patch.supplier_id !== undefined) {
      next.supplier_id = Number(patch.supplier_id) || null;
      if (next.supplier_id) partnerById(c, next.supplier_id, 'SUPPLIER');
    }
    for (const [f, [zh, en]] of Object.entries(NUMBER_FIELDS)) if (patch[f] !== undefined) next[f] = amount(patch[f], zh, en);
    if (next.lead_time !== undefined && (!Number.isInteger(next.lead_time) || next.lead_time > 250)) throw new BizError('前置時間必須是 0–250 的整數工作天', 'Lead time must be 0-250 whole workdays');
    if (next.std_cost !== undefined && next.std_cost !== item.std_cost && item.type !== 'RM') throw new BizError('自製件的成本由 BOM 計算，不能手動輸入', 'Cost of made items is rolled up from the BOM');
    const changed = Object.keys(next).filter(f => next[f] !== item[f]);
    if (changed.length) {
      run(c.db, `UPDATE items SET ${changed.map(f => `${f} = ?`).join(', ')} WHERE id = ?`, ...changed.map(f => next[f]), item.id);
      // Until something has been bought, the price you typed is the best estimate of what stock is worth.
      if (changed.includes('std_cost') && !get(c.db, "SELECT 1 FROM stock_moves WHERE item_id = ? AND type = 'PO_RECEIPT'", item.id)) run(c.db, 'UPDATE items SET avg_cost = std_cost WHERE id = ?', item.id);
      if (changed.some(f => f === 'std_cost' || f === 'lot_min' || f === 'cost_lot')) rollUpCosts(c);
      audit(c, 'ITEM_UPDATE', next.sku ?? item.sku, changed.map(f => `${f}: ${item[f] ?? ''} → ${next[f] ?? ''}`).join(', '));
    }
    return itemById(c, id);
  });
}

export function createItem(c: Ctx, input: Row) {
  return tx(c.db, () => {
    const { type, ...rest } = input;
    if (!['FG', 'SA', 'RM'].includes(type)) throw new BizError('請選擇料件類型', 'Choose an item type');
    const sku = codeText(rest.sku, '料號', 'SKU');
    unique(c, 'items', 'sku', sku, 0);
    const name = text(rest.name, '品名', 'Name');
    const id = run(c.db, 'INSERT INTO items (sku, name, name_en, type, lead_time) VALUES (?,?,?,?,1)', sku, name, name, type);
    audit(c, 'ITEM_CREATE', sku, name);
    return updateItem(c, id, rest);
  });
}

export function deleteItem(c: Ctx, id: unknown) {
  const item = itemById(c, id);
  removeUnused(c, item.sku, () => {
    for (const sql of ['bom_lines WHERE parent_id', 'routings WHERE item_id', 'planned_orders WHERE firmed_as IS NULL AND item_id', 'items WHERE id']) {
      run(c.db, `DELETE FROM ${sql} = ?`, item.id);
    }
    audit(c, 'ITEM_DELETE', item.sku);
  });
}

const madeItem = (c: Ctx, id: unknown) => {
  const item = itemById(c, id);
  if (item.type === 'RM') throw new BizError(`${item.sku} 是採購件，不能設定 BOM 或途程`, `${item.sku} is purchased, so it has no BOM or routing`);
  return item;
};

/** Replace the whole single-level BOM of an item. Existing work orders keep the BOM they were created with. */
export function saveBom(c: Ctx, id: unknown, input: unknown) {
  tx(c.db, () => {
    const item = madeItem(c, id);
    if (!Array.isArray(input)) throw new BizError('BOM 格式不正確', 'Malformed BOM');
    run(c.db, 'DELETE FROM bom_lines WHERE parent_id = ?', item.id);
    const seen = new Set<number>();
    for (const l of input) {
      const part = itemById(c, l.component_id);
      if (part.id === item.id) throw new BizError('料件不能包含自己', 'An item cannot contain itself');
      if (seen.has(part.id)) throw new BizError(`${part.sku} 重複了，請合併成一行`, `${part.sku} appears twice; combine the lines`);
      seen.add(part.id);
      if (!(amount(l.qty, '用量', 'Quantity') > 0)) throw new BizError(`${part.sku} 的用量必須大於 0`, `Quantity of ${part.sku} must be greater than 0`);
      const scrap = amount(l.scrap_pct ?? 0, '損耗率', 'Scrap');
      if (scrap > 100) throw new BizError('損耗率不能超過 100%', 'Scrap cannot exceed 100%');
      run(c.db, 'INSERT INTO bom_lines VALUES (?,?,?,?)', item.id, part.id, l.qty, scrap);
    }
    try {
      rollUpCosts(c);
    } catch (e) {
      if (/BOM loop/.test(String(e))) throw new BizError('BOM 互相包含，形成循環', 'This BOM would contain itself through another item');
      throw e;
    }
    audit(c, 'BOM_UPDATE', item.sku, `${input.length} lines`);
  });
}

export function saveRouting(c: Ctx, id: unknown, input: unknown) {
  tx(c.db, () => {
    const item = madeItem(c, id);
    if (!Array.isArray(input)) throw new BizError('途程格式不正確', 'Malformed routing');
    run(c.db, 'DELETE FROM routings WHERE item_id = ?', item.id);
    input.forEach((o, i) => {
      const wc = must(get(c.db, 'SELECT * FROM work_centers WHERE id = ?', Number(o.work_center_id) || 0), '工作站', 'Work center');
      const name = text(o.name, '工序名稱', 'Operation name');
      run(c.db, 'INSERT INTO routings VALUES (?,?,?,?,?,?,?)', item.id, (i + 1) * 10, wc.id, name, name, amount(o.setup_min ?? 0, '準備時間', 'Setup'), amount(o.run_min ?? 0, '單件時間', 'Run time'));
    });
    rollUpCosts(c);
    audit(c, 'ROUTING_UPDATE', item.sku, `${input.length} operations`);
  });
}

const partnerById = (c: Ctx, id: unknown, kind: 'CUSTOMER' | 'SUPPLIER') =>
  must(get(c.db, 'SELECT * FROM partners WHERE id = ? AND kind = ?', Number(id) || 0, kind), kind === 'CUSTOMER' ? '客戶' : '供應商', kind === 'CUSTOMER' ? 'Customer' : 'Supplier');

export function savePartner(c: Ctx, id: unknown, input: Row) {
  return tx(c.db, () => {
    const old = id ? must(get(c.db, 'SELECT * FROM partners WHERE id = ?', Number(id) || 0), '往來對象', 'Partner') : null;
    const kind = old?.kind ?? input.kind;
    if (!['CUSTOMER', 'SUPPLIER'].includes(kind)) throw new BizError('請選擇客戶或供應商', 'Choose customer or supplier');
    if (old && input.kind && input.kind !== old.kind) throw new BizError('已存在的對象不能改類別', 'The kind of an existing partner cannot change');
    const code = codeText(input.code, '代碼', 'Code');
    unique(c, 'partners', 'code', code, old?.id);
    const name = text(input.name, '名稱', 'Name');
    const en = !old || old.name_en === old.name ? name : old.name_en;
    const contact = Object.fromEntries(['phone', 'address', 'tax_id'].map(f => [f, input[f] === undefined ? old?.[f] ?? '' : optional(input[f])]));
    const saved = old ? (run(c.db, 'UPDATE partners SET code = ?, name = ?, name_en = ? WHERE id = ?', code, name, en, old.id), old.id)
      : run(c.db, 'INSERT INTO partners (kind, code, name, name_en) VALUES (?,?,?,?)', kind, code, name, en);
    run(c.db, 'UPDATE partners SET phone = ?, address = ?, tax_id = ? WHERE id = ?', contact.phone, contact.address, contact.tax_id, saved);
    audit(c, 'MASTER_UPDATE', code, name);
    return { id: saved };
  });
}
export function deletePartner(c: Ctx, id: unknown) {
  const p = must(get(c.db, 'SELECT * FROM partners WHERE id = ?', Number(id) || 0), '往來對象', 'Partner');
  removeUnused(c, p.name, () => { run(c.db, 'DELETE FROM partners WHERE id = ?', p.id); audit(c, 'MASTER_DELETE', p.code, p.name); });
}

export function saveWorkCenter(c: Ctx, id: unknown, input: Row) {
  return tx(c.db, () => {
    const old = id ? must(get(c.db, 'SELECT * FROM work_centers WHERE id = ?', Number(id) || 0), '工作站', 'Work center') : null;
    const code = codeText(input.code, '代碼', 'Code');
    unique(c, 'work_centers', 'code', code, old?.id);
    const name = text(input.name, '名稱', 'Name');
    const en = !old || old.name_en === old.name ? name : old.name_en;
    const hours = amount(input.hours_per_day, '每日工時', 'Hours per day');
    if (!hours) throw new BizError('每日工時必須大於 0', 'Hours per day must be greater than 0');
    const rate = amount(input.rate, '費率', 'Rate');
    const saved = old ? (run(c.db, 'UPDATE work_centers SET code = ?, name = ?, name_en = ?, hours_per_day = ?, rate = ? WHERE id = ?', code, name, en, hours, rate, old.id), old.id)
      : run(c.db, 'INSERT INTO work_centers (code, name, name_en, hours_per_day, rate) VALUES (?,?,?,?,?)', code, name, en, hours, rate);
    rollUpCosts(c);
    audit(c, 'MASTER_UPDATE', code, name);
    return { id: saved };
  });
}
export function deleteWorkCenter(c: Ctx, id: unknown) {
  const w = must(get(c.db, 'SELECT * FROM work_centers WHERE id = ?', Number(id) || 0), '工作站', 'Work center');
  removeUnused(c, w.name, () => { run(c.db, 'DELETE FROM work_centers WHERE id = ?', w.id); audit(c, 'MASTER_DELETE', w.code, w.name); });
}

export function saveSettings(c: Ctx, input: Row) {
  const values: Row = { factory_name: text(input.factory_name, '工廠名稱', 'Factory name', 30) };
  for (const f of ['phone', 'address', 'tax_id']) if (input[f] !== undefined) values[f] = optional(input[f]);
  tx(c.db, () => {
    for (const [k, v] of Object.entries(values)) run(c.db, 'INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', k, v);
  });
}

export function addReason(c: Ctx, name: unknown) {
  const s = text(name, '原因', 'Reason', 30);
  unique(c, 'reasons', 'name', s, 0);
  run(c.db, 'INSERT INTO reasons (name, name_en) VALUES (?,?)', s, s);
}
/** Past records keep the text, so removing a reason only takes it off the list. */
export function deleteReason(c: Ctx, id: unknown) {
  if (get(c.db, 'SELECT COUNT(*) AS n FROM reasons')!.n < 2) throw new BizError('至少要保留一個原因', 'Keep at least one reason');
  run(c.db, 'DELETE FROM reasons WHERE id = ?', Number(id) || 0);
}

/** Add one day off, or every day from `date` to `until`. */
export function addHolidays(c: Ctx, input: Row) {
  const { date } = input;
  const until = input.until || date;
  if (!isDate(date) || !isDate(until)) throw new BizError('請輸入正確的日期', 'Enter valid dates');
  if (until < date || until > addDays(date, 60)) throw new BizError('結束日要在開始日之後，且不超過 60 天', 'The end must follow the start by at most 60 days');
  const name = text(input.name, '假日名稱', 'Holiday name', 30);
  tx(c.db, () => {
    for (let d = date; d <= until; d = addDays(d, 1)) run(c.db, 'INSERT INTO holidays VALUES (?, ?) ON CONFLICT (date) DO UPDATE SET name = excluded.name', d, name);
    audit(c, 'CALENDAR', name, date === until ? date : `${date}~${until}`);
  });
}
export function deleteHoliday(c: Ctx, date: unknown) {
  tx(c.db, () => { run(c.db, 'DELETE FROM holidays WHERE date = ?', String(date)); audit(c, 'CALENDAR', String(date), '✕'); });
}

// ---------- Sales ----------

export function createSalesOrder(c: Ctx, input: Row) {
  return tx(c.db, () => {
    const customer = partnerById(c, input.customer_id, 'CUSTOMER');
    const rows = lines(input.lines);
    const no = nextNo(c, 'SO', 'sales_orders');
    const id = run(c.db, 'INSERT INTO sales_orders (no, customer_id, order_date, customer_ref) VALUES (?,?,?,?)', no, customer.id, c.today, String(input.customer_ref ?? '').trim().slice(0, 60));
    const ids = rows.map((l, i) => {
      const item = itemById(c, l.item_id);
      const qty = quantity(l.qty, item);
      const price = l.price === undefined || l.price === null ? item.price : amount(l.price, '單價', 'Price');
      if (!isDate(l.due_date) || l.due_date < c.today) throw new BizError('交期不能早於今天', 'Due date cannot be in the past');
      return run(c.db, 'INSERT INTO so_lines (so_id, ref, item_id, qty, price, due_date) VALUES (?,?,?,?,?,?)', id, rows.length > 1 ? `${no}-${i + 1}` : no, item.id, qty, price, l.due_date);
    });
    audit(c, 'SO_CREATE', no, rows.map(l => `${itemById(c, l.item_id).sku} × ${l.qty}`).join(', '));
    return { id, no, line_ids: ids };
  });
}

const soLine = (c: Ctx, id: unknown) => {
  const l = must(get(c.db, 'SELECT * FROM so_lines WHERE id = ?', Number(id) || 0), '訂單', 'Order line');
  if (l.status !== 'OPEN') throw new BizError('這筆訂單已結案', 'This order line is closed');
  return l;
};

const lastShipped = (c: Ctx, lineId: number): string => get(c.db, "SELECT MAX(date) AS d FROM postings WHERE kind = 'SHIPMENT' AND source_id = ? AND reversed_on IS NULL", lineId)?.d ?? c.today;

/** The customer changed the quantity, price or date. Only the fields present are changed. */
export function updateSalesLine(c: Ctx, lineId: unknown, input: Row) {
  tx(c.db, () => {
    const l = soLine(c, lineId);
    const item = itemById(c, l.item_id);
    const qty = input.qty === undefined ? l.qty : quantity(input.qty, item);
    const price = input.price === undefined ? l.price : amount(input.price, '單價', 'Price');
    const due = input.due_date ?? l.due_date;
    if (qty < l.shipped - EPS) throw new BizError(`已經出貨 ${l.shipped}，數量不能更少`, `${l.shipped} already shipped, so the quantity cannot be lower`);
    if (due !== l.due_date && (!isDate(due) || due < c.today)) throw new BizError('交期不能早於今天', 'Due date cannot be in the past');
    const done = l.shipped > 0 && qty <= l.shipped + EPS;
    run(c.db, 'UPDATE so_lines SET qty = ?, price = ?, due_date = ?, status = ?, closed_date = ? WHERE id = ?', qty, price, due, done ? 'CLOSED' : 'OPEN', done ? lastShipped(c, l.id) : null, l.id);
    if (input.customer_ref !== undefined) run(c.db, 'UPDATE sales_orders SET customer_ref = ? WHERE id = ?', optional(input.customer_ref, 60), l.so_id);
    const changes = [[l.qty, qty], [l.price, price], [l.due_date, due]].filter(([a, b]) => a !== b).map(([a, b]) => `${a} → ${b}`);
    if (changes.length) audit(c, 'SO_EDIT', l.ref, changes.join(', '));
  });
}

export function shipSalesOrder(c: Ctx, lineId: unknown, qtyIn: unknown, date?: unknown) {
  tx(c.db, () => {
    const l = soLine(c, lineId);
    const at = on(c, date, get(c.db, 'SELECT order_date AS d FROM sales_orders WHERE id = ?', l.so_id)!.d);
    const qty = quantity(qtyIn, itemById(c, l.item_id));
    if (qty > l.qty - l.shipped + EPS) throw new BizError('出貨數量超過未交數量', 'Cannot ship more than the open quantity');
    move(at, l.item_id, 'SHIPMENT', -qty, l.ref, { postingId: post(at, 'SHIPMENT', l.ref, l.id, l.item_id, qty, { price: l.price }) });
    const done = l.shipped + qty >= l.qty - EPS;
    run(c.db, 'UPDATE so_lines SET shipped = ?, status = ?, closed_date = ? WHERE id = ?', round3(l.shipped + qty), done ? 'CLOSED' : 'OPEN', done ? at.today : null, l.id);
    audit(c, 'SO_SHIP', l.ref, `× ${qty}`);
  });
}

/**
 * The customer sent goods back. `good` can be sold again and returns to stock; `rejected` cannot.
 * With `replace`, the order line opens again for the same quantity; otherwise it counts as a refund.
 */
export function returnSalesOrder(c: Ctx, lineId: unknown, input: Row) {
  tx(c.db, () => {
    const l = must(get(c.db, 'SELECT * FROM so_lines WHERE id = ?', Number(lineId) || 0), '訂單', 'Order line');
    const at = on(c, input.date, get(c.db, 'SELECT order_date AS d FROM sales_orders WHERE id = ?', l.so_id)!.d);
    const item = itemById(c, l.item_id);
    const good = quantity(input.good ?? 0, item, { zero: true });
    const rejected = quantity(input.rejected ?? 0, item, { zero: true });
    const total = round3(good + rejected);
    if (!total) throw new BizError('退貨數量不能都是 0', 'Enter the returned quantity');
    if (total > l.shipped - l.returned + EPS) throw new BizError(`最多只能退 ${round3(l.shipped - l.returned)}（已出貨未退的數量）`, `At most ${round3(l.shipped - l.returned)} can be returned`);
    const reason = text(input.reason, '退貨原因', 'Reason');
    const replace = !!Number(input.replace);
    const posting = post(at, 'RETURN', l.ref, l.id, item.id, good, { rejected, reason, price: l.price, reopened: replace });
    if (good) move(at, item.id, 'RETURN', good, l.ref, { postingId: posting });
    if (replace) {
      const due = input.due_date;
      if (!isDate(due) || due < c.today) throw new BizError('請填寫補寄的交期，不能早於今天', 'Enter a delivery date for the replacement, today or later');
      // If the rest of the line had been cancelled, only the returned quantity opens again.
      run(c.db, "UPDATE so_lines SET qty = ?, shipped = ?, status = 'OPEN', closed_date = NULL, due_date = ? WHERE id = ?", l.status === 'OPEN' ? l.qty : l.shipped, round3(l.shipped - total), due, l.id);
    } else {
      run(c.db, 'UPDATE so_lines SET returned = ? WHERE id = ?', round3(l.returned + total), l.id);
    }
    audit(c, 'SO_RETURN', l.ref, `× ${total}, ${reason}`);
  });
}

/** Cancel what has not been shipped. */
export function cancelSalesOrder(c: Ctx, lineId: unknown) {
  tx(c.db, () => {
    const l = soLine(c, lineId);
    run(c.db, 'UPDATE so_lines SET status = ?, closed_date = ? WHERE id = ?', l.shipped > 0 ? 'CLOSED' : 'CANCELLED', c.today, l.id);
    audit(c, 'SO_CANCEL', l.ref, `× ${round3(l.qty - l.shipped)}`);
  });
}

// ---------- MRP ----------

export function executeMrp(c: Ctx) {
  return tx(c.db, () => {
    const demands: Demand[] = [
      ...all(c.db, "SELECT ref, item_id, qty - shipped AS qty, due_date FROM so_lines WHERE status = 'OPEN'")
        .map(r => ({ itemId: r.item_id, qty: r.qty, date: r.due_date, ref: r.ref })),
      ...all(c.db, `SELECT w.no, w.pegs, m.item_id, m.required - m.issued AS qty, w.start_date
                    FROM wo_materials m JOIN open_work_orders w ON w.id = m.wo_id`)
        .map(r => ({ itemId: r.item_id, qty: r.qty, date: r.start_date, ref: r.no, roots: r.pegs ? r.pegs.split(',') : [r.no] })),
    ];
    const supplies: Supply[] = [
      ...all(c.db, 'SELECT no, item_id, open_qty AS qty, due_date FROM open_po_lines'),
      ...all(c.db, "SELECT no, item_id, qty - good - scrap AS qty, due_date, status = 'IN_PROGRESS' AS started FROM open_work_orders"),
    ].map(r => ({ itemId: r.item_id, qty: r.qty, date: r.due_date, ref: r.no, started: !!r.started }));

    const result = runMrp({
      today: c.today, demands, supplies, holidays: holidays(c),
      items: all(c.db, 'SELECT * FROM items').map(i => ({
        id: i.id, sku: i.sku, made: i.type !== 'RM', whole: !!i.whole, leadTime: i.lead_time,
        safetyStock: i.safety_stock, lotMin: i.lot_min, lotMultiple: i.lot_multiple,
      })),
      bom: all(c.db, 'SELECT * FROM bom_lines').map(b => ({ parentId: b.parent_id, componentId: b.component_id, qty: b.qty, scrapPct: b.scrap_pct })),
      onHand: new Map(all(c.db, 'SELECT * FROM on_hand').map(r => [r.item_id, r.qty])),
    });
    const auditId = audit(c, 'MRP_RUN', 'MRP', `${result.planned.length} planned orders`);
    const runId = run(c.db, 'INSERT INTO mrp_runs (date, audit_id, messages, records) VALUES (?,?,?,?)',
      c.today, auditId, JSON.stringify(result.messages), JSON.stringify(result.records));
    for (const p of result.planned) {
      run(c.db, 'INSERT INTO planned_orders (run_id, item_id, kind, qty, release_date, due_date, late, pegs, roots) VALUES (?,?,?,?,?,?,?,?,?)',
        runId, p.itemId, p.kind, p.qty, p.releaseDate, p.dueDate, p.late ? 1 : 0, p.pegs.join(','), p.roots.join(','));
    }
    return runId;
  });
}

/** What to pay by default: the price on the latest order, or the standard price. */
const lastPrice = (c: Ctx, item: Row): number => get(c.db, 'SELECT price FROM po_lines WHERE item_id = ? ORDER BY id DESC LIMIT 1', item.id)?.price ?? item.std_cost;

/**
 * Turn accepted suggestions into real orders: MAKE -> work order, BUY -> one PO per supplier.
 * `changed` holds quantities the planner decided differently, by suggestion id.
 */
export function firmPlannedOrders(c: Ctx, ids: unknown, changed: Row = {}) {
  if (!Array.isArray(ids) || !ids.length || !ids.every(Number.isInteger)) throw new BizError('請先選擇要轉單的建議', 'Select at least one suggestion');
  return tx(c.db, () => {
    const latest = get(c.db, 'SELECT MAX(id) AS id FROM mrp_runs')!.id;
    const created: string[] = [];
    const buys = new Map<number, Row[]>();
    for (const id of new Set(ids)) {
      const p = must(get(c.db, 'SELECT * FROM planned_orders WHERE id = ?', id), '計畫訂單', 'Planned order');
      if (p.run_id !== latest) throw new BizError('這是舊的 MRP 結果，請重新整理', 'This MRP result is out of date, please refresh');
      if (p.firmed_as) throw new BizError(`已經轉成 ${p.firmed_as}`, `Already converted to ${p.firmed_as}`);
      const item = itemById(c, p.item_id);
      if (changed?.[p.id] !== undefined) {
        p.qty = quantity(changed[p.id], item);
        run(c.db, 'UPDATE planned_orders SET qty = ? WHERE id = ?', p.qty, p.id);
      }
      // A late suggestion cannot start in the past: start today and be honest about the finish date.
      const start = maxDate(p.release_date, c.today);
      const due = p.late ? addWorkdays(start, item.lead_time, holidays(c)) : p.due_date;
      if (p.kind === 'MAKE') {
        const no = createWorkOrder(c, item, p.qty, start, due, p.roots);
        run(c.db, 'UPDATE planned_orders SET firmed_as = ? WHERE id = ?', no, p.id);
        created.push(no);
      } else {
        if (!item.supplier_id) throw new BizError(`${item.sku} 沒有設定供應商`, `${item.sku} has no supplier`);
        buys.set(item.supplier_id, [...(buys.get(item.supplier_id) ?? []), { ...p, item, due }]);
      }
    }
    for (const [supplierId, lines] of buys) {
      const no = nextNo(c, 'PO', 'purchase_orders');
      const poId = run(c.db, 'INSERT INTO purchase_orders (no, supplier_id, order_date) VALUES (?,?,?)', no, supplierId, c.today);
      for (const l of lines) {
        run(c.db, 'INSERT INTO po_lines (po_id, item_id, qty, price, due_date) VALUES (?,?,?,?,?)', poId, l.item_id, l.qty, lastPrice(c, l.item), l.due);
        run(c.db, 'UPDATE planned_orders SET firmed_as = ? WHERE id = ?', no, l.id);
      }
      audit(c, 'PO_CREATE', no, lines.map(l => `${l.item.sku} × ${l.qty}`).join(', '));
      created.push(no);
    }
    return created;
  });
}

// ---------- Purchasing ----------

export function createPurchaseOrder(c: Ctx, input: Row) {
  return tx(c.db, () => {
    const supplier = partnerById(c, input.supplier_id, 'SUPPLIER');
    const rows = lines(input.lines);
    const no = nextNo(c, 'PO', 'purchase_orders');
    const id = run(c.db, 'INSERT INTO purchase_orders (no, supplier_id, order_date) VALUES (?,?,?)', no, supplier.id, c.today);
    for (const l of rows) {
      const item = itemById(c, l.item_id);
      if (!isDate(l.due_date) || l.due_date < c.today) throw new BizError('交期不能早於今天', 'Due date cannot be in the past');
      run(c.db, 'INSERT INTO po_lines (po_id, item_id, qty, price, due_date) VALUES (?,?,?,?,?)', id, item.id, quantity(l.qty, item),
        l.price === undefined || l.price === null ? lastPrice(c, item) : amount(l.price, '單價', 'Price'), l.due_date);
    }
    audit(c, 'PO_CREATE', no, rows.map(l => `${itemById(c, l.item_id).sku} × ${l.qty}`).join(', '));
    return { id, no };
  });
}

function closePoIfDone(c: Ctx, poId: number) {
  const open = get(c.db, 'SELECT COUNT(*) AS n FROM open_po_lines WHERE po_id = ?', poId)!.n;
  run(c.db, 'UPDATE purchase_orders SET status = ? WHERE id = ?', open ? 'OPEN' : 'CLOSED', poId);
}

/** The supplier will not deliver the rest. */
export function closePoLine(c: Ctx, lineId: unknown) {
  tx(c.db, () => {
    const l = must(get(c.db, 'SELECT * FROM open_po_lines WHERE id = ?', Number(lineId) || 0), '未交的採購單行', 'Open PO line');
    run(c.db, 'UPDATE po_lines SET closed = 1 WHERE id = ?', l.id);
    closePoIfDone(c, l.po_id);
    audit(c, 'PO_CLOSE', l.no, `${itemById(c, l.item_id).sku} × ${l.open_qty}`);
  });
}

/** `price`: what the supplier really charged, if it differs from the order. `over`: accept more than was ordered. */
export function receivePoLine(c: Ctx, lineId: unknown, goodIn: unknown, rejectedIn: unknown = 0, reason = '', more: { price?: unknown; over?: unknown; date?: unknown } = {}) {
  return tx(c.db, () => {
    const l = must(get(c.db, 'SELECT * FROM open_po_lines WHERE id = ?', Number(lineId) || 0), '未交的採購單行', 'Open PO line');
    const item = itemById(c, l.item_id);
    const at = on(c, more.date, get(c.db, 'SELECT order_date AS d FROM purchase_orders WHERE id = ?', l.po_id)!.d);
    const price = more.price === undefined || more.price === null ? l.price : amount(more.price, '單價', 'Price');
    const good = quantity(goodIn, item, { zero: true });
    const rejected = quantity(rejectedIn, item, { zero: true });
    if (good + rejected === 0) throw new BizError('合格與退貨數量不能都是 0', 'Accepted and rejected cannot both be 0');
    if (!more.over && good + rejected > l.qty - l.received + EPS) throw new BizError('收貨數量超過未交數量', 'Cannot receive more than the open quantity');
    if (rejected > 0 && !reason) throw new BizError('有退貨時必須填寫不良原因', 'A reason is required when rejecting');
    const posting = post(at, 'RECEIPT', l.no, l.id, l.item_id, good, { rejected, price, reason: rejected ? reason : '' });
    if (good > 0) move(at, l.item_id, 'PO_RECEIPT', good, l.no, { postingId: posting, unitCost: price });
    run(c.db, 'UPDATE po_lines SET received = ROUND(received + ?, 3), rejected = rejected + ?, price = ? WHERE id = ?', good, rejected, price, l.id);
    closePoIfDone(c, l.po_id);
    audit(c, 'PO_RECEIVE', l.no, `${item.sku} +${good}${rejected ? `, rejected ${rejected}` : ''}`);
  });
}

/** The supplier confirmed another date, quantity or price. The old values stay in the audit log. */
export function updatePoLine(c: Ctx, lineId: unknown, input: Row) {
  tx(c.db, () => {
    const l = must(get(c.db, 'SELECT * FROM open_po_lines WHERE id = ?', Number(lineId) || 0), '未交的採購單行', 'Open PO line');
    const item = itemById(c, l.item_id);
    const due = input.due_date ?? l.due_date;
    const qty = input.qty === undefined ? l.qty : quantity(input.qty, item);
    const price = input.price === undefined ? l.price : amount(input.price, '單價', 'Price');
    // An overdue date may stay as it is while something else is changed.
    if (!isDate(due) || (due < c.today && (due !== l.due_date || (input.qty === undefined && input.price === undefined)))) throw new BizError('交期不能早於今天', 'Due date cannot be in the past');
    if (qty < l.received - EPS) throw new BizError(`已經收貨 ${l.received}，數量不能更少`, `${l.received} already received, so the quantity cannot be lower`);
    const changes = [[l.qty, qty], [l.price, price], [l.due_date, due]].filter(([a, b]) => a !== b).map(([a, b]) => `${a} → ${b}`);
    if (!changes.length) return;
    run(c.db, 'UPDATE po_lines SET qty = ?, price = ?, due_date = ? WHERE id = ?', qty, price, due, l.id);
    closePoIfDone(c, l.po_id);
    audit(c, 'PO_EDIT', l.no, `${item.sku} ${changes.join(', ')}`);
  });
}

// ---------- Shop floor ----------

/** Open a work order by hand, without waiting for an MRP suggestion. */
export function openWorkOrder(c: Ctx, input: Row) {
  return tx(c.db, () => {
    const item = madeItem(c, input.item_id);
    const { start_date: start, due_date: due } = input;
    if (!isDate(start) || start < c.today) throw new BizError('開工日不能早於今天', 'Start date cannot be in the past');
    if (!isDate(due) || due < start) throw new BizError('完工日不能早於開工日', 'Finish date cannot be before the start date');
    return { no: createWorkOrder(c, item, quantity(input.qty, item), start, due, '') };
  });
}

function createWorkOrder(c: Ctx, item: Row, qty: number, start: string, due: string, pegs: string): string {
  if (!get(c.db, 'SELECT 1 FROM routings WHERE item_id = ?', item.id)) {
    throw new BizError(`${item.sku} 還沒有途程，請先到料件頁設定至少一道工序`, `${item.sku} has no routing. Add at least one operation on the item page`);
  }
  const no = nextNo(c, 'WO', 'work_orders');
  const id = run(c.db, 'INSERT INTO work_orders (no, item_id, qty, start_date, due_date, pegs) VALUES (?,?,?,?,?,?)', no, item.id, qty, start, due, pegs);
  for (const b of all(c.db, 'SELECT b.*, i.whole FROM bom_lines b JOIN items i ON i.id = b.component_id WHERE parent_id = ?', item.id)) {
    run(c.db, 'INSERT INTO wo_materials (wo_id, item_id, per_unit, required) VALUES (?,?,?,?)', id, b.component_id, b.qty * (1 + b.scrap_pct / 100), componentQty(qty, b.qty, b.scrap_pct, !!b.whole));
  }
  for (const r of all(c.db, 'SELECT r.*, w.rate FROM routings r JOIN work_centers w ON w.id = r.work_center_id WHERE item_id = ? ORDER BY seq', item.id)) {
    run(c.db, 'INSERT INTO wo_operations (wo_id, seq, work_center_id, name, name_en, setup_min, run_min, rate) VALUES (?,?,?,?,?,?,?,?)',
      id, r.seq, r.work_center_id, r.name, r.name_en, r.setup_min, r.run_min, r.rate);
  }
  audit(c, 'WO_CREATE', no, `${item.sku} × ${qty}`);
  return no;
}

const workOrder = (c: Ctx, id: unknown) => must(get(c.db, 'SELECT * FROM work_orders WHERE id = ?', Number(id) || 0), '工單', 'Work order');

export function releaseWorkOrder(c: Ctx, id: unknown) {
  tx(c.db, () => {
    const wo = workOrder(c, id);
    if (wo.status !== 'PLANNED') throw new BizError('只有「已計畫」的工單可以下達', 'Only planned work orders can be released');
    run(c.db, "UPDATE work_orders SET status = 'RELEASED' WHERE id = ?", wo.id);
    audit(c, 'WO_RELEASE', wo.no);
  });
}

export const shortages = (c: Ctx, woId: number) => all(c.db, `
  SELECT i.sku, m.required - m.issued AS need, h.qty AS on_hand FROM wo_materials m
  JOIN items i ON i.id = m.item_id JOIN on_hand h ON h.item_id = m.item_id
  WHERE m.wo_id = ? AND m.required - m.issued > h.qty + ${EPS}`, woId);

/** Cancel a work order that has not started, or stop a running one early. */
export function closeWorkOrder(c: Ctx, id: unknown) {
  tx(c.db, () => {
    const wo = workOrder(c, id);
    if (['CLOSED', 'CANCELLED'].includes(wo.status)) throw new BizError('工單已經結案', 'This work order is already closed');
    const status = wo.status === 'IN_PROGRESS' ? 'CLOSED' : 'CANCELLED';
    run(c.db, 'UPDATE work_orders SET status = ?, closed_date = ? WHERE id = ?', status, c.today, wo.id);
    audit(c, status === 'CLOSED' ? 'WO_CLOSE' : 'WO_CANCEL', wo.no, `${wo.good}/${wo.qty}`);
  });
}

/** Change dates or quantity. Once work has started, only the finish date can change. */
export function rescheduleWorkOrder(c: Ctx, id: unknown, input: Row) {
  tx(c.db, () => {
    const wo = workOrder(c, id);
    const { start_date: start, due_date: due } = input;
    const qty = input.qty === undefined ? wo.qty : quantity(input.qty, itemById(c, wo.item_id));
    if (['CLOSED', 'CANCELLED'].includes(wo.status)) throw new BizError('已結案的工單不能改期', 'Closed work orders cannot be moved');
    if (!isDate(start) || !isDate(due)) throw new BizError('請輸入正確的日期', 'Enter valid dates');
    if (wo.status === 'IN_PROGRESS' && (start !== wo.start_date || qty !== wo.qty)) throw new BizError('已開工的工單只能改完工日', 'Work has started, so only the finish date can change');
    if (start !== wo.start_date && start < c.today) throw new BizError('開工日不能早於今天', 'Start date cannot be in the past');
    if (due !== wo.due_date && due < c.today || due < start) throw new BizError('完工日不能早於開工日或今天', 'Finish date cannot be before the start date or today');
    if (qty !== wo.qty) {
      run(c.db, 'UPDATE work_orders SET qty = ? WHERE id = ?', qty, wo.id);
      for (const m of all(c.db, 'SELECT m.*, i.whole FROM wo_materials m JOIN items i ON i.id = m.item_id WHERE wo_id = ?', wo.id)) {
        run(c.db, 'UPDATE wo_materials SET required = ? WHERE wo_id = ? AND item_id = ?', componentQty(qty, m.per_unit, 0, !!m.whole), wo.id, m.item_id);
      }
      audit(c, 'WO_EDIT', wo.no, `${wo.qty} → ${qty}`);
    }
    if (start === wo.start_date && due === wo.due_date) return;
    run(c.db, 'UPDATE work_orders SET start_date = ?, due_date = ? WHERE id = ?', start, due, wo.id);
    audit(c, 'WO_MOVE', wo.no, `${wo.start_date}~${wo.due_date} → ${start}~${due}`);
  });
}

/** Material still to issue so that `units` in total can be built. */
export const kitFor = (c: Ctx, wo: Row, units: number): Row[] => all(c.db, `SELECT m.*, i.sku, i.whole, h.qty AS on_hand FROM wo_materials m
  JOIN items i ON i.id = m.item_id JOIN on_hand h ON h.item_id = m.item_id WHERE m.wo_id = ?`, wo.id)
  .map(m => ({ ...m, need: round3((units >= wo.qty - EPS ? m.required : Math.min(m.required, componentQty(units, m.per_unit, 0, !!m.whole))) - m.issued) }))
  .filter(m => m.need > EPS);

/** How many more units could start with what is in stock now. */
export function possibleKits(c: Ctx, wo: Row): number {
  const left = round3(wo.qty - wo.issued_for);
  const whole = itemById(c, wo.item_id).whole;
  const kits = Math.min(left, ...all(c.db, 'SELECT m.*, h.qty AS on_hand FROM wo_materials m JOIN on_hand h ON h.item_id = m.item_id WHERE m.wo_id = ?', wo.id)
    .filter(m => m.required - m.issued > m.on_hand + EPS)
    .map(m => (m.on_hand + m.issued) / m.per_unit - wo.issued_for));
  return Math.max(0, whole ? Math.floor(kits + EPS) : Math.floor(kits * 1000 + EPS) / 1000);
}

/** Issue complete kits, for the whole order or for part of it. A kit is never issued with something missing. */
export function issueMaterials(c: Ctx, id: unknown, input: Row = {}) {
  tx(c.db, () => {
    const wo = workOrder(c, id);
    const left = round3(wo.qty - wo.issued_for);
    if (wo.status !== 'RELEASED' && !(wo.status === 'IN_PROGRESS' && left > EPS)) throw new BizError('工單必須先下達，而且還有沒領的料', 'The work order must be released and still need material');
    const at = on(c, input.date);
    const units = input.qty === undefined || input.qty === null ? left : quantity(input.qty, itemById(c, wo.item_id));
    if (units > left + EPS) throw new BizError(`最多再領 ${left} 套`, `At most ${left} more kits can be issued`);
    const total = round3(wo.issued_for + units);
    const kit = kitFor(c, wo, total);
    const short = kit.filter(m => m.need > m.on_hand + EPS);
    if (short.length) {
      const list = short.map(s => `${s.sku} (${s.on_hand}/${s.need})`).join(', ');
      throw new BizError(`缺料，無法領料：${list}`, `Material shortage: ${list}`);
    }
    const postingId = post(at, 'ISSUE', wo.no, wo.id, wo.item_id, units);
    for (const m of kit) {
      move(at, m.item_id, 'WO_ISSUE', -m.need, wo.no, { postingId });
      run(c.db, 'UPDATE wo_materials SET issued = ROUND(issued + ?, 3) WHERE wo_id = ? AND item_id = ?', m.need, wo.id, m.item_id);
    }
    run(c.db, "UPDATE work_orders SET status = 'IN_PROGRESS', issued_for = ? WHERE id = ?", total, wo.id);
    audit(c, 'WO_ISSUE', wo.no, units < wo.qty ? `${total}/${wo.qty}` : '');
  });
}

/** Report production on one operation. Good output of the last operation goes into stock. */
export function reportOperation(c: Ctx, opId: unknown, input: Row) {
  tx(c.db, () => {
    const op = must(get(c.db, 'SELECT * FROM wo_operations WHERE id = ?', Number(opId) || 0), '工序', 'Operation');
    const wo = workOrder(c, op.wo_id);
    if (wo.status !== 'IN_PROGRESS') throw new BizError('領料後才能報工', 'Issue material before reporting work');
    const at = on(c, input.date);
    const item = itemById(c, wo.item_id);
    const good = quantity(input.good, item, { zero: true });
    const scrap = quantity(input.scrap ?? 0, item, { zero: true });
    const minutes = input.minutes;
    if (good + scrap === 0) throw new BizError('良品與報廢數量不能都是 0', 'Good and scrap cannot both be 0');
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) throw new BizError('請輸入實際工時（分鐘）', 'Enter the actual minutes');
    if (scrap > 0 && !input.reason) throw new BizError('有報廢時必須填寫不良原因', 'A reason is required when scrapping');

    const ops = all(c.db, 'SELECT * FROM wo_operations WHERE wo_id = ? ORDER BY seq', wo.id);
    const index = ops.findIndex(o => o.id === op.id);
    const arrived = index === 0 ? wo.issued_for : ops[index - 1].good;
    const waiting = round3(arrived - op.good - op.scrap);
    if (good + scrap > waiting + EPS) {
      throw new BizError(`超過這道工序的可加工數量（目前 ${waiting}）`, `More than this operation has available (${waiting})`);
    }
    run(c.db, 'UPDATE wo_operations SET good = good + ?, scrap = scrap + ?, actual_min = actual_min + ? WHERE id = ?', good, scrap, minutes, op.id);
    const posting = post(at, 'REPORT', wo.no, op.id, item.id, good, { rejected: scrap, minutes, reason: scrap ? input.reason : '' });

    const finished = index === ops.length - 1 ? good : 0;
    if (finished) move(at, item.id, 'WO_RECEIPT', finished, wo.no, { postingId: posting });
    run(c.db, 'UPDATE work_orders SET good = good + ?, scrap = scrap + ? WHERE id = ?', finished, scrap, wo.id);
    const now = workOrder(c, wo.id);
    if (now.good + now.scrap >= now.qty - EPS) run(c.db, "UPDATE work_orders SET status = 'CLOSED', closed_date = ? WHERE id = ?", at.today, wo.id);
    audit(c, 'WO_REPORT', wo.no, `OP${op.seq} +${good}${scrap ? `, scrap ${scrap}` : ''}`);
  });
}

// ---------- Corrections ----------

/**
 * Undo a posting made by mistake. The original stays visible and an opposite stock entry is written,
 * at the original cost, so the ledger still explains every quantity.
 */
export function reversePosting(c: Ctx, id: unknown) {
  tx(c.db, () => {
    const p = must(get(c.db, 'SELECT * FROM postings WHERE id = ?', Number(id) || 0), '過帳紀錄', 'Posting');
    if (p.reversed_on) throw new BizError('這筆已經沖銷過了', 'This posting has already been reversed');

    if (p.kind === 'RECEIPT') {
      const l = get(c.db, 'SELECT * FROM po_lines WHERE id = ?', p.source_id)!;
      run(c.db, 'UPDATE po_lines SET received = ?, rejected = ?, closed = 0 WHERE id = ?', round3(l.received - p.good), round3(l.rejected - p.rejected), l.id);
      closePoIfDone(c, l.po_id);
    } else if (p.kind === 'SHIPMENT') {
      const l = get(c.db, 'SELECT * FROM so_lines WHERE id = ?', p.source_id)!;
      if (l.shipped - p.good < l.returned - EPS) throw new BizError('這批貨已經有退貨紀錄，請先沖銷退貨', 'Some of this was returned. Reverse the return first');
      if (l.shipped < p.good - EPS) throw new BizError('這批貨已經退回換貨，請先沖銷退貨', 'Some of this was returned for replacement. Reverse the return first');
      run(c.db, "UPDATE so_lines SET shipped = ROUND(shipped - ?, 3), status = 'OPEN', closed_date = NULL WHERE id = ?", p.good, p.source_id);
    } else if (p.kind === 'RETURN') {
      const l = get(c.db, 'SELECT * FROM so_lines WHERE id = ?', p.source_id)!;
      const total = p.good + p.rejected;
      if (p.reopened) {
        const shipped = round3(l.shipped + total);
        if (shipped > l.qty + EPS) throw new BizError('補寄的貨已經出了，請先沖銷那筆出貨', 'The replacement has been shipped. Reverse that shipment first');
        const done = shipped >= l.qty - EPS;
        run(c.db, 'UPDATE so_lines SET shipped = ?, status = ?, closed_date = ? WHERE id = ?', shipped, done ? 'CLOSED' : 'OPEN', done ? lastShipped(c, l.id) : null, l.id);
      } else {
        run(c.db, 'UPDATE so_lines SET returned = ROUND(returned - ?, 3) WHERE id = ?', total, l.id);
      }
    } else if (p.kind === 'ISSUE') {
      const wo = workOrder(c, p.source_id);
      const rest = round3(wo.issued_for - p.good);
      const first = get(c.db, 'SELECT * FROM wo_operations WHERE wo_id = ? ORDER BY seq LIMIT 1', wo.id)!;
      if (first.good + first.scrap > rest + EPS) throw new BizError('這張工單已經報工，請先沖銷報工', 'Work has been reported on this order. Reverse the reports first');
      for (const m of all(c.db, 'SELECT * FROM stock_moves WHERE posting_id = ?', p.id)) {
        run(c.db, 'UPDATE wo_materials SET issued = ROUND(issued + ?, 3) WHERE wo_id = ? AND item_id = ?', m.qty, wo.id, m.item_id);
      }
      run(c.db, 'UPDATE work_orders SET issued_for = ?, status = ?, closed_date = NULL WHERE id = ?', rest, rest > 0 ? 'IN_PROGRESS' : 'RELEASED', wo.id);
    } else {
      const op = get(c.db, 'SELECT * FROM wo_operations WHERE id = ?', p.source_id)!;
      const next = get(c.db, 'SELECT * FROM wo_operations WHERE wo_id = ? AND seq > ? ORDER BY seq LIMIT 1', op.wo_id, op.seq);
      if (next && op.good - p.good < next.good + next.scrap - EPS) {
        throw new BizError('下一道工序已經用掉這些數量，請先沖銷下一道的報工', 'The next operation has already used this quantity. Reverse that report first');
      }
      run(c.db, 'UPDATE wo_operations SET good = ROUND(good - ?, 3), scrap = ROUND(scrap - ?, 3), actual_min = ROUND(actual_min - ?, 3) WHERE id = ?', p.good, p.rejected, p.minutes, op.id);
      run(c.db, "UPDATE work_orders SET good = ROUND(good - ?, 3), scrap = ROUND(scrap - ?, 3), status = 'IN_PROGRESS', closed_date = NULL WHERE id = ?", next ? 0 : p.good, p.rejected, op.wo_id);
    }
    for (const m of all(c.db, 'SELECT * FROM stock_moves WHERE posting_id = ?', p.id)) move(c, m.item_id, m.type, -m.qty, m.ref, { unitCost: m.unit_cost });
    run(c.db, 'UPDATE postings SET reversed_on = ? WHERE id = ?', c.today, p.id);
    audit(c, 'REVERSE', p.ref, `#${p.id}`);
  });
}

// ---------- Inventory ----------

/** Post the difference between counted and book quantity, and why. The very first count of an item is its opening stock. */
export function countStock(c: Ctx, itemId: unknown, counted: unknown, reason: unknown = '') {
  return tx(c.db, () => {
    const item = itemById(c, itemId);
    const diff = round3(quantity(counted, item, { zero: true }) - onHand(c, item.id));
    if (diff !== 0) {
      const first = !get(c.db, 'SELECT 1 FROM stock_moves WHERE item_id = ?', item.id);
      const note = optional(reason, 80);
      move(c, item.id, first ? 'OPENING' : 'ADJUST', diff, first ? 'OPENING' : 'COUNT', { note });
      audit(c, 'STOCK_COUNT', item.sku, `${diff > 0 ? '+' : ''}${diff}${note && ` ${note}`}`);
    }
    return { diff };
  });
}
