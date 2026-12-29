import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

export type Row = Record<string, any>;
export type Lang = 'zh' | 'en';

interface Shell {
  lang: Lang;
  version: number;
  /** Run a write, show the outcome, then refresh every open view. Resolves to true on success. */
  say: (text: string, bad?: boolean) => void;
  act: (path: string, body?: unknown, done?: string | ((r: any) => string), method?: string) => Promise<boolean>;
}
export const ShellContext = createContext<Shell>(null!);
export const useShell = () => useContext(ShellContext);

/** Inline bilingual text: t('工單', 'Work order'). */
export function useT() {
  const { lang } = useShell();
  return (zh: string, en: string) => (lang === 'zh' ? zh : en);
}
/** Pick the right column of a bilingual record, e.g. name / name_en. */
export function useName() {
  const { lang } = useShell();
  return (r: Row, key = 'name') => (lang === 'zh' ? r[key] : r[key + '_en']);
}

export class ApiError extends Error {
  zh: string;
  constructor(zh: string, en: string) { super(en); this.zh = zh; }
}
export const ONLINE = import.meta.env.MODE === 'online';

export async function api(path: string, method = 'GET', body?: unknown) {
  if (ONLINE) {
    const { localApi } = await import('./local.ts').catch(() => { throw new ApiError('載入失敗，請檢查網路後重新整理頁面', 'Could not load. Check your connection and reload'); });
    const r = await localApi(path, method, body);
    if (r.error) throw new ApiError(r.error.zh, r.error.en);
    return r.data;
  }
  let res: Response;
  try {
    res = await fetch('/api' + path, method === 'GET' ? {} : {
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiError('連不到伺服器，請確認程式還在執行', 'Cannot reach the server. Is it still running?');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(data?.zh ?? '發生錯誤', data?.en ?? 'Something went wrong');
  return data;
}

export function useData<T = any>(path: string): { data: T | undefined; error: ApiError | undefined } {
  const { version } = useShell();
  const [state, set] = useState<{ path: string; data?: T; error?: ApiError }>({ path });
  useEffect(() => {
    let live = true;
    api(path).then(data => live && set({ path, data }), error => live && set({ path, error }));
    return () => { live = false; };
  }, [path, version]);
  return state.path === path ? { data: state.data, error: state.error } : { data: undefined, error: undefined };
}

/** Which version this is: the demo, or a real factory (live). */
export const useMeta = (): Row | undefined => useData('/meta').data;

export const num = (n: number, d = 0) => n.toLocaleString('en-US', { maximumFractionDigits: d });
export const qty = (n: number) => num(n, 3);
export const cash = (n: number) => 'NT$' + num(Math.round(n));
export const pct = (n: number | null) => (n === null ? '–' : (n * 100).toFixed(1) + '%');
export const day = (d: string | null) => (d ? d.slice(5).replace('-', '/') : '–');

export function Page({ title, actions, note, children }: { title: string; actions?: ReactNode; note?: ReactNode; children: ReactNode }) {
  const t = useT();
  return (
    <>
      <header className="page-head"><h1>{title}</h1><div className="actions">{actions}</div></header>
      {note && <details className="note"><summary>{t('這一頁在做什麼？', 'What is this page for?')}</summary><div>{note}</div></details>}
      {children}
    </>
  );
}

export function Load({ of, children }: { of: { data: any; error?: ApiError }; children: () => ReactNode }) {
  const t = useT();
  if (of.error) return <p className="empty" role="alert">{t(of.error.zh, of.error.message)}</p>;
  if (of.data === undefined) return <p className="empty">{t('載入中…', 'Loading…')}</p>;
  return <>{children()}</>;
}

export const Table = ({ head, children, label }: { head: (string | [string])[]; children: ReactNode; label: string }) => (
  <div className="table" tabIndex={0} role="region" aria-label={label}>
    <table>
      <thead><tr>{head.map((h, i) => (Array.isArray(h) ? <th key={i} className="n">{h[0]}</th> : <th key={i}>{h}</th>))}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>
);

export type Tone = 'ok' | 'warn' | 'bad' | 'run' | 'idle';
export const Tag = ({ tone, children }: { tone: Tone; children: ReactNode }) => <span className={`tag ${tone}`}>{children}</span>;

export function WoStatus({ s }: { s: string }) {
  const t = useT();
  const map: Record<string, [Tone, string]> = {
    PLANNED: ['idle', t('已計畫', 'Planned')], RELEASED: ['warn', t('已下達', 'Released')],
    IN_PROGRESS: ['run', t('生產中', 'In progress')], CLOSED: ['ok', t('已完工', 'Closed')], CANCELLED: ['idle', t('已取消', 'Cancelled')],
  };
  return <Tag tone={map[s][0]}>{map[s][1]}</Tag>;
}

export function Item({ r, id }: { r: Row; id?: number }) {
  const name = useName();
  return <a className="item" href={`#/items/${id ?? r.item_id ?? r.id}`}><b>{r.sku}</b><span>{name(r)}</span></a>;
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const t = useT();
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className={wide ? 'wide' : undefined} onClose={onClose} aria-label={title}>
      <div className="dialog-head"><h2>{title}</h2><button className="quiet" onClick={() => ref.current?.close()} aria-label={t('關閉', 'Close')}>✕</button></div>
      {children}
    </dialog>
  );
}

export interface Field { key: string; label: string; type?: 'text' | 'number' | 'date' | 'select'; value?: string | number | null; options?: [string | number, string][]; hint?: string; optional?: boolean; min?: string | number; max?: string; step?: string }
type Values = Record<string, string>;
const initial = (fields: Field[], from: Row = {}): Values => Object.fromEntries(fields.map(f => [f.key, String(from[f.key] ?? f.value ?? (f.type === 'select' && !f.optional ? f.options?.[0]?.[0] : '') ?? '')]));
/** Numbers go out as numbers and empty optional fields as null; the server does the real validation. */
const outgoing = (fields: Field[], v: Values): Row => Object.fromEntries(fields.map(f => [f.key, v[f.key] === '' && f.optional ? null : f.type === 'number' ? Number(v[f.key]) : v[f.key]]));

function Control({ f, value, onChange, label }: { f: Field; value: string; onChange: (v: string) => void; label?: string }) {
  if (f.type === 'select') return <select aria-label={label} required={!f.optional} value={value} onChange={e => onChange(e.target.value)}>{f.optional && <option value="">–</option>}{f.options!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;
  return <input aria-label={label} type={f.type ?? 'text'} required={!f.optional} min={f.min ?? (f.type === 'number' ? 0 : undefined)} max={f.max} step={f.type === 'number' ? f.step ?? 'any' : undefined} value={value} onChange={e => onChange(e.target.value)} />;
}

/** A form in a dialog, optionally with a list of lines (order lines, BOM parts, operations). */
export function FormModal({ title, intro, fields, submit, onSubmit, onClose, lines }: {
  title: string; intro?: ReactNode; fields: Field[]; submit: string; onSubmit: (v: Row) => Promise<boolean>; onClose: () => void;
  lines?: { cols: Field[]; rows?: Row[]; min?: number; add: string; onPick?: (key: string, value: string) => Row };
}) {
  const t = useT();
  const [values, set] = useState(() => initial(fields));
  const nextId = useRef(0);
  const blank = (from?: Row) => ({ id: nextId.current++, v: initial(lines!.cols, from) });
  const [rows, setRows] = useState(() => (lines ? (lines.rows ?? [{}]).map(r => blank(r)) : []));
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose} wide={!!lines}>
      {intro && <p className="intro">{intro}</p>}
      <form onSubmit={async e => {
        e.preventDefault();
        setBusy(true);
        const out = outgoing(fields, values);
        if (lines) out.lines = rows.map(r => outgoing(lines.cols, r.v));
        if (await onSubmit(out)) onClose(); else setBusy(false);
      }}>
        {fields.map(f => <label key={f.key}>{f.label}<Control f={f} value={values[f.key]} onChange={v => set({ ...values, [f.key]: v })} />{f.hint && <small>{f.hint}</small>}</label>)}
        {lines && <>
          {rows.length > 0 && <div className="table lines"><table><thead><tr>{lines.cols.map(c => <th key={c.key}>{c.label}</th>)}<th /></tr></thead><tbody>
            {rows.map((r, i) => <tr key={r.id}>{lines.cols.map(c => <td key={c.key}><Control f={c} label={`${c.label} ${i + 1}`} value={r.v[c.key]}
              onChange={v => setRows(all => all.map(x => (x.id === r.id ? { ...x, v: { ...x.v, [c.key]: v, ...Object.fromEntries(Object.entries(lines.onPick?.(c.key, v) ?? {}).map(([k, n]) => [k, String(n ?? '')])) } } : x)))} /></td>)}
              <td>{rows.length > (lines.min ?? 1) && <button type="button" className="quiet" aria-label={t(`移除第 ${i + 1} 行`, `Remove line ${i + 1}`)} onClick={() => setRows(all => all.filter(x => x.id !== r.id))}>✕</button>}</td></tr>)}
          </tbody></table></div>}
          <div><button type="button" onClick={() => setRows(all => [...all, blank()])}>{lines.add}</button></div>
        </>}
        <button className="primary" disabled={busy}>{submit}</button>
      </form>
    </Modal>
  );
}

export function useBusy() {
  const [busy, set] = useState(false);
  const wrap = useCallback(async (fn: () => Promise<unknown>) => { set(true); try { await fn(); } finally { set(false); } }, []);
  return [busy, wrap] as const;
}

/** The reasons this factory uses, for a select box. */
export function useReasons(): [string, string][] {
  const { lang } = useShell();
  return (useData<Row[]>('/reasons').data ?? []).map(r => [r.name, lang === 'zh' ? r.name : r.name_en]);
}

/** The server's date, so that forms and calculations always agree on what "today" is. */
export function useToday(): string {
  return useMeta()?.today ?? new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
}
/** Lets work be entered later with the day it really happened. */
export function useDateField(): Field {
  const t = useT();
  const today = useToday();
  return { key: 'date', label: t('發生日期', 'Date it happened'), type: 'date', value: today, max: today, hint: t('補登前幾天的紀錄時才需要改', 'Change this only when entering something late') };
}
