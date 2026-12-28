import { StrictMode, useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ONLINE, ShellContext, type ApiError, type Lang } from './lib.tsx';
import { Schedule, Shortages } from './pages/Control.tsx';
import { Dashboard } from './pages/Dashboard.tsx';
import { Items, ItemDetail } from './pages/Items.tsx';
import { Learn } from './pages/Learn.tsx';
import { Mrp, Capacity } from './pages/Planning.tsx';
import { Purchasing, Sales } from './pages/Orders.tsx';
import { WorkOrder, WorkOrders } from './pages/Work.tsx';
import './style.css';

const NAV: [string, string, string][] = [
  ['', '今日總覽', 'Today'], ['learn', '流程導覽', 'Guided tour'], ['sales', '銷售訂單', 'Sales orders'], ['mrp', '物料需求 MRP', 'MRP'],
  ['shortages', '缺料跟催', 'Shortages'], ['schedule', '生產排程', 'Schedule'], ['capacity', '產能負荷', 'Capacity'],
  ['purchasing', '採購收貨', 'Purchasing'], ['work', '生產工單', 'Work orders'], ['items', '料件・BOM・庫存', 'Items, BOM, stock'],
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
    document.title = lang === 'zh' ? '晨風單車 ERP' : 'Morning Breeze Cycles ERP';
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
  const shell = useMemo(() => ({ lang, version, act }), [lang, version, act]);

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
      case 'items': return id ? <ItemDetail key={id} id={id} /> : <Items />;
      default: return <Dashboard />;
    }
  };
  return (
    <ShellContext value={shell}>
      <aside>
        <div className="brand">{t('晨風單車', 'Morning Breeze Cycles')}<small>{t('虛構的示範工廠', 'A fictional demo factory')}</small></div>
        <nav>{NAV.map(([key, zh, en]) => <a key={key} href={`#/${key}`} aria-current={page === key ? 'page' : undefined}>{t(zh, en)}</a>)}</nav>
        <div className="aside-foot">
          {ONLINE && <p>{t('線上示範版。你輸入的資料只存在這個瀏覽器，可以放心操作。', 'Online demo. What you enter stays in this browser, so feel free to try anything.')}</p>}
          <a href="https://github.com/JameLnwza/manufacturing-erp" target="_blank" rel="noopener">{t('原始碼（GitHub）', 'Source on GitHub')}</a>
          <button onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}>{lang === 'zh' ? 'English' : '繁體中文'}</button>
          <button onClick={() => confirm(t('重設後，你輸入的資料會全部清除，回到初始的示範工廠。確定嗎？', 'This erases everything you entered and rebuilds the demo factory. Continue?'))
            && act('/demo/reset', {}, t('示範資料已重設', 'Demo data has been reset'))}>{t('重設示範資料', 'Reset demo')}</button>
        </div>
      </aside>
      <main>{view()}</main>
      <div role="status">{/* A popover, so messages stay visible above an open dialog. */}
        {toast && <div key={toast.n} popover="manual" ref={el => { el?.showPopover(); }} className={toast.bad ? 'toast bad' : 'toast'}>{toast.text}<button onClick={() => setToast(null)} aria-label={t('關閉', 'Dismiss')}>✕</button></div>}</div>
    </ShellContext>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
