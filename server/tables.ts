/** Spreadsheet import and export. The same column names are used both ways, so an export can be edited and re-imported. */
import { all, get, tx, type Row } from './db.ts';
import * as s from './services.ts';

export function toCsv(headers: string[], rows: unknown[][]): string {
  const cell = (v: unknown) => {
    const t = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t;
  };
  return [headers, ...rows].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (quoted) throw new s.BizError('CSV 格式錯誤：引號沒有關閉', 'Malformed CSV: unclosed quote');
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.map(r => r.map(c => c.trim())).filter(r => r.some(Boolean));
}

const TYPES: Record<string, string> = { FG: '成品', SA: '半成品', RM: '採購件' };
const KINDS: Record<string, string> = { CUSTOMER: '客戶', SUPPLIER: '供應商' };
const code = (map: Record<string, string>, v: string, label: string) => {
  const hit = Object.entries(map).find(([k, zh]) => k === v.toUpperCase() || zh === v);
  if (!hit) throw new s.BizError(`${label}必須是：${Object.values(map).join('、')}`, `${label} must be one of: ${Object.keys(map).join(', ')}`);
  return hit[0];
};
const number = (v: string, label: string, fallback = 0) => {
  if (v === '') return fallback;
  const n = Number(v.replaceAll(',', ''));
  if (!Number.isFinite(n)) throw new s.BizError(`${label}「${v}」不是數字`, `${label} "${v}" is not a number`);
  return n;
};
const find = (c: s.Ctx, table: 'items' | 'partners' | 'work_centers', key: string, value: string) => {
  const row = get(c.db, `SELECT * FROM ${table} WHERE ${key} = ?`, value);
  if (!row) throw new s.BizError(`找不到「${value}」，請先建立或匯入`, `"${value}" does not exist yet`);
  return row;
};

type Cells = Record<string, string>;
interface Table {
  headers: string[];
  /** Columns that older files do not have. Missing ones leave the saved value alone. */
  optional?: string[];
  rows: (c: s.Ctx) => unknown[][];
  /** Save one line. */
  save?: (c: s.Ctx, r: Cells) => void;
  /** Or save all lines that share the first column together (a whole BOM or routing is replaced). */
  saveGroup?: (c: s.Ctx, key: string, rows: Cells[]) => void;
}
const values = (rows: Row[]) => rows.map(r => Object.values(r));

export const TABLES: Record<string, Table> = {
  partners: {
    headers: ['類別', '代碼', '名稱', '統一編號', '電話', '地址'], optional: ['統一編號', '電話', '地址'],
    rows: c => all(c.db, 'SELECT * FROM partners ORDER BY kind, code').map(p => [KINDS[p.kind], p.code, p.name, p.tax_id, p.phone, p.address]),
    save: (c, r) => {
      const old = get(c.db, 'SELECT id FROM partners WHERE code = ?', r['代碼']);
      s.savePartner(c, old?.id ?? null, { kind: code(KINDS, r['類別'], '類別'), code: r['代碼'], name: r['名稱'], tax_id: r['統一編號'], phone: r['電話'], address: r['地址'] });
    },
  },
  work_centers: {
    headers: ['代碼', '名稱', '每日工時', '每小時費率'],
    rows: c => values(all(c.db, 'SELECT code, name, hours_per_day, rate FROM work_centers ORDER BY code')),
    save: (c, r) => {
      const old = get(c.db, 'SELECT id FROM work_centers WHERE code = ?', r['代碼']);
      s.saveWorkCenter(c, old?.id ?? null, { code: r['代碼'], name: r['名稱'], hours_per_day: number(r['每日工時'], '每日工時', 8), rate: number(r['每小時費率'], '每小時費率') });
    },
  },
  items: {
    headers: ['料號', '品名', '類型', '單位', '只能整數', '前置天數', '安全庫存', '最小批量', '批量倍數', '標準單價', '售價', '供應商代碼', '平常一次做的數量'], optional: ['平常一次做的數量'],
    rows: c => all(c.db, 'SELECT i.*, p.code FROM items i LEFT JOIN partners p ON p.id = i.supplier_id ORDER BY i.type, i.sku')
      .map(i => [i.sku, i.name, TYPES[i.type], i.uom, i.whole ? '是' : '否', i.lead_time, i.safety_stock, i.lot_min, i.lot_multiple, i.std_cost, i.price, i.code, i.cost_lot]),
    save: (c, r) => {
      const type = code(TYPES, r['類型'], '類型');
      const input: Row = {
        sku: r['料號'], name: r['品名'], uom: r['單位'] || 'PCS', whole: !['否', '0', 'N', 'NO'].includes(r['只能整數'].toUpperCase()),
        lead_time: number(r['前置天數'], '前置天數', 1), safety_stock: number(r['安全庫存'], '安全庫存'),
        lot_min: number(r['最小批量'], '最小批量'), lot_multiple: number(r['批量倍數'], '批量倍數'), price: number(r['售價'], '售價'),
        supplier_id: r['供應商代碼'] ? find(c, 'partners', 'code', r['供應商代碼']).id : null,
        ...(r['平常一次做的數量'] === undefined ? {} : { cost_lot: number(r['平常一次做的數量'], '平常一次做的數量') }),
        ...(type === 'RM' ? { std_cost: number(r['標準單價'], '標準單價') } : {}), // cost of made items is always rolled up
      };
      const old = get(c.db, 'SELECT * FROM items WHERE sku = ?', r['料號']);
      if (old && old.type !== type) throw new s.BizError('已存在的料件不能改類型', 'The type of an existing item cannot change');
      if (old) s.updateItem(c, old.id, input); else s.createItem(c, { ...input, type });
    },
  },
  bom: {
    headers: ['母件料號', '子件料號', '單位用量', '損耗率%'],
    rows: c => values(all(c.db, 'SELECT p.sku AS a, i.sku AS b, l.qty, l.scrap_pct FROM bom_lines l JOIN items p ON p.id = l.parent_id JOIN items i ON i.id = l.component_id ORDER BY p.sku, i.sku')),
    saveGroup: (c, key, rows) => s.saveBom(c, find(c, 'items', 'sku', key).id,
      rows.map(r => ({ component_id: find(c, 'items', 'sku', r['子件料號']).id, qty: number(r['單位用量'], '單位用量'), scrap_pct: number(r['損耗率%'], '損耗率') }))),
  },
  routing: {
    headers: ['料號', '工序', '工作站代碼', '工序名稱', '準備分鐘', '單件分鐘'],
    rows: c => values(all(c.db, 'SELECT i.sku, r.seq, w.code, r.name, r.setup_min, r.run_min FROM routings r JOIN items i ON i.id = r.item_id JOIN work_centers w ON w.id = r.work_center_id ORDER BY i.sku, r.seq')),
    saveGroup: (c, key, rows) => s.saveRouting(c, find(c, 'items', 'sku', key).id,
      [...rows].sort((a, b) => number(a['工序'], '工序') - number(b['工序'], '工序'))
        .map(r => ({ work_center_id: find(c, 'work_centers', 'code', r['工作站代碼']).id, name: r['工序名稱'], setup_min: number(r['準備分鐘'], '準備分鐘'), run_min: number(r['單件分鐘'], '單件分鐘') }))),
  },
  stock: {
    headers: ['料號', '數量', '原因'], optional: ['原因'],
    rows: c => values(all(c.db, "SELECT i.sku, h.qty, '' AS reason FROM items i JOIN on_hand h ON h.item_id = i.id ORDER BY i.sku")),
    save: (c, r) => {
      if (r['數量'] === '') throw new s.BizError('數量不能空白', 'Quantity is required');
      s.countStock(c, find(c, 'items', 'sku', r['料號']).id, number(r['數量'], '數量'), r['原因']);
    },
  },
  holidays: {
    headers: ['日期', '名稱'],
    rows: c => values(all(c.db, 'SELECT date, name FROM holidays ORDER BY date')),
    // Excel likes to turn 2027-01-01 into 2027/1/1.
    save: (c, r) => s.addHolidays(c, { date: r['日期'].replaceAll('/', '-').replace(/-(\d)(?=-|$)/g, '-0$1'), name: r['名稱'] }),
  },
  // Export only
  sales: {
    headers: ['訂單', '客戶', '料號', '品名', '數量', '已出貨', '已退貨', '單價', '接單日', '交期', '狀態', '結案日'],
    rows: c => values(all(c.db, `SELECT l.ref, p.name AS customer, i.sku, i.name, l.qty, l.shipped, l.returned, l.price, o.order_date, l.due_date, l.status, l.closed_date
      FROM so_lines l JOIN sales_orders o ON o.id = l.so_id JOIN partners p ON p.id = o.customer_id JOIN items i ON i.id = l.item_id ORDER BY l.id`)),
  },
  purchases: {
    headers: ['採購單', '供應商', '料號', '品名', '數量', '已收', '退貨', '單價', '下單日', '交期'],
    rows: c => values(all(c.db, `SELECT o.no, p.name AS supplier, i.sku, i.name, l.qty, l.received, l.rejected, l.price, o.order_date, l.due_date
      FROM po_lines l JOIN purchase_orders o ON o.id = l.po_id JOIN partners p ON p.id = o.supplier_id JOIN items i ON i.id = l.item_id ORDER BY l.id`)),
  },
  production: {
    headers: ['工單', '料號', '品名', '數量', '良品', '報廢', '開工', '完工', '狀態', '結案日'],
    rows: c => values(all(c.db, 'SELECT w.no, i.sku, i.name, w.qty, w.good, w.scrap, w.start_date, w.due_date, w.status, w.closed_date FROM work_orders w JOIN items i ON i.id = w.item_id ORDER BY w.id')),
  },
  ledger: {
    headers: ['日期', '料號', '品名', '異動', '單據', '數量', '單位成本', '備註'],
    rows: c => values(all(c.db, 'SELECT m.date, i.sku, i.name, m.type, m.ref, m.qty, m.unit_cost, m.note FROM stock_moves m JOIN items i ON i.id = m.item_id ORDER BY m.id')),
  },
};

const table = (name: string) => {
  const t = Object.hasOwn(TABLES, name) ? TABLES[name] : undefined;
  if (!t) throw new s.BizError('沒有這個表格', 'No such table', 404);
  return t;
};
export const exportTable = (c: s.Ctx, name: string) => { const t = table(name); return { csv: toCsv(t.headers, t.rows(c)) }; };

/** All or nothing: one bad line and nothing is imported. Errors name the line as Excel shows it. */
export function importTable(c: s.Ctx, name: string, csv: unknown) {
  const t = table(name);
  if (!t.save && !t.saveGroup) throw new s.BizError('這個表格只能匯出', 'This table is export only');
  if (typeof csv !== 'string') throw new s.BizError('沒有收到檔案內容', 'No file content');
  const [head, ...body] = parseCsv(csv);
  const missing = t.headers.filter(h => !head?.includes(h) && !t.optional?.includes(h));
  if (missing.length) throw new s.BizError(`缺少欄位：${missing.join('、')}。請用匯出的檔案當範本`, `Missing columns: ${missing.join(', ')}. Use an exported file as the template`);
  if (!body.length) throw new s.BizError('檔案裡沒有資料', 'The file has no rows');
  const rows = body.map(r => Object.fromEntries(t.headers.filter(h => head.includes(h)).map(h => [h, r[head.indexOf(h)] ?? ''])) as Cells);
  const at = (line: number, fn: () => void) => {
    try { fn(); } catch (e) {
      if (e instanceof s.BizError) throw new s.BizError(`第 ${line} 列：${e.zh}`, `Line ${line}: ${e.message}`);
      throw e;
    }
  };
  return tx(c.db, () => {
    if (t.save) rows.forEach((r, i) => at(i + 2, () => t.save!(c, r)));
    else {
      const key = t.headers[0];
      for (const k of new Set(rows.map(r => r[key]))) {
        at(rows.findIndex(r => r[key] === k) + 2, () => t.saveGroup!(c, k, rows.filter(r => r[key] === k)));
      }
    }
    return { count: rows.length };
  });
}
