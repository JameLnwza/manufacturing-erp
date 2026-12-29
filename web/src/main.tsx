import { Component, type ReactNode, StrictMode, useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ONLINE, ShellContext, useData, useMeta, useShell, type ApiError, type Lang } from './lib.tsx';
import { Schedule, Shortages } from './pages/Control.tsx';
import { Dashboard } from './pages/Dashboard.tsx';
import { Items, ItemDetail } from './pages/Items.tsx';
import { Learn } from './pages/Learn.tsx';
import { Mrp, Capacity } from './pages/Planning.tsx';
import { Purchasing, Sales } from './pages/Orders.tsx';
import { PrintDelivery, PrintPurchase } from './pages/Print.tsx';
import { Report } from './pages/Report.tsx';
import { Postings, Setup } from './pages/Setup.tsx';
import { WorkOrder, WorkOrders } from './pages/Work.tsx';
import './style.css';

const NAV: [string, string, string][] = [
  ['', '今日總覽', 'Today'], ['learn', '流程導覽', 'Guided tour'], ['sales', '銷售訂單', 'Sales orders'], ['mrp', '物料需求 MRP', 'MRP'],
  ['shortages', '缺料跟催', 'Shortages'], ['schedule', '生產排程', 'Schedule'], ['capacity', '產能負荷', 'Capacity'],
  ['purchasing', '採購收貨', 'Purchasing'], ['work', '生產工單', 'Work orders'], ['items', '料件・BOM・庫存', 'Items, BOM, stock'], ['report', '月報表', 'Monthly report'], ['postings', '過帳與沖銷', 'Corrections'], ['setup', '基本資料與備份', 'Setup and backup'],
];

function useRoute() {
  const read = () => location.hash.replace(/^#\/?/, '').split('/');
  const [route, set] = useState(read);
  useEffect(() => {
    const on = () => { set(read()); scrollTo(0, 0); };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return route;
}

function App() {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem('lang') === 'en' ? 'en' : 'zh'));
  const [version, setVersion] = useState(0);
  const [toast, setToast] = useState<{ text: string; bad: boolean; n: number } | null>(null);
  const [page, id] = useRoute();
  const t = (zh: string, en: string) => (lang === 'zh' ? zh : en);

  useEffect(() => {
    localStorage.setItem('lang', lang);
    document.documentElement.lang = lang === 'zh' ? 'zh-Hant' : 'en';
  }, [lang]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.bad ? 9000 : 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const act = useCallback(async (path: string, body?: unknown, done?: string | ((r: any) => string), method = 'POST') => {
    try {
      const r = await api(path, method, body);
      if (done) setToast({ text: typeof done === 'function' ? done(r) : done, bad: false, n: Date.now() });
      setVersion(v => v + 1);
      return true;
    } catch (e) {
      const err = e as ApiError;
      setToast({ text: lang === 'zh' ? err.zh ?? err.message : err.message, bad: true, n: Date.now() });
      return false;
    }
  }, [lang]);
  const say = useCallback((text: string, bad = false) => setToast({ text, bad, n: Date.now() }), []);
  const shell = useMemo(() => ({ lang, version, act, say }), [lang, version, act, say]);

  const view = () => {
    switch (page) {
      case 'learn': return <Learn />;
      case 'sales': return <Sales />;
      case 'mrp': return <Mrp />;
      case 'shortages': return <Shortages />;
      case 'schedule': return <Schedule />;
      case 'capacity': return <Capacity />;
      case 'purchasing': return <Purchasing />;
      case 'work': return id ? <WorkOrder key={id} id={id} /> : <WorkOrders />;
      case 'report': return <Report />;
      case 'delivery': return <PrintDelivery key={id} id={id} />;
      case 'purchase': return <PrintPurchase key={id} id={id} />;
      case 'postings': return <Postings />;
      case 'setup': return <Setup />;
      case 'items': return id ? <ItemDetail key={id} id={id} /> : <Items />;
      default: return <Dashboard />;
    }
  };
  return (
    <ShellContext value={shell}>
      <Aside page={page} lang={lang} setLang={setLang} />
      <main><PageGuard key={`${page}/${id}`} text={t('這一頁發生錯誤，你的資料沒有受影響。請重新整理，或先使用其他頁面。', 'This page failed. Your data is not affected. Reload, or use another page.')}>{view()}</PageGuard></main>
      <div role="status">{/* A popover, so messages stay visible above an open dialog. */}
        {toast && <div key={toast.n} popover="manual" ref={el => { el?.showPopover(); }} className={toast.bad ? 'toast bad' : 'toast'}>{toast.text}<button onClick={() => setToast(null)} aria-label={t('關閉', 'Dismiss')}>✕</button></div>}</div>
    </ShellContext>
  );
}

/** One broken page must not blank the whole program. */
class PageGuard extends Component<{ text: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <p className="banner bad" role="alert">{this.props.text}</p> : this.props.children; }
}

function Aside({ page, lang, setLang }: { page: string; lang: Lang; setLang: (l: Lang) => void }) {
  const { act } = useShell();
  const meta = useMeta();
  const factory = useData('/settings').data?.factory_name;
  const t = (zh: string, en: string) => (lang === 'zh' ? zh : en);
  const title = !meta ? 'ERP' : meta.live ? factory ?? t('我的工廠', 'My factory') : t('晨風單車', 'Morning Breeze Cycles');
  useEffect(() => { document.title = title === 'ERP' ? title : `${title} ERP`; }, [title]);
  const nav = NAV.filter(([key]) => !(meta?.live && key === 'learn'));
  return (
    <aside>
      <div className="brand">{title}<small>{meta && (meta.live ? t('正式資料', 'Live data') : t('虛構的示範工廠', 'A fictional demo factory'))}</small></div>
      <nav>{nav.map(([key, zh, en]) => <a key={key} href={`#/${key}`} aria-current={page === key ? 'page' : undefined}>{t(zh, en)}</a>)}</nav>
      <div className="aside-foot">
        {ONLINE && <p>{t('線上示範版。你輸入的資料只存在這個瀏覽器，可以放心操作。', 'Online demo. What you enter stays in this browser, so feel free to try anything.')}</p>}
        {!meta?.live && <a href="https://github.com/JameLnwza/manufacturing-erp" target="_blank" rel="noopener">{t('原始碼（GitHub）', 'Source on GitHub')}</a>}
        <button onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}>{lang === 'zh' ? 'English' : '繁體中文'}</button>
        {meta && !meta.live && <button onClick={() => confirm(t('重設後，你輸入的資料會全部清除，回到初始的示範工廠。確定嗎？', 'This erases everything you entered and rebuilds the demo factory. Continue?'))
          && act('/demo/reset', {}, t('示範資料已重設', 'Demo data has been reset'))}>{t('重設示範資料', 'Reset demo')}</button>}
      </div>
    </aside>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
