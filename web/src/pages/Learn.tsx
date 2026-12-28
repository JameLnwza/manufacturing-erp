import { Page, useT } from '../lib.tsx';

export function Learn() {
  const t = useT();
  const steps: [string, string, string, string, string][] = [
    ['items/1', t('看懂產品結構', 'Read the product structure'), t('打開城市通勤車，看它的多階 BOM 和途程。一台車由哪些半成品組成？每個半成品又用了什麼料？', 'Open the city bike and read its BOM and routing. Which sub-assemblies does it need, and what goes into each?'), t('研發／工程', 'Engineering'), t('BOM 錯了會影響哪些部門？', 'If a BOM is wrong, which departments feel it?')],
    ['sales', t('接一張訂單', 'Take an order'), t('新增一張 20 台、三週後交貨的訂單。', 'Create an order for 20 bikes, due in three weeks.'), t('業務', 'Sales'), t('獨立需求和相依需求差在哪裡？', 'How do independent and dependent demand differ?')],
    ['mrp', t('執行 MRP', 'Run MRP'), t('重新計算，找到你的訂單，看它展開成哪些自製和採購建議。再處理標示「來不及」的項目。', 'Run it, find your order, and see the make and buy suggestions behind it. Then look at the late ones.'), t('生管／物管', 'Planning'), t('為什麼有庫存，MRP 還是建議採購？', 'Why would MRP suggest buying something you have in stock?')],
    ['capacity', t('確認產能', 'Check capacity'), t('看哪個工作站最忙。如果全部轉單，做得完嗎？', 'Find the busiest work center. If you convert everything, can it be done?'), t('生管', 'Planning'), t('產能超載時，你會怎麼處理？', 'What would you do about an overload?')],
    ['mrp', t('把建議轉成正式單據', 'Convert suggestions'), t('勾選一週內要開始的項目並轉單。自製變工單，採購變採購單。', 'Select what must start this week. Make becomes work orders, buy becomes purchase orders.'), t('生管／採購', 'Planning, purchasing'), t('為什麼不把所有建議一次全部轉單？', 'Why not convert everything at once?')],
    ['shortages', t('跟催缺料、調整排程', 'Chase parts, adjust the schedule'), t('找出今天要催的單，假設供應商回覆晚 3 天，更新交期。再到生產排程看哪張工單受影響，決定要不要改期。', 'Find what to chase and enter a date three days later. Then see on the schedule which job is hit, and decide whether to move it.'), t('物管／生管', 'Material and production control'), t('供應商說會晚三天，你接下來做什麼？', 'A supplier says three days late. What do you do next?')],
    ['purchasing', t('收貨與進料檢驗', 'Receive and inspect'), t('收一筆逾期的料，退掉 2 個不良品，再看庫存和未交量。', 'Receive an overdue line, reject 2 parts, and check stock and open quantity.'), t('採購／品保／倉管', 'Purchasing, quality, stores'), t('退貨的數量為什麼不能入庫？', 'Why must rejected parts stay out of stock?')],
    ['work', t('領料、生產、報工', 'Issue, build, report'), t('選一張不缺料的工單：下達、領料，再逐道工序報工。試著報廢 1 件。', 'Pick a work order with a full kit: release, issue, then report each operation. Try scrapping one.'), t('製造', 'Production'), t('缺料時，為什麼不先領有的料開工？', 'Why not start with a partial kit?')],
    ['work', t('檢查成本差異', 'Check the cost variance'), t('勾選「顯示已完工」，打開一張有報廢的工單，看實際成本為什麼高於標準。', 'Show closed orders, open one with scrap, and see why actual cost is above standard.'), t('成本會計', 'Cost accounting'), t('材料差異和人工差異各該找誰？', 'Who owns the material variance, and who owns labor?')],
    ['sales', t('出貨結案', 'Ship it'), t('庫存足夠後出貨，回到總覽看準時交貨率的變化。', 'Ship once stock is there, then see on-time delivery change on the overview.'), t('業務／倉管', 'Sales, stores'), t('準交率下降，你會先查哪三件事？', 'On-time delivery drops. What three things do you check first?')],
  ];
  return (
    <Page title={t('流程導覽：從接單到出貨', 'Guided tour: from order to shipment')}>
      <p className="lead">{t('照順序走一遍，就等於把工廠各部門的工作都做過一次。每一步都附一個值得思考的問題。', 'Follow these steps and you will have done each department’s job once. Every step ends with a question to think about.')}</p>
      <ol className="tour">{steps.map(([to, title, body, who, ask], i) => <li key={i}><h2><a href={`#/${to}`}>{title}</a><small>{who}</small></h2><p>{body}</p><p className="ask">{t('想一想：', 'Think about it: ')}{ask}</p></li>)}</ol>
    </Page>
  );
}
