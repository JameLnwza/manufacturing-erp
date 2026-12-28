/**
 * Kit check: when will each work order really have all of its material?
 * Stock is promised to work orders in start-date order, then incoming orders by arrival date.
 * Two jobs can therefore never both count on the same parts. Pure function, like the MRP engine.
 */
import { maxDate } from './dates.ts';
import { round3 } from './mrp.ts';

export interface KitNeed { woId: number; itemId: number; qty: number; start: string }
export interface KitSupply { key: string; itemId: number; qty: number; date: string }
export interface KitCover { key: string; qty: number; date: string }
export interface KitLine {
  woId: number; itemId: number; need: number; fromStock: number;
  covers: KitCover[];
  /** Quantity that no stock and no open order will cover. */
  missing: number;
}

const EPS = 1e-6;

export function allocateKits(needs: KitNeed[], onHand: Map<number, number>, supplies: KitSupply[]): KitLine[] {
  const stock = new Map(onHand);
  const incoming = supplies.filter(s => s.qty > EPS).map(s => ({ ...s })).sort((a, b) => a.date.localeCompare(b.date));
  return needs.filter(n => n.qty > EPS)
    .sort((a, b) => a.start.localeCompare(b.start) || a.woId - b.woId)
    .map(n => {
      const fromStock = Math.min(n.qty, Math.max(0, stock.get(n.itemId) ?? 0));
      stock.set(n.itemId, (stock.get(n.itemId) ?? 0) - fromStock);
      let left = n.qty - fromStock;
      const covers: KitCover[] = [];
      for (const s of incoming) {
        if (left <= EPS) break;
        if (s.itemId !== n.itemId || s.qty <= EPS) continue;
        const take = Math.min(left, s.qty);
        s.qty -= take;
        left -= take;
        covers.push({ key: s.key, qty: round3(take), date: s.date });
      }
      return { woId: n.woId, itemId: n.itemId, need: round3(n.qty), fromStock: round3(fromStock), covers, missing: left > EPS ? round3(left) : 0 };
    });
}

/** First day the whole kit is available, or null if something is not on order at all. */
export function kitDate(lines: KitLine[], today: string): string | null {
  if (lines.some(l => l.missing > 0)) return null;
  return lines.flatMap(l => l.covers).reduce((d, c) => maxDate(d, c.date), today);
}
