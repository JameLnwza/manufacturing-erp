/** Dates are plain 'YYYY-MM-DD' strings, so they compare and sort correctly as text. */
const DAY = 86_400_000;
const parse = (d: string) => Date.parse(d + 'T00:00:00Z');
const format = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const addDays = (d: string, n: number) => format(parse(d) + n * DAY);
export const daysBetween = (a: string, b: string) => Math.round((parse(b) - parse(a)) / DAY);
export const maxDate = (a: string, b: string) => (a > b ? a : b);

export type Holidays = ReadonlySet<string>;
const NONE: Holidays = new Set();

export function isWorkday(d: string, holidays = NONE): boolean {
  const day = new Date(parse(d)).getUTCDay();
  return day !== 0 && day !== 6 && !holidays.has(d);
}

/** Move n working days forward (n > 0) or backward (n < 0), skipping weekends and holidays. */
export function addWorkdays(d: string, n: number, holidays = NONE): string {
  const step = n < 0 ? -1 : 1;
  let left = Math.abs(n);
  while (left > 0) {
    d = addDays(d, step);
    if (isWorkday(d, holidays)) left--;
  }
  return d;
}

/** Monday of the week containing d. */
export const weekStart = (d: string) => addDays(d, -((new Date(parse(d)).getUTCDay() + 6) % 7));

export function localToday(): string {
  const n = new Date();
  const p = (x: number) => String(x).padStart(2, '0');
  return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
}

export const isDate = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(parse(v)) && format(parse(v)) === v;
