# 製造業 ERP｜Manufacturing ERP

一套可實際操作的小型製造業 ERP，示範虛構自行車廠「晨風單車」從接單到出貨的完整流程。介面支援繁體中文與英文。

*A small, working manufacturing ERP for a fictional bicycle maker, covering order to shipment. The interface is available in Traditional Chinese and English.*

**[▶ 線上操作 / Live demo](https://jamelnwza.github.io/manufacturing-erp/)**：不需安裝或登入。資料只存在你的瀏覽器，可以放心操作，也能隨時重設。

![今日總覽](docs/dashboard.jpg)

## 功能

| 模組 | 內容 |
|---|---|
| 銷售 | 接單、分批出貨、逾期與可能遲交提醒 |
| MRP | 多階 BOM 展開、淨需求、批量、前置時間、安全庫存、需求追溯、例外訊息、供需明細表 |
| 缺料跟催 | 依開工順序分配庫存與在途量，列出該催的單、卡住的工單與受影響的訂單；更新供應商交期 |
| 排程 | 工單甘特圖與齊套日，依齊套日建議改期 |
| 產能 | 各工作站每週粗略產能（RCCP） |
| 採購 | 依供應商合併採購單、分批收貨、進料檢驗與退貨 |
| 生產 | 工單下達、齊套檢查與領料、逐道工序報工、報廢原因 |
| 庫存 | 異動帳、盤點、可用量 |
| 成本 | 標準成本逐階累加、工單材料與人工差異 |
| 更正 | 收貨、領料、報工、出貨都能沖銷；原紀錄保留，另記一筆相反的異動 |
| 基本資料 | 維護料件、BOM、途程、工作站、客戶與供應商，並以 CSV 匯入匯出 |

![MRP](docs/mrp.jpg)

![生產排程](docs/schedule.jpg)

## 在自己的電腦執行

需要 Node.js 24 以上，不需另外安裝資料庫。

```powershell
npm install
npm start
```

開啟 http://localhost:4100 。第一次啟動會自動建立示範資料。

### 用自己的資料

```powershell
npm run factory
```

開啟 http://localhost:4300 ，Windows 也可以直接雙擊 `start-my-factory.cmd`。它從空白資料開始，與示範資料完全分開，沒有重設按鈕。資料存在 `data/my-factory.db`；執行中有異動時每 10 分鐘自動備份，每天一份，保留 60 天。還原備份：先關閉 ERP，再執行 `npm run restore -- "備份檔路徑"`，原本的資料會另外保留。

其他指令：（測試）、`npm run typecheck`（型別檢查）。

## 設計重點

- **MRP 引擎是純函式**（`server/mrp.ts`）：不碰資料庫和時鐘，每條規則都能單獨測試。依低階碼（low-level code）排序，共用料件只會在所有上階需求到齊後計算一次。
- **庫存只增不改**：現有量永遠等於異動帳加總，資料庫 trigger 禁止修改或刪除帳目。
- **交易要嘛全成功，要嘛全不變**：例如工單缺一種料，就整套都不領。
- **工單保留當時的 BOM 與途程**：之後修改主檔，不會改寫歷史工單。
- **示範資料是模擬出來的**：約 10 週的工廠歷史，全部透過和介面相同的商業邏輯產生，測試會核對帳目與單據一致。

- **同一套邏輯，兩種執行方式**：本機版使用 Node.js 與 SQLite；線上版把同樣的程式和 SQLite（WebAssembly）放進瀏覽器。測試會確認兩者結果完全一致，全部通過才會部署。

技術：TypeScript、Node.js、Express、SQLite、sql.js、React、Vite、GitHub Actions。

```
server/  mrp.ts 計算引擎 · kitting.ts 齊套分析 · services.ts 交易 · queries.ts 查詢 · app.ts API · seed.ts 工廠模擬
web/     React 介面
test/    MRP、交易流程、沖銷、匯入匯出、備份、API 測試
docs/    截圖
```

## 已知範圍

適合一個人在一台電腦上管理庫存與生產。多人或公司正式營運前，請先留意以下限制：

- 沒有登入與權限：本機版預設只接受本機連線，線上版的資料不會跨裝置同步
- 沒有總帳、應收應付、發票與稅務
- 沒有批號／序號追溯與多倉
- MRP 假設產能無限，工作日只排除週末，不含國定假日
- 沒有採購價格差異；修改標準單價會直接重估現有庫存

本專案在 AI 協助下完成。
