export type Row = Record<string, any>;

/** The small part of SQLite we use, so the same code runs on node:sqlite and in the browser. */
export interface DB {
  exec(sql: string): void;
  prepare(sql: string): {
    all(...params: any[]): Row[];
    get(...params: any[]): Row | undefined;
    run(...params: any[]): { lastInsertRowid: number | bigint };
  };
}

/** Raise this when SCHEMA changes, and add the step to MIGRATIONS so real data is kept. */
export const SCHEMA_VERSION = 3;
/** MIGRATIONS[n] fills in what is new since version n, after the old rows were copied into the new tables. */
export const MIGRATIONS: Record<number, string> = {
  2: `
    UPDATE items SET avg_cost = std_cost;
    UPDATE wo_materials SET per_unit = required / (SELECT qty FROM work_orders WHERE id = wo_id);
    UPDATE work_orders SET issued_for = qty WHERE good + scrap > 0 OR status = 'IN_PROGRESS'
      OR id IN (SELECT source_id FROM postings WHERE kind = 'ISSUE' AND reversed_on IS NULL);
    UPDATE postings SET price = (SELECT price FROM so_lines WHERE id = source_id) WHERE kind = 'SHIPMENT';
    UPDATE postings SET price = (SELECT price FROM po_lines WHERE id = source_id) WHERE kind = 'RECEIPT';
    INSERT OR IGNORE INTO reasons (name, name_en) SELECT DISTINCT reason, reason FROM postings WHERE reason IS NOT NULL;`,
};

const SCHEMA = `
PRAGMA user_version = ${SCHEMA_VERSION};
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Days off besides weekends
CREATE TABLE holidays (date TEXT PRIMARY KEY, name TEXT NOT NULL);
-- Why something was rejected or scrapped
CREATE TABLE reasons (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, name_en TEXT NOT NULL);
INSERT INTO reasons (name, name_en) VALUES ('外觀不良','Cosmetic defect'), ('尺寸不符','Wrong size'), ('材料瑕疵','Material defect'), ('加工失誤','Workmanship'), ('其他','Other');
CREATE TABLE partners (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('CUSTOMER','SUPPLIER')),
  code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, name_en TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', tax_id TEXT NOT NULL DEFAULT ''
);
CREATE TABLE items (
  id INTEGER PRIMARY KEY, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, name_en TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('FG','SA','RM')),   -- finished good / sub-assembly / raw material
  uom TEXT NOT NULL DEFAULT 'PCS',
  whole INTEGER NOT NULL DEFAULT 1,                       -- 1 = only whole quantities
  lead_time INTEGER NOT NULL CHECK (lead_time >= 0),      -- workdays
  safety_stock REAL NOT NULL DEFAULT 0 CHECK (safety_stock >= 0),
  lot_min REAL NOT NULL DEFAULT 1 CHECK (lot_min >= 0),
  lot_multiple REAL NOT NULL DEFAULT 1 CHECK (lot_multiple >= 0),
  cost_lot REAL NOT NULL DEFAULT 0 CHECK (cost_lot >= 0), -- usual batch, to spread setup time in the standard cost; 0 = use lot_min
  std_material REAL NOT NULL DEFAULT 0, std_labor REAL NOT NULL DEFAULT 0,
  std_cost REAL NOT NULL DEFAULT 0 CHECK (std_cost >= 0),
  avg_cost REAL NOT NULL DEFAULT 0,                       -- purchased items: moving average of what was really paid
  price REAL NOT NULL DEFAULT 0,
  supplier_id INTEGER REFERENCES partners(id)
);
CREATE TABLE bom_lines (
  parent_id INTEGER NOT NULL REFERENCES items(id), component_id INTEGER NOT NULL REFERENCES items(id),
  qty REAL NOT NULL CHECK (qty > 0), scrap_pct REAL NOT NULL DEFAULT 0 CHECK (scrap_pct >= 0),
  PRIMARY KEY (parent_id, component_id), CHECK (parent_id <> component_id)
);
CREATE TABLE work_centers (
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, name_en TEXT NOT NULL,
  hours_per_day REAL NOT NULL, rate REAL NOT NULL            -- labor + overhead per hour
);
CREATE TABLE routings (
  item_id INTEGER NOT NULL REFERENCES items(id), seq INTEGER NOT NULL,
  work_center_id INTEGER NOT NULL REFERENCES work_centers(id),
  name TEXT NOT NULL, name_en TEXT NOT NULL,
  setup_min REAL NOT NULL, run_min REAL NOT NULL, PRIMARY KEY (item_id, seq)
);
CREATE TABLE sales_orders (
  id INTEGER PRIMARY KEY, no TEXT NOT NULL UNIQUE, customer_id INTEGER NOT NULL REFERENCES partners(id),
  order_date TEXT NOT NULL, customer_ref TEXT NOT NULL DEFAULT ''
);
CREATE TABLE so_lines (
  id INTEGER PRIMARY KEY, so_id INTEGER NOT NULL REFERENCES sales_orders(id),
  ref TEXT NOT NULL UNIQUE,                                -- order number, plus the line number if there are several
  item_id INTEGER NOT NULL REFERENCES items(id), qty REAL NOT NULL CHECK (qty > 0), price REAL NOT NULL CHECK (price >= 0),
  shipped REAL NOT NULL DEFAULT 0, returned REAL NOT NULL DEFAULT 0, due_date TEXT NOT NULL, closed_date TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED','CANCELLED')),
  CHECK (shipped >= 0 AND shipped <= qty AND returned >= 0 AND returned <= shipped)
);
CREATE TABLE purchase_orders (
  id INTEGER PRIMARY KEY, no TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL REFERENCES partners(id),
  order_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED'))
);
CREATE TABLE po_lines (
  id INTEGER PRIMARY KEY, po_id INTEGER NOT NULL REFERENCES purchase_orders(id),
  item_id INTEGER NOT NULL REFERENCES items(id), qty REAL NOT NULL CHECK (qty > 0), price REAL NOT NULL,
  received REAL NOT NULL DEFAULT 0, rejected REAL NOT NULL DEFAULT 0, due_date TEXT NOT NULL,
  closed INTEGER NOT NULL DEFAULT 0,                       -- 1 = the rest will not be delivered
  CHECK (received >= 0)                                    -- may exceed qty when the supplier sent more
);
CREATE TABLE work_orders (
  id INTEGER PRIMARY KEY, no TEXT NOT NULL UNIQUE, item_id INTEGER NOT NULL REFERENCES items(id),
  qty REAL NOT NULL CHECK (qty > 0), good REAL NOT NULL DEFAULT 0, scrap REAL NOT NULL DEFAULT 0,
  issued_for REAL NOT NULL DEFAULT 0,                      -- how many units have their material issued
  start_date TEXT NOT NULL, due_date TEXT NOT NULL, closed_date TEXT, pegs TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED','RELEASED','IN_PROGRESS','CLOSED','CANCELLED')),
  CHECK (good + scrap <= qty AND issued_for >= 0 AND issued_for <= qty)
);
-- Copied from the BOM / routing when the work order is created, so later master-data edits don't rewrite history.
CREATE TABLE wo_materials (
  wo_id INTEGER NOT NULL REFERENCES work_orders(id), item_id INTEGER NOT NULL REFERENCES items(id),
  per_unit REAL NOT NULL DEFAULT 0, required REAL NOT NULL, issued REAL NOT NULL DEFAULT 0, PRIMARY KEY (wo_id, item_id)
);
CREATE TABLE wo_operations (
  id INTEGER PRIMARY KEY, wo_id INTEGER NOT NULL REFERENCES work_orders(id), seq INTEGER NOT NULL,
  work_center_id INTEGER NOT NULL REFERENCES work_centers(id), name TEXT NOT NULL, name_en TEXT NOT NULL,
  setup_min REAL NOT NULL, run_min REAL NOT NULL, rate REAL NOT NULL,
  good REAL NOT NULL DEFAULT 0, scrap REAL NOT NULL DEFAULT 0, actual_min REAL NOT NULL DEFAULT 0,
  UNIQUE (wo_id, seq)
);
-- One row per receipt, issue, production report or shipment. Mistakes are reversed, never deleted.
CREATE TABLE postings (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('RECEIPT','ISSUE','REPORT','SHIPMENT','RETURN')),
  ref TEXT NOT NULL, source_id INTEGER NOT NULL,           -- po_lines / work_orders / wo_operations / so_lines
  item_id INTEGER NOT NULL REFERENCES items(id),
  good REAL NOT NULL, rejected REAL NOT NULL DEFAULT 0, minutes REAL NOT NULL DEFAULT 0,
  price REAL NOT NULL DEFAULT 0,                           -- unit price at that moment, for receipts, shipments and returns
  reopened INTEGER NOT NULL DEFAULT 0,                     -- returns: 1 = send a replacement, 0 = refund
  reason TEXT, reversed_on TEXT
);
-- The stock ledger. Quantity on hand is never stored; it is always the sum of these rows.
CREATE TABLE stock_moves (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, item_id INTEGER NOT NULL REFERENCES items(id),
  type TEXT NOT NULL CHECK (type IN ('OPENING','PO_RECEIPT','WO_ISSUE','WO_RECEIPT','SHIPMENT','RETURN','ADJUST')),
  qty REAL NOT NULL CHECK (qty <> 0), unit_cost REAL NOT NULL, ref TEXT NOT NULL,
  posting_id INTEGER REFERENCES postings(id), note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX stock_moves_item ON stock_moves(item_id);
CREATE TRIGGER stock_moves_no_update BEFORE UPDATE ON stock_moves
  BEGIN SELECT RAISE(ABORT, 'stock ledger is append-only'); END;
CREATE TRIGGER stock_moves_no_delete BEFORE DELETE ON stock_moves
  BEGIN SELECT RAISE(ABORT, 'stock ledger is append-only'); END;
CREATE VIEW on_hand AS
  SELECT i.id AS item_id, ROUND(COALESCE(SUM(m.qty), 0), 3) AS qty
  FROM items i LEFT JOIN stock_moves m ON m.item_id = i.id GROUP BY i.id;
CREATE VIEW open_po_lines AS
  SELECT l.*, p.no, p.supplier_id, ROUND(l.qty - l.received, 3) AS open_qty
  FROM po_lines l JOIN purchase_orders p ON p.id = l.po_id WHERE l.received < l.qty AND l.closed = 0;
CREATE VIEW open_work_orders AS SELECT * FROM work_orders WHERE status NOT IN ('CLOSED','CANCELLED');
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, action TEXT NOT NULL, ref TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
);
CREATE TABLE mrp_runs (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, audit_id INTEGER NOT NULL, messages TEXT NOT NULL, records TEXT NOT NULL
);
CREATE TABLE planned_orders (
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES mrp_runs(id), item_id INTEGER NOT NULL REFERENCES items(id),
  kind TEXT NOT NULL CHECK (kind IN ('MAKE','BUY')), qty REAL NOT NULL, release_date TEXT NOT NULL, due_date TEXT NOT NULL,
  late INTEGER NOT NULL, pegs TEXT NOT NULL, roots TEXT NOT NULL, firmed_as TEXT
);
`;

export function ensureSchema(db: DB) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'items'").get()) db.exec(SCHEMA);
}

export const schemaVersion = (db: DB): number => db.prepare('PRAGMA user_version').get()!.user_version;

/**
 * Move all rows into freshly created tables of the current version. All or nothing.
 * Copying is simpler and safer than altering tables one by one, because constraints and triggers can change too.
 */
export function upgradeSchema(db: DB) {
  const from = schemaVersion(db);
  db.exec('PRAGMA foreign_keys = OFF'); // has no effect inside a transaction, so it comes first
  try {
    tx(db, () => {
      const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name as string);
      const saved = names.map(name => ({ name, rows: db.prepare(`SELECT * FROM "${name}"`).all() }));
      dropAll(db);
      db.exec(SCHEMA);
      for (const { name, rows } of saved) {
        const columns = db.prepare(`PRAGMA table_info("${name}")`).all().map(r => r.name as string).filter(col => rows[0] && col in rows[0]);
        if (!columns.length) continue;
        db.exec(`DELETE FROM "${name}"`);
        const insert = db.prepare(`INSERT INTO "${name}" (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
        for (const r of rows) insert.run(...columns.map(col => r[col]));
      }
      for (let v = from; v < SCHEMA_VERSION; v++) db.exec(MIGRATIONS[v]);
      if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('資料升級後不一致，已還原成升級前的狀態');
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

export function resetSchema(db: DB) {
  db.exec('PRAGMA foreign_keys = OFF');
  dropAll(db);
  db.exec(SCHEMA);
  db.exec('PRAGMA foreign_keys = ON');
}

function dropAll(db: DB) {
  const objects = db.prepare(
    "SELECT type, name FROM sqlite_master WHERE type IN ('view','table') AND name NOT LIKE 'sqlite_%' ORDER BY type DESC",
  ).all();
  for (const o of objects) db.exec(`DROP ${o.type} "${o.name}"`);
}

/** All-or-nothing. Uses a savepoint, so business functions can safely call each other. */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec('SAVEPOINT biz');
  try {
    const out = fn();
    db.exec('RELEASE biz');
    return out;
  } catch (e) {
    db.exec('ROLLBACK TO biz; RELEASE biz');
    throw e;
  }
}

export const all = (db: DB, sql: string, ...p: any[]) => db.prepare(sql).all(...p);
export const get = (db: DB, sql: string, ...p: any[]) => db.prepare(sql).get(...p);
export const run = (db: DB, sql: string, ...p: any[]) => Number(db.prepare(sql).run(...p).lastInsertRowid);
