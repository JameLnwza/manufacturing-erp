-- A small factory saved by version 2 of the program. Used to test that real data survives an upgrade.
PRAGMA foreign_keys = OFF;
PRAGMA user_version = 2;
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE partners (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('CUSTOMER','SUPPLIER')),
  code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, name_en TEXT NOT NULL
);
INSERT INTO partners (id,kind,code,name,name_en) VALUES (1, 'SUPPLIER', 'S1', '木材行', '木材行');
INSERT INTO partners (id,kind,code,name,name_en) VALUES (2, 'CUSTOMER', 'C1', '咖啡店', '咖啡店');
CREATE TABLE items (
  id INTEGER PRIMARY KEY, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, name_en TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('FG','SA','RM')),   -- finished good / sub-assembly / raw material
  uom TEXT NOT NULL DEFAULT 'PCS',
  whole INTEGER NOT NULL DEFAULT 1,                       -- 1 = only whole quantities
  lead_time INTEGER NOT NULL CHECK (lead_time >= 0),      -- workdays
  safety_stock REAL NOT NULL DEFAULT 0 CHECK (safety_stock >= 0),
  lot_min REAL NOT NULL DEFAULT 1 CHECK (lot_min >= 0),
  lot_multiple REAL NOT NULL DEFAULT 1 CHECK (lot_multiple >= 0),
  std_material REAL NOT NULL DEFAULT 0, std_labor REAL NOT NULL DEFAULT 0,
  std_cost REAL NOT NULL DEFAULT 0 CHECK (std_cost >= 0),
  price REAL NOT NULL DEFAULT 0,
  supplier_id INTEGER REFERENCES partners(id)
);
INSERT INTO items (id,sku,name,name_en,type,uom,whole,lead_time,safety_stock,lot_min,lot_multiple,std_material,std_labor,std_cost,price,supplier_id) VALUES (1, 'TOP', '桌面', '桌面', 'RM', 'PCS', 1, 3, 0, 1, 1, 0, 0, 500, 0, 1);
INSERT INTO items (id,sku,name,name_en,type,uom,whole,lead_time,safety_stock,lot_min,lot_multiple,std_material,std_labor,std_cost,price,supplier_id) VALUES (2, 'TABLE', '餐桌', '餐桌', 'FG', 'PCS', 1, 2, 0, 1, 1, 500, 450, 950, 3000, NULL);
CREATE TABLE bom_lines (
  parent_id INTEGER NOT NULL REFERENCES items(id), component_id INTEGER NOT NULL REFERENCES items(id),
  qty REAL NOT NULL CHECK (qty > 0), scrap_pct REAL NOT NULL DEFAULT 0 CHECK (scrap_pct >= 0),
  PRIMARY KEY (parent_id, component_id), CHECK (parent_id <> component_id)
);
INSERT INTO bom_lines (parent_id,component_id,qty,scrap_pct) VALUES (2, 1, 1, 0);
CREATE TABLE work_centers (
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, name_en TEXT NOT NULL,
  hours_per_day REAL NOT NULL, rate REAL NOT NULL            -- labor + overhead per hour
);
INSERT INTO work_centers (id,code,name,name_en,hours_per_day,rate) VALUES (1, 'BENCH', '工作桌', '工作桌', 8, 300);
CREATE TABLE routings (
  item_id INTEGER NOT NULL REFERENCES items(id), seq INTEGER NOT NULL,
  work_center_id INTEGER NOT NULL REFERENCES work_centers(id),
  name TEXT NOT NULL, name_en TEXT NOT NULL,
  setup_min REAL NOT NULL, run_min REAL NOT NULL, PRIMARY KEY (item_id, seq)
);
INSERT INTO routings (item_id,seq,work_center_id,name,name_en,setup_min,run_min) VALUES (2, 10, 1, '組裝', '組裝', 60, 30);
CREATE TABLE sales_orders (
  id INTEGER PRIMARY KEY, no TEXT NOT NULL UNIQUE, customer_id INTEGER NOT NULL REFERENCES partners(id),
  order_date TEXT NOT NULL, customer_ref TEXT NOT NULL DEFAULT ''
);
INSERT INTO sales_orders (id,no,customer_id,order_date,customer_ref) VALUES (1, 'SO-0001', 2, '2026-03-02', '');
CREATE TABLE so_lines (
  id INTEGER PRIMARY KEY, so_id INTEGER NOT NULL REFERENCES sales_orders(id),
  ref TEXT NOT NULL UNIQUE,                                -- order number, plus the line number if there are several
  item_id INTEGER NOT NULL REFERENCES items(id), qty REAL NOT NULL CHECK (qty > 0), price REAL NOT NULL CHECK (price >= 0),
  shipped REAL NOT NULL DEFAULT 0, due_date TEXT NOT NULL, closed_date TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED','CANCELLED')),
  CHECK (shipped >= 0 AND shipped <= qty)
);
INSERT INTO so_lines (id,so_id,ref,item_id,qty,price,shipped,due_date,closed_date,status) VALUES (1, 1, 'SO-0001', 2, 2, 3000, 1, '2026-03-20', NULL, 'OPEN');
CREATE TABLE purchase_orders (
  id INTEGER PRIMARY KEY, no TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL REFERENCES partners(id),
  order_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED'))
);
INSERT INTO purchase_orders (id,no,supplier_id,order_date,status) VALUES (1, 'PO-0001', 1, '2026-03-02', 'OPEN');
CREATE TABLE po_lines (
  id INTEGER PRIMARY KEY, po_id INTEGER NOT NULL REFERENCES purchase_orders(id),
  item_id INTEGER NOT NULL REFERENCES items(id), qty REAL NOT NULL CHECK (qty > 0), price REAL NOT NULL,
  received REAL NOT NULL DEFAULT 0, rejected REAL NOT NULL DEFAULT 0, due_date TEXT NOT NULL,
  closed INTEGER NOT NULL DEFAULT 0,                       -- 1 = the rest will not be delivered
  CHECK (received >= 0 AND received <= qty)
);
INSERT INTO po_lines (id,po_id,item_id,qty,price,received,rejected,due_date,closed) VALUES (1, 1, 1, 3, 480, 1, 1, '2026-03-05', 0);
CREATE TABLE work_orders (
  id INTEGER PRIMARY KEY, no TEXT NOT NULL UNIQUE, item_id INTEGER NOT NULL REFERENCES items(id),
  qty REAL NOT NULL CHECK (qty > 0), good REAL NOT NULL DEFAULT 0, scrap REAL NOT NULL DEFAULT 0,
  start_date TEXT NOT NULL, due_date TEXT NOT NULL, closed_date TEXT, pegs TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED','RELEASED','IN_PROGRESS','CLOSED','CANCELLED')),
  CHECK (good + scrap <= qty)
);
INSERT INTO work_orders (id,no,item_id,qty,good,scrap,start_date,due_date,closed_date,pegs,status) VALUES (1, 'WO-0001', 2, 2, 2, 0, '2026-03-02', '2026-03-04', '2026-03-02', '', 'CLOSED');
INSERT INTO work_orders (id,no,item_id,qty,good,scrap,start_date,due_date,closed_date,pegs,status) VALUES (2, 'WO-0002', 2, 1, 0, 0, '2026-03-02', '2026-03-04', NULL, '', 'IN_PROGRESS');
CREATE TABLE wo_materials (
  wo_id INTEGER NOT NULL REFERENCES work_orders(id), item_id INTEGER NOT NULL REFERENCES items(id),
  required REAL NOT NULL, issued REAL NOT NULL DEFAULT 0, PRIMARY KEY (wo_id, item_id)
);
INSERT INTO wo_materials (wo_id,item_id,required,issued) VALUES (1, 1, 2, 2);
INSERT INTO wo_materials (wo_id,item_id,required,issued) VALUES (2, 1, 1, 1);
CREATE TABLE wo_operations (
  id INTEGER PRIMARY KEY, wo_id INTEGER NOT NULL REFERENCES work_orders(id), seq INTEGER NOT NULL,
  work_center_id INTEGER NOT NULL REFERENCES work_centers(id), name TEXT NOT NULL, name_en TEXT NOT NULL,
  setup_min REAL NOT NULL, run_min REAL NOT NULL, rate REAL NOT NULL,
  good REAL NOT NULL DEFAULT 0, scrap REAL NOT NULL DEFAULT 0, actual_min REAL NOT NULL DEFAULT 0,
  UNIQUE (wo_id, seq)
);
INSERT INTO wo_operations (id,wo_id,seq,work_center_id,name,name_en,setup_min,run_min,rate,good,scrap,actual_min) VALUES (1, 1, 10, 1, '組裝', '組裝', 60, 30, 300, 2, 0, 130);
INSERT INTO wo_operations (id,wo_id,seq,work_center_id,name,name_en,setup_min,run_min,rate,good,scrap,actual_min) VALUES (2, 2, 10, 1, '組裝', '組裝', 60, 30, 300, 0, 0, 0);
CREATE TABLE postings (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('RECEIPT','ISSUE','REPORT','SHIPMENT')),
  ref TEXT NOT NULL, source_id INTEGER NOT NULL,           -- po_lines / work_orders / wo_operations / so_lines
  item_id INTEGER NOT NULL REFERENCES items(id),
  good REAL NOT NULL, rejected REAL NOT NULL DEFAULT 0, minutes REAL NOT NULL DEFAULT 0, reason TEXT, reversed_on TEXT
);
INSERT INTO postings (id,date,kind,ref,source_id,item_id,good,rejected,minutes,reason,reversed_on) VALUES (1, '2026-03-02', 'RECEIPT', 'PO-0001', 1, 1, 1, 1, 0, '刮傷', NULL);
INSERT INTO postings (id,date,kind,ref,source_id,item_id,good,rejected,minutes,reason,reversed_on) VALUES (2, '2026-03-02', 'ISSUE', 'WO-0001', 1, 2, 2, 0, 0, NULL, NULL);
INSERT INTO postings (id,date,kind,ref,source_id,item_id,good,rejected,minutes,reason,reversed_on) VALUES (3, '2026-03-02', 'ISSUE', 'WO-0002', 2, 2, 1, 0, 0, NULL, NULL);
INSERT INTO postings (id,date,kind,ref,source_id,item_id,good,rejected,minutes,reason,reversed_on) VALUES (4, '2026-03-02', 'REPORT', 'WO-0001', 1, 2, 2, 0, 130, NULL, NULL);
INSERT INTO postings (id,date,kind,ref,source_id,item_id,good,rejected,minutes,reason,reversed_on) VALUES (5, '2026-03-02', 'SHIPMENT', 'SO-0001', 1, 2, 1, 0, 0, NULL, NULL);
CREATE TABLE stock_moves (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, item_id INTEGER NOT NULL REFERENCES items(id),
  type TEXT NOT NULL CHECK (type IN ('OPENING','PO_RECEIPT','WO_ISSUE','WO_RECEIPT','SHIPMENT','ADJUST')),
  qty REAL NOT NULL CHECK (qty <> 0), unit_cost REAL NOT NULL, ref TEXT NOT NULL,
  posting_id INTEGER REFERENCES postings(id)
);
INSERT INTO stock_moves (id,date,item_id,type,qty,unit_cost,ref,posting_id) VALUES (1, '2026-03-02', 1, 'ADJUST', 5, 500, 'COUNT', NULL);
INSERT INTO stock_moves (id,date,item_id,type,qty,unit_cost,ref,posting_id) VALUES (2, '2026-03-02', 1, 'PO_RECEIPT', 1, 500, 'PO-0001', 1);
INSERT INTO stock_moves (id,date,item_id,type,qty,unit_cost,ref,posting_id) VALUES (3, '2026-03-02', 1, 'WO_ISSUE', -2, 500, 'WO-0001', 2);
INSERT INTO stock_moves (id,date,item_id,type,qty,unit_cost,ref,posting_id) VALUES (4, '2026-03-02', 1, 'WO_ISSUE', -1, 500, 'WO-0002', 3);
INSERT INTO stock_moves (id,date,item_id,type,qty,unit_cost,ref,posting_id) VALUES (5, '2026-03-02', 2, 'WO_RECEIPT', 2, 950, 'WO-0001', 4);
INSERT INTO stock_moves (id,date,item_id,type,qty,unit_cost,ref,posting_id) VALUES (6, '2026-03-02', 2, 'SHIPMENT', -1, 950, 'SO-0001', 5);
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, action TEXT NOT NULL, ref TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
);
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (1, '2026-03-02', 'MASTER_UPDATE', 'S1', '木材行');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (2, '2026-03-02', 'MASTER_UPDATE', 'C1', '咖啡店');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (3, '2026-03-02', 'MASTER_UPDATE', 'BENCH', '工作桌');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (4, '2026-03-02', 'ITEM_CREATE', 'TOP', '桌面');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (5, '2026-03-02', 'ITEM_UPDATE', 'TOP', 'supplier_id:  → 1, lead_time: 1 → 3, std_cost: 0 → 500');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (6, '2026-03-02', 'ITEM_CREATE', 'TABLE', '餐桌');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (7, '2026-03-02', 'ITEM_UPDATE', 'TABLE', 'lead_time: 1 → 2, price: 0 → 3000');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (8, '2026-03-02', 'BOM_UPDATE', 'TABLE', '1 lines');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (9, '2026-03-02', 'ROUTING_UPDATE', 'TABLE', '1 operations');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (10, '2026-03-02', 'STOCK_COUNT', 'TOP', '+5');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (11, '2026-03-02', 'SO_CREATE', 'SO-0001', 'TABLE × 2');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (12, '2026-03-02', 'PO_CREATE', 'PO-0001', '1 lines');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (13, '2026-03-02', 'PO_RECEIVE', 'PO-0001', 'TOP +1, rejected 1');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (14, '2026-03-02', 'WO_CREATE', 'WO-0001', 'TABLE × 2');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (15, '2026-03-02', 'WO_RELEASE', 'WO-0001', '');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (16, '2026-03-02', 'WO_ISSUE', 'WO-0001', '');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (17, '2026-03-02', 'WO_CREATE', 'WO-0002', 'TABLE × 1');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (18, '2026-03-02', 'WO_RELEASE', 'WO-0002', '');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (19, '2026-03-02', 'WO_ISSUE', 'WO-0002', '');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (20, '2026-03-02', 'WO_REPORT', 'WO-0001', 'OP10 +2');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (21, '2026-03-02', 'SO_SHIP', 'SO-0001', '× 1');
INSERT INTO audit_log (id,date,action,ref,detail) VALUES (22, '2026-03-02', 'MRP_RUN', 'MRP', '0 planned orders');
CREATE TABLE mrp_runs (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, audit_id INTEGER NOT NULL, messages TEXT NOT NULL, records TEXT NOT NULL
);
INSERT INTO mrp_runs (id,date,audit_id,messages,records) VALUES (1, '2026-03-02', 22, '[]', '[{"itemId":2,"level":0,"onHand":1,"buckets":[{"week":"2026-03-02","gross":0,"scheduled":1,"planned":0,"releases":0,"projected":2},{"week":"2026-03-09","gross":0,"scheduled":0,"planned":0,"releases":0,"projected":2},{"week":"2026-03-16","gross":1,"scheduled":0,"planned":0,"releases":0,"projected":1},{"week":"2026-03-23","gross":0,"scheduled":0,"planned":0,"releases":0,"projected":1},{"week":"2026-03-30","gross":0,"scheduled":0,"planned":0,"releases":0,"projected":1},{"week":"2026-04-06","gross":0,"scheduled":0,"planned":0,"releases":0,"projected":1},{"week":"2026-04-13","gross":0,"scheduled":0,"planned":0,"releases":0,"projected":1},{"week":"2026-04-20","gross":0,"scheduled":0,"planned":0,"releases":0,"projected":1}]},{"itemId":1,"level":1,"onHand":3,"buckets":[{"week":"2026-03-02","gross":0,"scheduled":2,"planned":0,"releases":0,"projected":5},{"week":"2026-03-09","gross":0,"scheduled":0,"planned":0,"releases":0,"projected":5},{"week":"2026-03-16","gross":0,"scheduled":0,"planned":0,"releases":0,"projected":5},{"week":"2026-03-23","gross":0,"scheduled":0,"planned":0,"releases":0,"projected":5},{"week":"2026-03-30","gross":0,"scheduled":0,"planned":0,"releases":0,"projected":5},{"week":"2026-04-06","gross":0,"scheduled":0,"planned":0,"releases":0,"projected":5},{"week":"2026-04-13","gross":0,"scheduled":0,"planned":0,"releases":0,"projected":5},{"week":"2026-04-20","gross":0,"scheduled":0,"planned":0,"releases":0,"projected":5}]}]');
CREATE TABLE planned_orders (
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES mrp_runs(id), item_id INTEGER NOT NULL REFERENCES items(id),
  kind TEXT NOT NULL CHECK (kind IN ('MAKE','BUY')), qty REAL NOT NULL, release_date TEXT NOT NULL, due_date TEXT NOT NULL,
  late INTEGER NOT NULL, pegs TEXT NOT NULL, roots TEXT NOT NULL, firmed_as TEXT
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
