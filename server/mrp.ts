/**
 * MRP engine. Pure function: no database, no clock, so every rule is unit-testable.
 *
 * For each item, from finished goods down to raw material (low-level-code order):
 *   1. Collect gross requirements (sales orders, open work orders, parents' planned orders)
 *   2. Net them against stock on hand and scheduled receipts, keeping safety stock
 *   3. Round the shortage to the lot-size rule            -> planned order quantity
 *   4. Offset the due date by the lead time in workdays   -> planned release date
 *   5. Explode the planned order through the BOM          -> demand for the next level
 */
import { addDays, addWorkdays, maxDate, weekStart, type Holidays } from './dates.ts';

export interface MrpItem {
  id: number; sku: string; made: boolean; whole: boolean;
  leadTime: number; safetyStock: number; lotMin: number; lotMultiple: number;
}
export interface BomLine { parentId: number; componentId: number; qty: number; scrapPct: number }
export interface Demand { itemId: number; qty: number; date: string; ref: string; roots?: string[] }
/** `started`: production is under way, so it is too late to cancel. */
export interface Supply { itemId: number; qty: number; date: string; ref: string; started?: boolean }

export interface PlannedOrder {
  itemId: number; kind: 'MAKE' | 'BUY'; qty: number;
  releaseDate: string; dueDate: string; late: boolean;
  /** Direct demand this order covers, and the top-level orders behind it (pegging). */
  pegs: string[]; roots: string[];
}
export interface MrpMessage {
  itemId: number; /** EXCESS: `qty` of this order is no longer needed by any demand or safety stock. */
  type: 'RESCHEDULE_IN' | 'OVERDUE' | 'EXCESS'; ref: string; qty: number; from: string; to: string;
}
export interface MrpBucket {
  week: string; gross: number; scheduled: number; planned: number; projected: number; releases: number;
}
export interface MrpResult {
  planned: PlannedOrder[]; messages: MrpMessage[];
  records: { itemId: number; level: number; onHand: number; buckets: MrpBucket[] }[];
}
export interface MrpInput {
  today: string; items: MrpItem[]; bom: BomLine[]; onHand: Map<number, number>;
  demands: Demand[]; supplies: Supply[]; weeks?: number; holidays?: Holidays;
}

const EPS = 1e-6;
export const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;
export const ceilWhole = (n: number) => Math.ceil(n - EPS);

/** Component quantity needed to build `qty` parents, including planned scrap. */
export function componentQty(qty: number, perUnit: number, scrapPct: number, whole: boolean): number {
  const need = qty * perUnit * (1 + scrapPct / 100);
  return whole ? ceilWhole(need) : round3(need);
}

export function lotSize(need: number, item: Pick<MrpItem, 'lotMin' | 'lotMultiple' | 'whole'>): number {
  let qty = Math.max(need, item.lotMin);
  if (item.lotMultiple > 0) qty = ceilWhole(qty / item.lotMultiple) * item.lotMultiple;
  return item.whole ? ceilWhole(qty) : round3(qty);
}

/** Lowest BOM level at which each item appears. Throws if the BOM contains a loop. */
export function lowLevelCodes(ids: number[], bom: BomLine[]): Map<number, number> {
  const parents = new Map<number, number[]>();
  for (const b of bom) parents.set(b.componentId, [...(parents.get(b.componentId) ?? []), b.parentId]);
  const level = new Map<number, number>();
  const visiting = new Set<number>();
  const visit = (id: number): number => {
    const known = level.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) throw new Error(`BOM loop detected at item ${id}`);
    visiting.add(id);
    const l = Math.max(-1, ...(parents.get(id) ?? []).map(visit)) + 1;
    visiting.delete(id);
    level.set(id, l);
    return l;
  };
  ids.forEach(visit);
  return level;
}

export function runMrp(input: MrpInput): MrpResult {
  const { today, items, bom, weeks = 8 } = input;
  const byId = new Map(items.map(i => [i.id, i]));
  const levels = lowLevelCodes(items.map(i => i.id), bom);
  const demands = new Map<number, Demand[]>();
  const addDemand = (d: Demand) => demands.set(d.itemId, [...(demands.get(d.itemId) ?? []), d]);
  input.demands.filter(d => d.qty > EPS).forEach(addDemand);

  const result: MrpResult = { planned: [], messages: [], records: [] };
  const ordered = [...items].sort((a, b) => levels.get(a.id)! - levels.get(b.id)! || a.id - b.id);

  for (const item of ordered) {
    const gross = demands.get(item.id) ?? [];
    const supplies = input.supplies.filter(s => s.itemId === item.id && s.qty > EPS)
      .sort((a, b) => a.date.localeCompare(b.date));
    const planned = netItem(item, gross, supplies, input.onHand.get(item.id) ?? 0, today, result.messages, input.holidays);
    result.messages.push(...findExcess(item, gross, supplies, planned, input.onHand.get(item.id) ?? 0, today));
    result.planned.push(...planned);

    for (const p of planned) {
      if (p.kind !== 'MAKE') continue;
      for (const b of bom.filter(b => b.parentId === item.id)) {
        addDemand({
          itemId: b.componentId,
          qty: componentQty(p.qty, b.qty, b.scrapPct, byId.get(b.componentId)!.whole),
          date: maxDate(p.releaseDate, today), ref: item.sku, roots: p.roots,
        });
      }
    }
    result.records.push({
      itemId: item.id, level: levels.get(item.id)!, onHand: input.onHand.get(item.id) ?? 0,
      buckets: buildBuckets(gross, supplies, planned, input.onHand.get(item.id) ?? 0, today, weeks),
    });
  }
  return result;
}

function netItem(
  item: MrpItem, gross: Demand[], supplies: Supply[], onHand: number, today: string, messages: MrpMessage[], holidays?: Holidays,
): PlannedOrder[] {
  // Overdue demand is still demand: treat it as needed today. Always include today, to check safety stock.
  const byDate = new Map<string, Demand[]>([[today, []]]);
  for (const d of gross) {
    const date = maxDate(d.date, today);
    byDate.set(date, [...(byDate.get(date) ?? []), d]);
  }
  const incoming = supplies.map(s => ({ ...s, due: maxDate(s.date, today) }));
  for (const s of incoming) {
    if (s.date < today) {
      messages.push({ itemId: item.id, type: 'OVERDUE', ref: s.ref, qty: s.qty, from: s.date, to: today });
    }
  }

  const planned: PlannedOrder[] = [];
  let available = onHand; // includes every planned order created so far, even if due later

  for (const date of [...byDate.keys()].sort()) {
    const batch = byDate.get(date)!;
    while (incoming.length && incoming[0].due <= date) available += incoming.shift()!.qty;
    available -= batch.reduce((n, d) => n + d.qty, 0);

    // A real shortage: before ordering more, ask to pull in what is already on order.
    while (available < -EPS && incoming.length) {
      const s = incoming.shift()!;
      available += s.qty;
      messages.push({ itemId: item.id, type: 'RESCHEDULE_IN', ref: s.ref, qty: s.qty, from: s.date, to: date });
    }

    const onOrder = incoming.reduce((n, s) => n + s.qty, 0);
    const need = item.safetyStock - available - onOrder;
    if (need > EPS) {
      const shortForDemand = available < -EPS;
      const qty = lotSize(need, item);
      planned.push({
        itemId: item.id, kind: item.made ? 'MAKE' : 'BUY', qty,
        // Refilling safety stock is not urgent, so give it a normal lead time.
        dueDate: shortForDemand ? date : maxDate(date, addWorkdays(today, item.leadTime, holidays)),
        releaseDate: '', late: false,
        pegs: shortForDemand ? unique(batch.map(d => d.ref)) : ['SAFETY'],
        roots: shortForDemand ? unique(batch.flatMap(d => d.roots ?? [d.ref])) : [],
      });
      available += qty;
    }

    // If demand would eat into a refill that has not arrived yet, that refill becomes urgent.
    let physical = available - planned.filter(p => p.dueDate > date).reduce((n, p) => n + p.qty, 0);
    for (const p of planned) {
      if (physical >= -EPS) break;
      if (p.dueDate <= date) continue;
      p.dueDate = date;
      p.pegs = unique([...p.pegs, ...batch.map(d => d.ref)]);
      p.roots = unique([...p.roots, ...batch.flatMap(d => d.roots ?? [d.ref])]);
      physical += p.qty;
    }
  }

  for (const p of planned) {
    p.releaseDate = addWorkdays(p.dueDate, -item.leadTime, holidays);
    p.late = p.releaseDate < today;
  }
  return planned;
}

/**
 * Open orders that could be cancelled or cut without ever dropping below safety stock, latest first.
 * What the lot-size rule forces us to buy or make is not reported.
 */
function findExcess(item: MrpItem, gross: Demand[], supplies: Supply[], planned: PlannedOrder[], onHand: number, today: string): MrpMessage[] {
  const events = [
    ...gross.map(d => ({ date: maxDate(d.date, today), qty: -d.qty })),
    ...supplies.map(s => ({ date: maxDate(s.date, today), qty: s.qty })),
    ...planned.map(p => ({ date: p.dueDate, qty: p.qty })),
  ];
  const balance = (date: string) => events.reduce((n, e) => (e.date <= date ? n + e.qty : n), onHand);
  const out: MrpMessage[] = [];
  for (const s of [...supplies].reverse()) {
    if (s.started) continue;
    const due = maxDate(s.date, today);
    const spare = Math.min(...[due, ...events.map(e => e.date)].filter(d => d >= due).map(balance)) - item.safetyStock;
    const need = s.qty - spare;
    const cut = round3(s.qty - (need > EPS ? lotSize(need, item) : 0));
    if (spare <= EPS || cut <= EPS) continue;
    out.push({ itemId: item.id, type: 'EXCESS', ref: s.ref, qty: cut, from: s.date, to: s.date });
    events.push({ date: due, qty: -cut }); // so the next order is judged without it
  }
  return out;
}

function buildBuckets(
  gross: Demand[], supplies: Supply[], planned: PlannedOrder[], onHand: number, today: string, weeks: number,
): MrpBucket[] {
  const first = weekStart(today);
  const sum = (rows: { qty: number; d: string }[], from: string, to: string) =>
    round3(rows.reduce((n, r) => { const d = maxDate(r.d, today); return d >= from && d < to ? n + r.qty : n; }, 0));
  let projected = onHand;
  return Array.from({ length: weeks }, (_, i) => {
    const week = addDays(first, i * 7);
    const end = addDays(week, 7);
    const b = {
      week,
      gross: sum(gross.map(g => ({ qty: g.qty, d: g.date })), week, end),
      scheduled: sum(supplies.map(s => ({ qty: s.qty, d: s.date })), week, end),
      planned: sum(planned.map(p => ({ qty: p.qty, d: p.dueDate })), week, end),
      releases: sum(planned.map(p => ({ qty: p.qty, d: p.releaseDate })), week, end),
      projected: 0,
    };
    projected = round3(projected + b.scheduled + b.planned - b.gross);
    b.projected = projected;
    return b;
  });
}

const unique = <T>(a: T[]) => [...new Set(a)];
