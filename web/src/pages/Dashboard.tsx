import { cash, day, Load, num, Page, pct, qty, Tag, useData, useMeta, useName, useReasons, useShell, useT, type Row } from '../lib.tsx';

const ACTIONS: Record<string, [string, string]> = {
  SO_CREATE: ['建立訂單', 'Order created'], SO_EDIT: ['修改訂單', 'Order changed'], SO_RETURN: ['客戶退貨', 'Customer return'], PO_EDIT: ['修改採購單', 'PO changed'], WO_EDIT: ['修改工單數量', 'Quantity changed'], CALENDAR: ['修改假日', 'Holidays changed'], SO_SHIP: ['出貨', 'Shipped'], SO_CANCEL: ['取消訂單', 'Order cancelled'], MRP_RUN: ['執行 MRP', 'MRP run'],
  PO_CREATE: ['建立採購單', 'PO created'], PO_RECEIVE: ['收貨', 'Received'], WO_CREATE: ['建立工單', 'Work order created'], WO_RELEASE: ['下達工單', 'Released'],
  WO_ISSUE: ['領料', 'Material issued'], WO_REPORT: ['報工', 'Work reported'], WO_MOVE: ['工單改期', 'Work order moved'], PO_MOVE: ['更新交期', 'PO date updated'], PO_CLOSE: ['取消採購餘量', 'PO rest cancelled'], WO_CLOSE: ['提前結案', 'Closed early'], WO_CANCEL: ['取消工單', 'Work order cancelled'], REVERSE: ['沖銷', 'Reversed'], ITEM_CREATE: ['新增料件', 'Item created'], ITEM_DELETE: ['刪除料件', 'Item deleted'], BOM_UPDATE: ['修改 BOM', 'BOM changed'], ROUTING_UPDATE: ['修改途程', 'Routing changed'], MASTER_UPDATE: ['修改基本資料', 'Setup changed'], MASTER_DELETE: ['刪除基本資料', 'Setup deleted'], STOCK_COUNT: ['盤點調整', 'Stock count'], ITEM_UPDATE: ['修改料件', 'Item changed'],
};

/** The log stores short codes and English words. Show them in the reader's language. */
const WORDS: [RegExp, string][] = [
  [/(\d+) planned orders/, '$1 筆建議'], [/(\d+) lines/, '$1 行'], [/(\d+) operations/, '$1 道工序'], [/scrap (?=[\d.])/, '報廢 '], [/rejected (?=[\d.])/, '退貨 '], [/\bOP(\d+) /, '工序 $1：'],
  ...Object.entries({ sku: '料號', name_en: '英文品名', name: '品名', uom: '單位', whole: '只能整數', supplier_id: '供應商', lead_time: '前置時間', safety_stock: '安全庫存', lot_min: '最小批量', lot_multiple: '批量倍數', cost_lot: '平常一次做的數量', std_cost: '標準單價', price: '售價' })
    .map(([k, v]): [RegExp, string] => [new RegExp(`(^|, )${k}: `), `$1${v} `]),
];
const detail = (s: string, zh: boolean) => (zh ? WORDS.reduce((x, [from, to]) => x.replace(from, to), s) : s);

export function Dashboard() {
  const t = useT();
  const { lang } = useShell();
  const d = useData('/dashboard');
  const meta = useMeta();
  const items = useData<Row[]>('/items');
  const reasons = useReasons();
  return (
    <Load of={d}>{() => {
      const v = d.data;
      const a = v.attention;
      const todo: [string, string[], string, boolean][] = [
        [t('訂單已過交期', 'Orders past due'), a.overdue_so, 'sales', true],
        [t('照目前安排會遲交的訂單', 'Orders that will be late as things stand'), a.risk_so, 'sales', true],
        [t('還沒安排供應的訂單，請執行 MRP', 'Orders with no supply arranged. Run MRP'), a.unplanned_so, 'mrp', true],
        [t('該開工但缺料的工單', 'Work orders waiting for material'), a.short_wo, 'shortages', true],
        [t('工單已過完工日', 'Work orders past due'), a.overdue_wo, 'schedule', true],
        [t('供應商逾期未交', 'Overdue supplier deliveries'), a.overdue_po, 'shortages', true],
        [t('7 天內到期、庫存足夠可出貨', 'Due within 7 days and ready to ship'), a.ready_so, 'sales', false],
      ];
      const open = todo.filter(x => x[1].length);
      if (meta?.live && items.data?.length === 0) return <Start />;
      const inv = Object.fromEntries(v.inventory.map((i: Row) => [i.type, i.value]));
      return (
        <Page title={t(`今日總覽 ${v.today}`, `Today, ${v.today}`)}>
          <dl className="kpis">
            <Kpi label={t('準時交貨率（30 天）', 'On-time delivery, 30 days')} value={pct(v.otd)} sub={t(`${v.otd_n} 筆交貨`, `${v.otd_n} order lines`)} />
            <Kpi label={t('工序良率（30 天）', 'Operation yield, 30 days')} value={pct(v.yield)} sub={t('良品 ÷ 總加工數', 'good ÷ processed')} />
            <Kpi label={t('未交訂單', 'Open orders')} value={cash(v.backlog)} sub={t(`${v.backlog_n} 張`, `${v.backlog_n} orders`)} />
            <Kpi label={t('庫存金額', 'Inventory value')} value={cash((inv.FG ?? 0) + (inv.SA ?? 0) + (inv.RM ?? 0))}
              sub={t(`原料 ${cash(inv.RM ?? 0)}・半成品 ${cash(inv.SA ?? 0)}・成品 ${cash(inv.FG ?? 0)}`, `Raw ${cash(inv.RM ?? 0)}, sub-assy ${cash(inv.SA ?? 0)}, finished ${cash(inv.FG ?? 0)}`)} />
          </dl>
          <TodayWork w={v.today_work} />
          <div className="split">
            <section>
              <h2>{t('需要處理', 'Needs attention')}</h2>
              {open.length ? <ul className="todo">{open.map(([label, refs, to, bad]) => (
                <li key={label}><a href={`#/${to}`}><span className={bad ? 'count bad' : 'count ok'}>{refs.length}</span><span>{label}<small>{refs.slice(0, 5).join('、')}{refs.length > 5 && ' …'}</small></span></a></li>
              ))}</ul> : <p className="empty">{t('目前沒有異常。', 'Nothing needs attention.')}</p>}
              <h2>{t('最近異動', 'Recent activity')}</h2>
              <ul className="log">{v.audit.map((l: Row) => <li key={l.id}><time>{day(l.date)}</time><b>{(ACTIONS[l.action] ?? [l.action, l.action])[lang === 'zh' ? 0 : 1]}</b><span>{l.ref !== 'MRP' && l.ref} {detail(l.detail, lang === 'zh')}</span></li>)}</ul>
            </section>
            <section>
              <h2>{t('每週成品入庫', 'Finished goods received per week')}</h2>
              <Columns rows={v.output} />
              <h2>{t('製程不良原因（30 天，件）', 'Scrap by cause, 30 days (pcs)')}</h2>
              {v.defects.length ? <Bars rows={v.defects.map((r: Row) => ({ ...r, label: lang === 'zh' ? r.label : reasons.find(x => x[0] === r.label)?.[1] ?? r.label }))} />
                : <p className="empty">{t('近 30 天沒有報廢紀錄。', 'No scrap in the last 30 days.')}</p>}
            </section>
          </div>
        </Page>
      );
    }}</Load>
  );
}

/** The day's list: start, receive, ship. */
function TodayWork({ w }: { w: Row }) {
  const t = useT();
  const name = useName();
  const groups: [string, Row[], (r: Row) => string, string, string][] = [
    [t('該開工', 'Start'), w.start, r => `work/${r.id}`, t('料已備齊', 'Material ready'), t('缺料', 'Short of material')],
    [t('今天到貨', 'Arriving'), w.receive, () => 'purchasing', '', ''],
    [t('今天要出貨', 'Ship'), w.ship, () => 'sales', t('庫存足夠', 'In stock'), t('庫存不足', 'Not enough stock')],
  ];
  if (groups.every(g => !g[1].length)) return null;
  return <section><h2>{t('今天要做什麼', 'To do today')}</h2><div className="daywork">
    {groups.map(([label, rows, to, yes, no]) => <div key={label}><h3>{label} <small>{rows.length}</small></h3>
      {rows.length ? <ul>{rows.map(r => <li key={r.id}><a href={`#/${to(r)}`}><b>{r.ref}</b> {name(r)} × {qty(r.qty)}</a>{name(r, 'who') && <small>{name(r, 'who')}</small>}{yes && <Tag tone={r.ok ? 'ok' : 'bad'}>{r.ok ? yes : no}</Tag>}</li>)}</ul>
        : <p className="muted">{t('沒有', 'None')}</p>}</div>)}
  </div></section>;
}

/** Shown instead of an empty dashboard the first time a real factory is opened. */
function Start() {
  const t = useT();
  const steps: [string, string, string][] = [
    ['setup', t('建立客戶、供應商和工作站', 'Add customers, suppliers and work centers'), t('只有一個人做，也建立一個工作站，例如「工作桌」。', 'If you work alone, one work center such as "Bench" is enough.')],
    ['items', t('建立採購件', 'Add purchased parts'), t('買來的材料和零件。填單位、前置時間、單價和主要供應商。', 'Materials and parts you buy, with unit, lead time, price and main supplier.')],
    ['items', t('建立成品，設定 BOM 和途程', 'Add finished goods with BOM and routing'), t('做一個要用哪些料，經過哪些工序。', 'What one unit needs, and which operations it goes through.')],
    ['items', t('盤點現有庫存', 'Count your stock'), t('在每個料件按「盤點」輸入實際數量，或用 Excel 一次匯入。', 'Use "Count stock" on each item, or import all quantities from Excel.')],
    ['sales', t('輸入第一張訂單，再執行 MRP', 'Enter the first order, then run MRP'), t('系統會告訴你要買什麼、做什麼、何時開始。', 'You will see what to buy, what to make, and when to start.')],
  ];
  return <Page title={t('開始設定你的工廠', 'Set up your factory')}><p className="lead">{t('先拿一個最簡單的產品走完全部步驟，確認流程順了，再輸入其他產品。', 'Take one simple product through every step first, then add the rest.')}</p>
    <ol className="tour">{steps.map(([to, title, body], i) => <li key={i}><h2><a href={`#/${to}`}>{title}</a></h2><p>{body}</p></li>)}</ol></Page>;
}

const Kpi = ({ label, value, sub }: { label: string; value: string; sub: string }) => <div><dt>{label}</dt><dd>{value}<small>{sub}</small></dd></div>;

export function Columns({ rows }: { rows: Row[] }) {
  const max = Math.max(1, ...rows.map(r => r.value));
  return <ol className="columns">{rows.map(r => (
    <li key={r.label} title={`${r.label}: ${num(r.value)}`}><span>{num(r.value)}</span><i style={{ height: `${r.value / max * 120}px` }} /><small>{r.label.replace('-', '/')}</small></li>
  ))}</ol>;
}
function Bars({ rows }: { rows: Row[] }) {
  const max = Math.max(1, ...rows.map(r => r.value));
  return <ol className="bars">{rows.map(r => <li key={r.label} title={`${r.label}: ${r.value}`}><span>{r.label}</span><div><i style={{ width: `${r.value / max * 88}%` }} /><b>{r.value}</b></div></li>)}</ol>;
}
