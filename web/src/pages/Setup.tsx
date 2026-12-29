import { useRef, useState } from 'react';
import { api, FormModal, Load, Page, qty, Table, Tag, useBusy, useData, useMeta, useName, useShell, useT, type Field, type Row } from '../lib.tsx';

/** Excel in Taiwan often saves CSV as Big5, so accept both encodings. */
async function readCsv(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) throw new Error('xlsx');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('big5').decode(bytes); }
}
export async function downloadCsv(table: string, name: string) {
  const { csv } = await api(`/export/${table}`);
  const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }));
  Object.assign(document.createElement('a'), { href: url, download: `${name}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function Setup() {
  const t = useT();
  const { act, say } = useShell();
  const meta = useMeta();
  const partners = useData<Row[]>('/partners');
  const centers = useData<Row[]>('/work-centers');
  const settings = useData('/settings');
  const reasons = useData<Row[]>('/reasons');
  const holidays = useData<Row[]>('/holidays');
  const [form, setForm] = useState<{ what: 'partner' | 'center' | 'name' | 'reason' | 'holiday'; row?: Row } | null>(null);
  const [busy, run] = useBusy();
  const file = useRef<HTMLInputElement>(null);
  const target = useRef<[string, string]>(['', '']);
  const name = useName();
  const contact = (r?: Row): Field[] => [{ key: 'tax_id', label: t('統一編號', 'Tax ID'), value: r?.tax_id, optional: true }, { key: 'phone', label: t('電話', 'Phone'), value: r?.phone, optional: true }, { key: 'address', label: t('地址', 'Address'), value: r?.address, optional: true }];
  const remove = (path: string, name: string) => confirm(t(`確定刪除「${name}」？`, `Delete "${name}"?`)) && act(path, {}, t('已刪除', 'Deleted'), 'DELETE');

  const tables: [string, string, string, boolean][] = [
    ['partners', t('客戶與供應商', 'Customers and suppliers'), t('先匯入，料件才能指定供應商', 'Import first, so items can name a supplier'), true],
    ['work_centers', t('工作站', 'Work centers'), '', true],
    ['items', t('料件', 'Items'), t('料號相同就更新，不同就新增', 'Same SKU updates, new SKU adds'), true],
    ['bom', 'BOM', t('檔案裡有的母件，整份 BOM 會被取代', 'Replaces the whole BOM of each parent in the file'), true],
    ['routing', t('途程', 'Routing'), t('檔案裡有的料號，整份途程會被取代', 'Replaces the whole routing of each item in the file'), true],
    ['stock', t('庫存數量', 'Stock quantities'), t('當作盤點：帳上數量會調整成檔案裡的數字', 'Works as a count: book quantity is set to the file'), true],
    ['holidays', t('假日', 'Holidays'), t('只要加國定假日；週六日本來就不算工作天', 'Public holidays only; weekends are already off'), true],
    ['sales', t('銷售訂單', 'Sales orders'), '', false], ['purchases', t('採購單', 'Purchase orders'), '', false],
    ['production', t('工單', 'Work orders'), '', false], ['ledger', t('庫存異動帳', 'Stock ledger'), '', false],
  ];
  return (
    <Page title={t('基本資料與備份', 'Setup and backup')}>
      <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={async e => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        const [table, label] = target.current;
        try {
          const csv = await readCsv(f);
          if (confirm(t(`把「${f.name}」匯入${label}？只要有一列錯誤，就全部不會匯入。`, `Import "${f.name}" into ${label}? If any line is wrong, nothing is imported.`))) {
            await run(() => act(`/import/${table}`, { csv }, r => t(`已匯入 ${r.count} 列`, `Imported ${r.count} lines`)));
          }
        } catch { say(t('這是 Excel 活頁簿。請在 Excel 選「另存新檔」→「CSV UTF-8」再匯入。', 'This is an Excel workbook. Use Save As, CSV UTF-8, then import that file.'), true); }
      }} />
      {meta?.live && <section>
        <div className="section-head"><h2>{t('我的工廠', 'My factory')}</h2><span>{settings.data?.factory_name ?? t('尚未命名', 'Not named yet')}</span><button onClick={() => setForm({ what: 'name' })}>{t('修改', 'Edit')}</button></div>
        {meta.error ? <p className="banner bad" role="alert">{t('自動備份失敗：', 'Automatic backup failed: ')}{meta.error}</p>
          : <p>{t(`上次自動備份：${meta.last ?? '尚未備份'}。執行中有異動時，每 10 分鐘備份一次，每天保留一份，共保留 60 天。`, `Last automatic backup: ${meta.last ?? 'none yet'}. While running, changes are backed up every 10 minutes, one file per day, kept for 60 days.`)}</p>}
        <p className="muted">{t('備份位置：', 'Backup folder: ')}<code>{meta.backupDir}</code><br />{t('備份和資料在同一台電腦上，硬碟壞掉會一起消失。請每週下載一份，存到雲端或隨身碟。', 'Backups are on this same computer. Download one every week and keep it in the cloud or on a USB drive.')}</p>
        <div><a className="button primary" href="/api/backup">{t('下載完整備份', 'Download full backup')}</a></div>
      </section>}
      <section>
        <div className="section-head"><h2>{t('客戶與供應商', 'Customers and suppliers')}</h2><button onClick={() => setForm({ what: 'partner' })}>{t('新增', 'Add')}</button></div>
        <Load of={partners}>{() => partners.data!.length ? <Table label={t('客戶與供應商', 'Partners')} head={[t('類別', 'Kind'), t('代碼', 'Code'), t('名稱', 'Name'), t('電話', 'Phone'), t('地址', 'Address'), '']}>
          {partners.data!.map(p => <tr key={p.id}><td><Tag tone={p.kind === 'CUSTOMER' ? 'run' : 'idle'}>{p.kind === 'CUSTOMER' ? t('客戶', 'Customer') : t('供應商', 'Supplier')}</Tag></td><td>{p.code}</td><td>{p.name}</td><td>{p.phone}</td><td className="wrap">{p.address}</td>
            <td className="row-actions"><button onClick={() => setForm({ what: 'partner', row: p })}>{t('修改', 'Edit')}</button><button className="quiet" onClick={() => remove(`/partners/${p.id}`, p.name)}>{t('刪除', 'Delete')}</button></td></tr>)}
        </Table> : <p className="empty">{t('還沒有客戶或供應商。', 'No customers or suppliers yet.')}</p>}</Load>
      </section>
      <section>
        <div className="section-head"><h2>{t('工作站', 'Work centers')}</h2><button onClick={() => setForm({ what: 'center' })}>{t('新增', 'Add')}</button></div>
        <Load of={centers}>{() => centers.data!.length ? <Table label={t('工作站', 'Work centers')} head={[t('代碼', 'Code'), t('名稱', 'Name'), [t('每日工時', 'Hours per day')], [t('每小時費率', 'Rate per hour')], '']}>
          {centers.data!.map(w => <tr key={w.id}><td>{w.code}</td><td>{w.name}</td><td className="n">{qty(w.hours_per_day)}</td><td className="n">{qty(w.rate)}</td>
            <td className="row-actions"><button onClick={() => setForm({ what: 'center', row: w })}>{t('修改', 'Edit')}</button><button className="quiet" onClick={() => remove(`/work-centers/${w.id}`, w.name)}>{t('刪除', 'Delete')}</button></td></tr>)}
        </Table> : <p className="empty">{t('還沒有工作站。即使只有一個人做，也先建立一個，例如「工作桌」。', 'No work centers yet. Even if you work alone, add one, such as "Bench".')}</p>}</Load>
      </section>
      <section>
        <div className="section-head"><h2>{t('假日', 'Holidays')}</h2><button onClick={() => setForm({ what: 'holiday' })}>{t('新增', 'Add')}</button></div>
        <p className="muted">{t('週六日本來就不算工作天。把國定假日和公司休假加進來，MRP 才不會排在那幾天。', 'Weekends are already off. Add public and company holidays so that MRP plans around them.')}</p>
        <Load of={holidays}>{() => holidays.data!.length > 0 && <ul className="chips">{holidays.data!.map(h => <li key={h.date}>{h.date} {h.name}<button className="quiet" aria-label={t(`刪除 ${h.date} ${h.name}`, `Delete ${h.date} ${h.name}`)} onClick={() => remove(`/holidays/${h.date}`, `${h.date} ${h.name}`)}>✕</button></li>)}</ul>}</Load>
      </section>
      <section>
        <div className="section-head"><h2>{t('不良與退貨原因', 'Reject and return reasons')}</h2><button onClick={() => setForm({ what: 'reason' })}>{t('新增', 'Add')}</button></div>
        <p className="muted">{t('報工、收貨和客戶退貨時可以選的原因。刪除後，舊紀錄仍會保留。', 'The choices when reporting scrap, receiving and taking returns. Past records keep their reason.')}</p>
        <Load of={reasons}>{() => <ul className="chips">{reasons.data!.map(r => <li key={r.id}>{name(r)}<button className="quiet" aria-label={t(`刪除 ${r.name}`, `Delete ${r.name_en}`)} onClick={() => remove(`/reasons/${r.id}`, name(r))}>✕</button></li>)}</ul>}</Load>
      </section>
      <section>
        <h2>{t('Excel 匯入與匯出（CSV）', 'Excel import and export (CSV)')}</h2>
        <p className="muted">{t('先匯出當範本，用 Excel 修改後，另存成「CSV UTF-8」再匯入。料號如果是 0 開頭，請先把那一欄設成文字格式，否則 Excel 會吃掉前面的 0。', 'Export first to get a template, edit it in Excel, save as CSV UTF-8 and import. If SKUs start with 0, format that column as text or Excel drops the zeros.')}</p>
        <Table label={t('匯入與匯出', 'Import and export')} head={[t('資料', 'Data'), t('說明', 'Notes'), '']}>
          {tables.map(([key, label, note, canImport]) => <tr key={key}><td><b>{label}</b></td><td className="wrap">{note}</td><td className="row-actions">
            <button onClick={() => downloadCsv(key, label).catch(e => say(t(e.zh, e.message), true))}>{t('匯出', 'Export')}</button>
            {canImport && <button disabled={busy} onClick={() => { target.current = [key, label]; file.current?.click(); }}>{t('匯入', 'Import')}</button>}</td></tr>)}
        </Table>
      </section>
      {form?.what === 'name' && <FormModal title={t('我的工廠', 'My factory')} intro={t('名稱和聯絡資料會印在出貨單和採購單上。', 'Printed on delivery notes and purchase orders.')} submit={t('儲存', 'Save')} onClose={() => setForm(null)}
        fields={[{ key: 'factory_name', label: t('名稱', 'Name'), value: settings.data?.factory_name ?? '' }, ...contact(settings.data)]} onSubmit={v => act('/settings', v, t('已儲存', 'Saved'))} />}
      {form?.what === 'partner' && <FormModal title={form.row ? t('修改資料', 'Edit') : t('新增客戶或供應商', 'Add customer or supplier')} submit={t('儲存', 'Save')} onClose={() => setForm(null)}
        fields={[...(form.row ? [] : [{ key: 'kind', label: t('類別', 'Kind'), type: 'select' as const, options: [['CUSTOMER', t('客戶', 'Customer')], ['SUPPLIER', t('供應商', 'Supplier')]] as [string, string][] }]),
          { key: 'code', label: t('代碼', 'Code'), value: form.row?.code, hint: t('簡短、不重複，例如 C001', 'Short and unique, such as C001') }, { key: 'name', label: t('名稱', 'Name'), value: form.row?.name }, ...contact(form.row)]}
        onSubmit={v => act(form.row ? `/partners/${form.row.id}` : '/partners', v, t('已儲存', 'Saved'), form.row ? 'PATCH' : 'POST')} />}
      {form?.what === 'reason' && <FormModal title={t('新增原因', 'Add reason')} submit={t('儲存', 'Save')} onClose={() => setForm(null)}
        fields={[{ key: 'name', label: t('原因', 'Reason'), hint: t('例如：縫線歪斜、色差', 'Such as: crooked seam, wrong shade') }]} onSubmit={v => act('/reasons', v, t('已儲存', 'Saved'))} />}
      {form?.what === 'holiday' && <FormModal title={t('新增假日', 'Add holidays')} submit={t('儲存', 'Save')} onClose={() => setForm(null)}
        fields={[{ key: 'name', label: t('名稱', 'Name'), hint: t('例如：元旦、春節', 'Such as: New Year') }, { key: 'date', label: t('日期', 'Date'), type: 'date' }, { key: 'until', label: t('到哪一天（連假才需要）', 'Until (for several days)'), type: 'date', optional: true }]}
        onSubmit={v => act('/holidays', v, t('已儲存，記得重跑 MRP', 'Saved. Run MRP again'))} />}
      {form?.what === 'center' && <FormModal title={form.row ? t('修改工作站', 'Edit work center') : t('新增工作站', 'Add work center')} submit={t('儲存', 'Save')} onClose={() => setForm(null)}
        fields={[{ key: 'code', label: t('代碼', 'Code'), value: form.row?.code }, { key: 'name', label: t('名稱', 'Name'), value: form.row?.name },
          { key: 'hours_per_day', label: t('每日可用工時', 'Hours available per day'), type: 'number', value: form.row?.hours_per_day ?? 8 },
          { key: 'rate', label: t('每小時費率（人工＋製造費用）', 'Rate per hour (labor and overhead)'), type: 'number', value: form.row?.rate ?? 0, hint: t('不知道可以先填 0，成本就只算材料。', 'Use 0 if unknown; cost will then be material only.') }]}
        onSubmit={v => act(form.row ? `/work-centers/${form.row.id}` : '/work-centers', v, t('已儲存', 'Saved'), form.row ? 'PATCH' : 'POST')} />}
    </Page>
  );
}

export function Postings() {
  const t = useT();
  const { act, lang } = useShell();
  const d = useData<Row[]>('/postings');
  const kinds: Record<string, string> = { RECEIPT: t('採購收貨', 'Receipt'), ISSUE: t('工單領料', 'Material issue'), REPORT: t('報工', 'Production report'), SHIPMENT: t('出貨', 'Shipment'), RETURN: t('客戶退貨', 'Customer return') };
  return (
    <Page title={t('過帳紀錄與沖銷', 'Postings and corrections')}
      note={t('收貨、領料、報工、出貨、退貨輸錯時，在這裡沖銷，再重新輸入正確的數字。原紀錄會保留，系統會加一筆相反的庫存異動，所以帳永遠查得到。沖銷要從最後一步往回做。',
        'If a receipt, issue, report, shipment or return was entered wrongly, reverse it here and enter it again. The original stays and an opposite stock entry is added. Undo the latest step first.')}>
      <Load of={d}>{() => d.data!.length ? <Table label={t('過帳紀錄', 'Postings')} head={[t('日期', 'Date'), t('類型', 'Type'), t('單據', 'Document'), t('料件', 'Item'), [t('數量', 'Quantity')], [t('退貨／報廢', 'Rejected or scrap')], t('原因', 'Reason'), '']}>
        {d.data!.map(p => <tr key={p.id} className={p.reversed_on ? 'done' : ''}><td>{p.date}</td><td>{kinds[p.kind]}{p.op && `：${lang === 'zh' ? p.op : p.op_en}`}</td><td>{p.ref}</td><td>{p.sku}</td><td className="n">{qty(p.good)} <small>{p.uom}</small></td><td className="n">{p.rejected ? qty(p.rejected) : ''}</td><td>{p.reason}</td>
          <td className="row-actions">{p.reversed_on ? <Tag tone="idle">{t('已沖銷', 'Reversed')}</Tag> : <button onClick={() => confirm(t(`沖銷 ${p.ref} 的${kinds[p.kind]}（${qty(p.good)}）？庫存會加一筆相反的異動。`, `Reverse this ${kinds[p.kind].toLowerCase()} on ${p.ref} (${qty(p.good)})? An opposite stock entry will be added.`)) && act(`/postings/${p.id}/reverse`, {}, t('已沖銷', 'Reversed'))}>{t('沖銷', 'Reverse')}</button>}</td></tr>)}
      </Table> : <p className="empty">{t('還沒有過帳紀錄。', 'No postings yet.')}</p>}</Load>
    </Page>
  );
}
