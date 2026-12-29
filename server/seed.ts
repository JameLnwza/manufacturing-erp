/**
 * Demo factory: a fictional bicycle maker.
 * History is not faked with INSERTs. We replay ~10 weeks of factory days through the same
 * business functions the UI uses, so every number on screen can be traced to a transaction.
 */
import { all, get, resetSchema, run, tx, type DB } from './db.ts';
import { addDays, addWorkdays, isWorkday } from './dates.ts';
import * as s from './services.ts';

type ItemSeed = [sku: string, zh: string, en: string, type: string, uom: string, lead: number, safety: number, min: number, mult: number, cost: number, price: number, supplier: string | null];

const PARTNERS = [
  ['C01', '城市輪業', 'City Wheels', 'CUSTOMER'], ['C02', '河岸單車', 'Riverside Bikes', 'CUSTOMER'],
  ['C03', '北歐通勤', 'Nordic Commute', 'CUSTOMER'], ['S01', '範例金屬', 'Sample Metals', 'SUPPLIER'],
  ['S02', '範例輪件', 'Sample Wheel Parts', 'SUPPLIER'], ['S03', '範例零組件', 'Sample Components', 'SUPPLIER'],
  ['S04', '範例包材', 'Sample Packaging', 'SUPPLIER'],
];
const ITEMS: ItemSeed[] = [
  ['BK-CITY', '城市通勤車 700C', 'City commuter bike 700C', 'FG', 'PCS', 3, 6, 10, 5, 0, 13800, null],
  ['BK-FOLD', '摺疊車 20 吋', 'Folding bike 20"', 'FG', 'PCS', 3, 4, 10, 5, 0, 16800, null],
  ['FR-CITY', '通勤車架總成', 'City frame assembly', 'SA', 'PCS', 4, 4, 10, 5, 0, 0, null],
  ['FR-FOLD', '摺疊車架總成', 'Folding frame assembly', 'SA', 'PCS', 5, 4, 10, 5, 0, 0, null],
  ['WS-700', '輪組 700C（前後）', 'Wheelset 700C', 'SA', 'PCS', 2, 6, 10, 5, 0, 0, null],
  ['WS-20', '輪組 20 吋（前後）', 'Wheelset 20"', 'SA', 'PCS', 2, 4, 10, 5, 0, 0, null],
  ['AL-TUBE', '6061 鋁管', '6061 aluminium tube', 'RM', 'M', 8, 40, 100, 50, 165, 0, 'S01'],
  ['PAINT', '粉體塗料', 'Powder coating', 'RM', 'KG', 5, 5, 10, 5, 320, 0, 'S01'],
  ['HINGE', '摺疊關節', 'Folding hinge', 'RM', 'PCS', 10, 10, 20, 10, 680, 0, 'S01'],
  ['RIM-700', '輪圈 700C', 'Rim 700C', 'RM', 'PCS', 7, 20, 40, 20, 290, 0, 'S02'],
  ['RIM-20', '輪圈 20 吋', 'Rim 20"', 'RM', 'PCS', 7, 16, 40, 20, 240, 0, 'S02'],
  ['HUB-SET', '花鼓組（前後）', 'Hub set', 'RM', 'PCS', 10, 12, 20, 10, 560, 0, 'S02'],
  ['SPOKE', '不鏽鋼輻條', 'Stainless spoke', 'RM', 'PCS', 5, 500, 1000, 500, 3.5, 0, 'S02'],
  ['TIRE-700', '外胎 700C', 'Tire 700C', 'RM', 'PCS', 5, 20, 40, 20, 260, 0, 'S02'],
  ['TIRE-20', '外胎 20 吋', 'Tire 20"', 'RM', 'PCS', 5, 16, 40, 20, 220, 0, 'S02'],
  ['FORK', '前叉', 'Front fork', 'RM', 'PCS', 8, 12, 20, 10, 620, 0, 'S03'],
  ['DRIVE', '傳動套件', 'Drivetrain kit', 'RM', 'PCS', 12, 12, 20, 10, 1850, 0, 'S03'],
  ['BRAKE', '碟煞組', 'Disc brake set', 'RM', 'PCS', 10, 12, 20, 10, 980, 0, 'S03'],
  ['COCKPIT', '把手座墊組', 'Bar and saddle kit', 'RM', 'PCS', 7, 12, 20, 10, 740, 0, 'S03'],
  ['CARTON', '出貨紙箱', 'Shipping carton', 'RM', 'PCS', 3, 15, 50, 50, 95, 0, 'S04'],
];
const BOM: Record<string, [string, number, number][]> = {
  'BK-CITY': [['FR-CITY', 1, 0], ['WS-700', 1, 0], ['FORK', 1, 0], ['DRIVE', 1, 0], ['BRAKE', 1, 0], ['COCKPIT', 1, 0], ['CARTON', 1, 2]],
  'BK-FOLD': [['FR-FOLD', 1, 0], ['WS-20', 1, 0], ['FORK', 1, 0], ['DRIVE', 1, 0], ['BRAKE', 1, 0], ['COCKPIT', 1, 0], ['CARTON', 1, 2]],
  'FR-CITY': [['AL-TUBE', 4.2, 5], ['PAINT', 0.25, 4]],
  'FR-FOLD': [['AL-TUBE', 3.6, 6], ['HINGE', 1, 0], ['PAINT', 0.22, 4]],
  'WS-700': [['RIM-700', 2, 0], ['HUB-SET', 1, 0], ['SPOKE', 56, 2], ['TIRE-700', 2, 0]],
  'WS-20': [['RIM-20', 2, 0], ['HUB-SET', 1, 0], ['SPOKE', 40, 2], ['TIRE-20', 2, 0]],
};
const CENTERS = [
  ['WELD', '焊接站', 'Welding', 16, 520], ['COAT', '塗裝站', 'Coating', 8, 460], ['WHEEL', '編輪站', 'Wheel building', 12, 380],
  ['ASSY', '組裝線', 'Assembly line', 16, 400], ['TEST', '檢驗包裝', 'Test and pack', 8, 360],
];
const ROUTING: Record<string, [string, string, string, number, number][]> = {
  'BK-CITY': [['ASSY', '整車組裝', 'Final assembly', 30, 48], ['TEST', '檢驗與裝箱', 'Test and pack', 10, 14]],
  'BK-FOLD': [['ASSY', '整車組裝', 'Final assembly', 30, 56], ['TEST', '檢驗與裝箱', 'Test and pack', 10, 16]],
  'FR-CITY': [['WELD', '切管焊接', 'Cut and weld', 45, 42], ['COAT', '粉體塗裝', 'Powder coat', 40, 12]],
  'FR-FOLD': [['WELD', '切管焊接', 'Cut and weld', 60, 58], ['COAT', '粉體塗裝', 'Powder coat', 40, 12]],
  'WS-700': [['WHEEL', '編輪校正', 'Lace and true', 15, 30]],
  'WS-20': [['WHEEL', '編輪校正', 'Lace and true', 15, 26]],
};
const OPENING: Record<string, number> = {
  'BK-CITY': 22, 'BK-FOLD': 16, 'FR-CITY': 14, 'FR-FOLD': 14, 'WS-700': 16, 'WS-20': 14, 'AL-TUBE': 260, PAINT: 25, HINGE: 40,
  'RIM-700': 80, 'RIM-20': 80, 'HUB-SET': 60, SPOKE: 4000, 'TIRE-700': 80, 'TIRE-20': 80, FORK: 60, DRIVE: 60, BRAKE: 60, COCKPIT: 60, CARTON: 100,
};
const REASONS = [
  ['焊道氣孔', 'Weld porosity'], ['尺寸超差', 'Out of tolerance'], ['塗膜刮傷', 'Coating scratch'], ['偏擺超差', 'Wheel run-out'],
  ['裝配損傷', 'Assembly damage'], ['煞車異音', 'Brake noise'], ['來料外觀不良', 'Incoming cosmetic defect'], ['其他', 'Other'],
];
const DEFECTS: Record<string, string[]> = {
  WELD: ['焊道氣孔', '焊道氣孔', '尺寸超差'], COAT: ['塗膜刮傷'], WHEEL: ['偏擺超差'], ASSY: ['裝配損傷'], TEST: ['煞車異音'],
};

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedMasterData(c: s.Ctx) {
  const { db } = c;
  const partner = new Map(PARTNERS.map(([code, zh, en, kind]) =>
    [code, run(db, 'INSERT INTO partners (code, name, name_en, kind) VALUES (?,?,?,?)', code, zh, en, kind)]));
  const item = new Map(ITEMS.map(i => [i[0], run(db,
    `INSERT INTO items (sku, name, name_en, type, uom, lead_time, safety_stock, lot_min, lot_multiple, std_cost, price, whole, supplier_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, ...i.slice(0, 11), i[4] === 'PCS' ? 1 : 0, i[11] ? partner.get(i[11])! : null)]));
  const center = new Map(CENTERS.map(w => [w[0], run(db, 'INSERT INTO work_centers (code, name, name_en, hours_per_day, rate) VALUES (?,?,?,?,?)', ...w)]));
  for (const [parent, lines] of Object.entries(BOM)) {
    for (const [sku, qty, scrap] of lines) run(db, 'INSERT INTO bom_lines VALUES (?,?,?,?)', item.get(parent)!, item.get(sku)!, qty, scrap);
  }
  for (const [sku, ops] of Object.entries(ROUTING)) {
    ops.forEach(([wc, zh, en, setup, each], i) =>
      run(db, 'INSERT INTO routings VALUES (?,?,?,?,?,?,?)', item.get(sku)!, (i + 1) * 10, center.get(wc)!, zh, en, setup, each));
  }
  s.rollUpCosts(c);
  run(db, 'UPDATE items SET avg_cost = std_cost');
  run(db, 'DELETE FROM reasons');
  for (const r of REASONS) run(db, 'INSERT INTO reasons (name, name_en) VALUES (?,?)', ...r);
  for (const [sku, qty] of Object.entries(OPENING)) {
    const id = item.get(sku)!;
    run(db, "INSERT INTO stock_moves (date, item_id, type, qty, unit_cost, ref) SELECT ?, id, 'OPENING', ?, std_cost, 'OPENING' FROM items WHERE id = ?", c.today, qty, id);
  }
  return { item, partner };
}

export function resetDemo(db: DB, today: string) {
  resetSchema(db);
  tx(db, () => simulate(db, today));
}

function simulate(db: DB, today: string) {
  const rnd = random(20260);
  const c: s.Ctx = { db, today: addDays(today, -70) };
  const { item, partner } = seedMasterData(c);
  const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const newOrder = (qty: number, dueIn: number) => s.createSalesOrder(c, {
    customer_id: partner.get(pick(['C01', 'C02', 'C03'])),
    lines: [{ item_id: item.get(rnd() < 0.58 ? 'BK-CITY' : 'BK-FOLD'), qty, due_date: addWorkdays(c.today, dueIn) }],
  });

  for (let day = 0; c.today < today; c.today = addDays(c.today, 1)) {
    if (!isWorkday(c.today)) continue;
    // Customers order roughly every other day.
    if (day % 2 === 0) newOrder(5 + Math.floor(rnd() * 14), 9 + Math.floor(rnd() * 16));

    // Suppliers deliver on the due date, with the occasional delay or bad batch.
    for (const l of all(db, 'SELECT l.*, i.uom FROM po_lines l JOIN items i ON i.id = l.item_id WHERE received < qty AND closed = 0 AND due_date <= ?', c.today)) {
      if (rnd() < 0.35) continue;
      const open = l.qty - l.received;
      const bad = l.uom === 'PCS' && open < 500 && rnd() < 0.08 ? 1 + Math.floor(rnd() * 2) : 0;
      s.receivePoLine(c, l.id, open - bad, bad, bad ? '來料外觀不良' : '');
    }
    // Shop floor: move running jobs forward one operation, then start whatever has a full kit.
    for (const w of all(db, "SELECT * FROM work_orders WHERE status = 'IN_PROGRESS'")) {
      const ops = all(db, 'SELECT o.*, c.code FROM wo_operations o JOIN work_centers c ON c.id = o.work_center_id WHERE wo_id = ? ORDER BY seq', w.id);
      const i = ops.findIndex(o => o.good + o.scrap === 0);
      if (i < 0) continue;
      const qty = i === 0 ? w.qty : ops[i - 1].good;
      const scrap = rnd() < 0.2 ? 1 : 0;
      s.reportOperation(c, ops[i].id, {
        good: qty - scrap, scrap, reason: scrap ? pick(DEFECTS[ops[i].code]) : '',
        minutes: Math.round((ops[i].setup_min + ops[i].run_min * qty) * (0.92 + rnd() * 0.22)),
      });
    }
    for (const w of all(db, "SELECT * FROM work_orders WHERE status IN ('PLANNED','RELEASED') AND start_date <= ? ORDER BY due_date", c.today)) {
      if (w.status === 'PLANNED') s.releaseWorkOrder(c, w.id);
      if (!s.shortages(c, w.id).length) s.issueMaterials(c, w.id);
    }
    // Ship when stock covers the whole order, starting two days before it is due.
    for (const o of all(db, "SELECT * FROM so_lines WHERE status = 'OPEN' AND due_date <= ? ORDER BY due_date", addWorkdays(c.today, 2))) {
      if (s.onHand(c, o.item_id) >= o.qty) s.shipSalesOrder(c, o.id, o.qty);
    }
    // The planner runs MRP twice a week and firms what must start within a week.
    if (day % 3 === 0) {
      const runId = s.executeMrp(c);
      const ids = all(db, 'SELECT id FROM planned_orders WHERE run_id = ? AND release_date <= ?', runId, addWorkdays(c.today, 4)).map(r => r.id);
      if (ids.length) s.firmPlannedOrders(c, ids);
    }
    day++;
  }
  // New orders since the last MRP run: this is where the user takes over.
  newOrder(12, 16);
  newOrder(8, 20);
  newOrder(15, 5); // a rush order, shorter than the full lead time
}

export const isEmpty = (db: DB) => !get(db, 'SELECT 1 FROM items LIMIT 1');
