/** Business transactions. Each one validates, writes, and leaves an audit entry, or changes nothing. */
import { all, get, run, tx, type DB, type Row } from './db.ts';
import { addWorkdays, isDate, maxDate } from './dates.ts';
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

function quantity(v: unknown, uom: string, { zero = false } = {}): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (!zero && v === 0)) {
    throw new BizError('數量必須是大於 0 的數字', 'Quantity must be a number greater than 0');
  }
  if (uom === 'PCS' && !Number.isInteger(v)) throw new BizError('以「個」計量的料件只能輸入整數', 'Items counted in pieces need whole quantities');
  return round3(v);
}

const itemById = (c: Ctx, id: unknown) => must(get(c.db, 'SELECT * FROM items WHERE id = ?', Number(id) || 0), '料件', 'Item');
export const onHand = (c: Ctx, itemId: number): number => get(c.db, 'SELECT qty FROM on_hand WHERE item_id = ?', itemId)!.qty;

function move(c: Ctx, itemId: number, type: string, qty: number, ref: string) {
  const item = itemById(c, itemId);
  if (qty < 0 && onHand(c, itemId) + qty < -EPS) {
    throw new BizError(`${item.sku} 庫存不足：現有 ${onHand(c, itemId)}，需要 ${-qty}`,
      `Not enough ${item.sku}: ${onHand(c, itemId)} on hand, ${-qty} needed`);
  }
  run(c.db, 'INSERT INTO stock_moves (date, item_id, type, qty, unit_cost, ref) VALUES (?,?,?,?,?,?)',
    c.today, itemId, type, round3(qty), item.std_cost, ref);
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
        .reduce((n, r) => n + (r.setup_min / Math.max(1, item.lot_min) + r.run_min) / 60 * r.rate, 0));
      cost.set(item.id, money(material + labor));
      run(c.db, 'UPDATE items SET std_material = ?, std_labor = ?, std_cost = ? WHERE id = ?', material, labor, money(material + labor), item.id);
    }
  });
}

const PLANNING_FIELDS = ['lead_time', 'safety_stock', 'lot_min', 'lot_multiple', 'std_cost'] as const;

export function updateItem(c: Ctx, id: unknown, patch: Row) {
  return tx(c.db, () => {
    const item = itemById(c, id);
    const changes: string[] = [];
    for (const f of PLANNING_FIELDS) {
      const v = patch[f];
      if (v === undefined || v === item[f]) continue;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new BizError('參數必須是 0 以上的數字', 'Parameters must be numbers of 0 or more');
      if (f === 'lead_time' && (!Number.isInteger(v) || v > 250)) throw new BizError('前置時間必須是 0–250 的整數工作天', 'Lead time must be 0-250 whole workdays');
      if (f === 'std_cost' && item.type !== 'RM') throw new BizError('自製件的成本由 BOM 計算，不能手動輸入', 'Cost of made items is rolled up from the BOM');
      run(c.db, `UPDATE items SET ${f} = ? WHERE id = ?`, v, item.id);
      changes.push(`${f}: ${item[f]} → ${v}`);
    }
    if (changes.length) {
      rollUpCosts(c);
      audit(c, 'ITEM_UPDATE', item.sku, changes.join(', '));
    }
    return itemById(c, id);
  });
}

// ---------- Sales ----------

export function createSalesOrder(c: Ctx, input: Row) {
  return tx(c.db, () => {
    const customer = must(get(c.db, "SELECT * FROM partners WHERE id = ? AND kind = 'CUSTOMER'", Number(input.customer_id) || 0), '客戶', 'Customer');
    const item = itemById(c, input.item_id);
    if (item.type !== 'FG') throw new BizError('只能銷售成品', 'Only finished goods can be sold');
    const qty = quantity(input.qty, item.uom);
    if (!isDate(input.due_date) || input.due_date < c.today) throw new BizError('交期不能早於今天', 'Due date cannot be in the past');
    const no = nextNo(c, 'SO', 'sales_orders');
    const id = run(c.db, 'INSERT INTO sales_orders (no, customer_id, item_id, qty, price, order_date, due_date) VALUES (?,?,?,?,?,?,?)',
      no, customer.id, item.id, qty, item.price, c.today, input.due_date);
    audit(c, 'SO_CREATE', no, `${item.sku} × ${qty}`);
    return get(c.db, 'SELECT * FROM sales_orders WHERE id = ?', id)!;
  });
}

export function shipSalesOrder(c: Ctx, id: unknown, qtyIn: unknown) {
  return tx(c.db, () => {
    const so = must(get(c.db, 'SELECT * FROM sales_orders WHERE id = ?', Number(id) || 0), '訂單', 'Sales order');
    if (so.status !== 'OPEN') throw new BizError('這張訂單已結案', 'This order is closed');
    const qty = quantity(qtyIn, itemById(c, so.item_id).uom);
    if (qty > so.qty - so.shipped + EPS) throw new BizError('出貨數量超過未交數量', 'Cannot ship more than the open quantity');
    move(c, so.item_id, 'SHIPMENT', -qty, so.no);
    const done = so.shipped + qty >= so.qty - EPS;
    run(c.db, 'UPDATE sales_orders SET shipped = shipped + ?, status = ?, closed_date = ? WHERE id = ?', qty, done ? 'CLOSED' : 'OPEN', done ? c.today : null, so.id);
    audit(c, 'SO_SHIP', so.no, `× ${qty}`);
  });
}

export function cancelSalesOrder(c: Ctx, id: unknown) {
  tx(c.db, () => {
    const so = must(get(c.db, 'SELECT * FROM sales_orders WHERE id = ?', Number(id) || 0), '訂單', 'Sales order');
    if (so.status !== 'OPEN' || so.shipped > 0) throw new BizError('已出貨或結案的訂單不能取消', 'Shipped or closed orders cannot be cancelled');
    run(c.db, "UPDATE sales_orders SET status = 'CANCELLED', closed_date = ? WHERE id = ?", c.today, so.id);
    audit(c, 'SO_CANCEL', so.no);
  });
}

// ---------- MRP ----------

export function executeMrp(c: Ctx) {
  return tx(c.db, () => {
    const demands: Demand[] = [
      ...all(c.db, "SELECT no, item_id, qty - shipped AS qty, due_date FROM sales_orders WHERE status = 'OPEN'")
        .map(r => ({ itemId: r.item_id, qty: r.qty, date: r.due_date, ref: r.no })),
      ...all(c.db, `SELECT w.no, w.pegs, m.item_id, m.required - m.issued AS qty, w.start_date
                    FROM wo_materials m JOIN work_orders w ON w.id = m.wo_id WHERE w.status <> 'CLOSED'`)
        .map(r => ({ itemId: r.item_id, qty: r.qty, date: r.start_date, ref: r.no, roots: r.pegs ? r.pegs.split(',') : [r.no] })),
    ];
    const supplies: Supply[] = [
      ...all(c.db, 'SELECT p.no, l.item_id, l.qty - l.received AS qty, l.due_date FROM po_lines l JOIN purchase_orders p ON p.id = l.po_id WHERE l.received < l.qty'),
      ...all(c.db, "SELECT no, item_id, qty - good - scrap AS qty, due_date FROM work_orders WHERE status <> 'CLOSED'"),
    ].map(r => ({ itemId: r.item_id, qty: r.qty, date: r.due_date, ref: r.no }));

    const result = runMrp({
      today: c.today, demands, supplies,
      items: all(c.db, 'SELECT * FROM items').map(i => ({
        id: i.id, sku: i.sku, made: i.type !== 'RM', whole: i.uom === 'PCS', leadTime: i.lead_time,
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

/** Turn accepted suggestions into real orders: MAKE -> work order, BUY -> one PO per supplier. */
export function firmPlannedOrders(c: Ctx, ids: unknown) {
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
      // A late suggestion cannot start in the past: start today and be honest about the finish date.
      const start = maxDate(p.release_date, c.today);
      const due = p.late ? addWorkdays(start, item.lead_time) : p.due_date;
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
        run(c.db, 'INSERT INTO po_lines (po_id, item_id, qty, price, due_date) VALUES (?,?,?,?,?)', poId, l.item_id, l.qty, l.item.std_cost, l.due);
        run(c.db, 'UPDATE planned_orders SET firmed_as = ? WHERE id = ?', no, l.id);
      }
      audit(c, 'PO_CREATE', no, `${lines.length} lines`);
      created.push(no);
    }
    return created;
  });
}

// ---------- Purchasing ----------

export function receivePoLine(c: Ctx, lineId: unknown, goodIn: unknown, rejectedIn: unknown = 0, reason = '') {
  return tx(c.db, () => {
    const l = must(get(c.db, 'SELECT l.*, p.no FROM po_lines l JOIN purchase_orders p ON p.id = l.po_id WHERE l.id = ?', Number(lineId) || 0), '採購單行', 'PO line');
    const item = itemById(c, l.item_id);
    const good = quantity(goodIn, item.uom, { zero: true });
    const rejected = quantity(rejectedIn, item.uom, { zero: true });
    if (good + rejected === 0) throw new BizError('合格與退貨數量不能都是 0', 'Accepted and rejected cannot both be 0');
    if (good + rejected > l.qty - l.received + EPS) throw new BizError('收貨數量超過未交數量', 'Cannot receive more than the open quantity');
    if (rejected > 0 && !reason) throw new BizError('有退貨時必須填寫不良原因', 'A reason is required when rejecting');
    if (good > 0) move(c, l.item_id, 'PO_RECEIPT', good, l.no);
    run(c.db, 'UPDATE po_lines SET received = received + ?, rejected = rejected + ? WHERE id = ?', good, rejected, l.id);
    run(c.db, "INSERT INTO quality_records (date, kind, ref, item_id, good, rejected, reason) VALUES (?,'IQC',?,?,?,?,?)", c.today, l.no, l.item_id, good, rejected, rejected ? reason : null);
    const open = get(c.db, 'SELECT COUNT(*) AS n FROM po_lines WHERE po_id = ? AND received < qty', l.po_id)!.n;
    if (!open) run(c.db, "UPDATE purchase_orders SET status = 'CLOSED' WHERE id = ?", l.po_id);
    audit(c, 'PO_RECEIVE', l.no, `${item.sku} +${good}${rejected ? `, rejected ${rejected}` : ''}`);
  });
}

/** Record the delivery date the supplier has now confirmed. The old date stays in the audit log. */
export function reschedulePoLine(c: Ctx, lineId: unknown, due: unknown) {
  tx(c.db, () => {
    const l = must(get(c.db, `SELECT l.*, p.no, i.sku FROM po_lines l JOIN purchase_orders p ON p.id = l.po_id
      JOIN items i ON i.id = l.item_id WHERE l.id = ?`, Number(lineId) || 0), '採購單行', 'PO line');
    if (l.received >= l.qty) throw new BizError('已收齊的採購不能改期', 'This line is already fully received');
    if (!isDate(due) || due < c.today) throw new BizError('交期不能早於今天', 'Due date cannot be in the past');
    if (due === l.due_date) return;
    run(c.db, 'UPDATE po_lines SET due_date = ? WHERE id = ?', due, l.id);
    audit(c, 'PO_MOVE', l.no, `${l.sku} ${l.due_date} → ${due}`);
  });
}

// ---------- Shop floor ----------

function createWorkOrder(c: Ctx, item: Row, qty: number, start: string, due: string, pegs: string): string {
  const no = nextNo(c, 'WO', 'work_orders');
  const id = run(c.db, 'INSERT INTO work_orders (no, item_id, qty, start_date, due_date, pegs) VALUES (?,?,?,?,?,?)', no, item.id, qty, start, due, pegs);
  for (const b of all(c.db, 'SELECT b.*, i.uom FROM bom_lines b JOIN items i ON i.id = b.component_id WHERE parent_id = ?', item.id)) {
    run(c.db, 'INSERT INTO wo_materials (wo_id, item_id, required) VALUES (?,?,?)', id, b.component_id, componentQty(qty, b.qty, b.scrap_pct, b.uom === 'PCS'));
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

/** Move a work order. Once work has started, only the finish date can change. */
export function rescheduleWorkOrder(c: Ctx, id: unknown, input: Row) {
  tx(c.db, () => {
    const wo = workOrder(c, id);
    const { start_date: start, due_date: due } = input;
    if (wo.status === 'CLOSED') throw new BizError('已完工的工單不能改期', 'Closed work orders cannot be moved');
    if (!isDate(start) || !isDate(due)) throw new BizError('請輸入正確的日期', 'Enter valid dates');
    if (wo.status === 'IN_PROGRESS' && start !== wo.start_date) throw new BizError('已開工的工單只能改完工日', 'Work has started, so only the finish date can change');
    if (start !== wo.start_date && start < c.today) throw new BizError('開工日不能早於今天', 'Start date cannot be in the past');
    if (due < start || due < c.today) throw new BizError('完工日不能早於開工日或今天', 'Finish date cannot be before the start date or today');
    if (start === wo.start_date && due === wo.due_date) return;
    run(c.db, 'UPDATE work_orders SET start_date = ?, due_date = ? WHERE id = ?', start, due, wo.id);
    audit(c, 'WO_MOVE', wo.no, `${wo.start_date}~${wo.due_date} → ${start}~${due}`);
  });
}

/** Issue the full kit. All or nothing, so a job never starts with parts missing. */
export function issueMaterials(c: Ctx, id: unknown) {
  tx(c.db, () => {
    const wo = workOrder(c, id);
    if (wo.status !== 'RELEASED') throw new BizError('工單必須先下達才能領料', 'Release the work order before issuing material');
    const short = shortages(c, wo.id);
    if (short.length) {
      const list = short.map(s => `${s.sku} (${s.on_hand}/${s.need})`).join(', ');
      throw new BizError(`缺料，無法領料：${list}`, `Material shortage: ${list}`);
    }
    for (const m of all(c.db, 'SELECT * FROM wo_materials WHERE wo_id = ? AND required > issued', wo.id)) {
      move(c, m.item_id, 'WO_ISSUE', -(m.required - m.issued), wo.no);
    }
    run(c.db, 'UPDATE wo_materials SET issued = required WHERE wo_id = ?', wo.id);
    run(c.db, "UPDATE work_orders SET status = 'IN_PROGRESS' WHERE id = ?", wo.id);
    audit(c, 'WO_ISSUE', wo.no);
  });
}

/** Report production on one operation. Good output of the last operation goes into stock. */
export function reportOperation(c: Ctx, opId: unknown, input: Row) {
  tx(c.db, () => {
    const op = must(get(c.db, 'SELECT * FROM wo_operations WHERE id = ?', Number(opId) || 0), '工序', 'Operation');
    const wo = workOrder(c, op.wo_id);
    if (wo.status !== 'IN_PROGRESS') throw new BizError('領料後才能報工', 'Issue material before reporting work');
    const item = itemById(c, wo.item_id);
    const good = quantity(input.good, item.uom, { zero: true });
    const scrap = quantity(input.scrap ?? 0, item.uom, { zero: true });
    const minutes = input.minutes;
    if (good + scrap === 0) throw new BizError('良品與報廢數量不能都是 0', 'Good and scrap cannot both be 0');
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) throw new BizError('請輸入實際工時（分鐘）', 'Enter the actual minutes');
    if (scrap > 0 && !input.reason) throw new BizError('有報廢時必須填寫不良原因', 'A reason is required when scrapping');

    const ops = all(c.db, 'SELECT * FROM wo_operations WHERE wo_id = ? ORDER BY seq', wo.id);
    const index = ops.findIndex(o => o.id === op.id);
    const arrived = index === 0 ? wo.qty : ops[index - 1].good;
    const waiting = round3(arrived - op.good - op.scrap);
    if (good + scrap > waiting + EPS) {
      throw new BizError(`超過這道工序的可加工數量（目前 ${waiting}）`, `More than this operation has available (${waiting})`);
    }
    run(c.db, 'UPDATE wo_operations SET good = good + ?, scrap = scrap + ?, actual_min = actual_min + ? WHERE id = ?', good, scrap, minutes, op.id);
    run(c.db, "INSERT INTO quality_records (date, kind, ref, item_id, good, rejected, reason) VALUES (?,'IPQC',?,?,?,?,?)",
      c.today, wo.no, item.id, good, scrap, scrap ? input.reason : null);

    const finished = index === ops.length - 1 ? good : 0;
    if (finished) move(c, item.id, 'WO_RECEIPT', finished, wo.no);
    run(c.db, 'UPDATE work_orders SET good = good + ?, scrap = scrap + ? WHERE id = ?', finished, scrap, wo.id);
    const now = workOrder(c, wo.id);
    if (now.good + now.scrap >= now.qty - EPS) run(c.db, "UPDATE work_orders SET status = 'CLOSED', closed_date = ? WHERE id = ?", c.today, wo.id);
    audit(c, 'WO_REPORT', wo.no, `OP${op.seq} +${good}${scrap ? `, scrap ${scrap}` : ''}`);
  });
}

// ---------- Inventory ----------

/** Cycle count: post the difference between counted and book quantity. */
export function countStock(c: Ctx, itemId: unknown, counted: unknown) {
  return tx(c.db, () => {
    const item = itemById(c, itemId);
    const diff = round3(quantity(counted, item.uom, { zero: true }) - onHand(c, item.id));
    if (diff !== 0) {
      move(c, item.id, 'ADJUST', diff, 'COUNT');
      audit(c, 'STOCK_COUNT', item.sku, `${diff > 0 ? '+' : ''}${diff}`);
    }
    return { diff };
  });
}
