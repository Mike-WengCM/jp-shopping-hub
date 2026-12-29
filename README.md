# 日本購物清單 × Outlet 價格追蹤（GitHub Pages + Supabase）

整合「**旅伴共用日本購物清單**」與「**Michael Kors / Coach Outlet 日本官網價格追蹤**」的全免費跨裝置 Web App（支援 PC 與手機 PWA）。

- **全站免費資源**：GitHub Public Repo + GitHub Pages + Supabase Free Tier + GitHub Actions（免綁信用卡、避開 Neon / Render / Vercel）。
- **旅伴零門檻操作**：只打名稱、貼網址或直接貼手機分享文字（無論貼在「商品名稱」或「商品網址」欄皆自動萃取連結與預填標題，自動展開短網址並細分 HTTP 阻擋／逾時原因；Edge Function 支援日文編碼 `Shift_JIS`/`EUC-JP`、主商品 JSON-LD 正序解析、Meta／`__NEXT_DATA__` 與 Shopify `.js` 多語系路徑＋變體＋幣別防護，並支援在新增與編輯視窗手動重抓）、手機拍照選圖、**手機「貼上圖片」按鈕讀取剪貼簿圖片**（新增與編輯皆支援，含 HTML `&amp;` 解碼與無副檔名 CDN 圖網址辨識）、電腦 `Ctrl + V` 貼截圖／拖曳上傳，以及 Android PWA 系統分享直接匯入（Web Share Target，網址抓取與 AI 辨識依來源追蹤不互相覆蓋）都能立刻儲存；輸入時會自動偵測相似／重複商品並溫和提醒，並支援將特定商品設為 **「🔒 僅自己可見」**（資料庫 RLS 與私有圖床雙層隔離，旅伴完全看不到該商品與圖片）並內建 **防窺模式**（開啟或離開超過 2 分鐘回來自動隱藏私密項目、金額、重複提醒與 Outlet 已在清單標記，點擊頁首「防窺隱藏中・N 件（顯示）」才會顯示）；卡片支援快速調整數量（`− / +`）與 `qty > 1` 單價顯示、可折疊「已購買」區塊、依對象統計與 ¥5,500 免稅門檻參考，逛街時可點擊商品縮圖全螢幕放大並切換 **「店員大圖模式」**（白底純淨大圖隱藏價格、備註與操作鈕並支援點擊放大／還原），手機版採用固定底部導覽列、右下角單一快速新增鈕（FAB）、精簡首屏與 iOS 16px 防縮放、編輯視窗 Sticky Footer，單手逛街查清單更順手。
- **深色／淺色模式、離線唯讀與即時同步**：自動偵測系統外觀並支援手動切換記憶；支援 Supabase Realtime 增量即時同步與切回頁面自動靜默更新，斷網時自動載入上次同步的離線唯讀快取（拆分為購物清單與 Outlet 獨立儲存，並由 Service Worker 快取核心前端 CDN 模組與已上傳商品簽章圖片，登出時自動清除圖片快取，地下街／藥妝店完全沒訊號也能開啟並顯示照片）；補齊 iOS `apple-touch-icon` 與 PNG PWA 圖示；提供 **標籤氣泡（Tag Chips）** 自由管理對象與商品分類標籤，並支援一鍵帶入即時 JPY → TWD 參考匯率。
- **Outlet 自動連動與智慧分類**：爬蟲同步 MK／Coach 商品與圖片到前端商品牆（針對小皮件與包款原圖比例最佳化顯示、MK 商品圖自動套用 Shopify CDN `width=480`/`160` 縮圖參數並支援前端失敗自動重試與點擊重載、Coach／MK 多色商品皆優先改連有庫存色款與對應圖片、支援顯示多色有貨色數、頁首「官網額外活動」公告條與額外／滿件折扣試算標籤且不覆寫原特價、以品牌膠囊顯示精簡最近更新時間、卡片角標標記「已在清單」避免重複加入、支援分批載入與搜尋防抖），提供滿版搜尋列＋整齊雙欄篩選面板與「清除篩選」、**品牌＋9 大品項分類篩選**（後背包、斜背包／胸包、托特包、皮夾／零錢包等）、**中文關鍵字搜尋日文品名**（相容注音輸入法）；「價格異動」頁籤優先採用最新商品圖（避免舊快照 404），支援依異動類型／品牌／品項分類篩選、**預設「只看目前有庫存」並可切換檢視歷史（已缺貨／下架會淡化並標示「曾補貨」與現況標籤）**、台灣時區時間顯示、**降幅最大與價格排序**、直式商品縮圖與小皮件比例修正、手機版精簡橫排卡片與分批載入（含浮動回到頂部鈕），並可直接「＋清單」加入購物清單（系統會依個別登入帳號／裝置記住預設對象，不與旅伴互相干擾），同時以 Supabase `jp_outlet_products` 作為價格歷史單一來源，內建分類完整度保護與 40% 下架安全閥，並自動清理超過 90 天的歷史價格異動紀錄。
- **短期旅遊可備份歸檔**：內建一鍵匯出完整 **ZIP 備份（含清單 JSON 與全部上傳圖片，支援並行傳輸、進度顯示、匯入自動去重與失敗清理）** 與 **CSV（含公式注入防護）**，回國後可放心停用排程或刪除 Supabase 專案釋出免費額度，下次出國 5 分鐘復活。

---

## 目錄結構

```text
├── .github/workflows/
│   ├── deploy_pages.yml        # 自動部署 web/ 至 GitHub Pages
│   └── daily_scrape_mk.yml     # 每日 09:00 執行 MK 爬蟲並同步至 Supabase（兼保活）
├── supabase/
│   ├── schema.sql              # 一鍵建表、RLS 權限與私有圖床 SQL
│   └── functions/
│       ├── fetch-url-meta/     # Edge Function：貼網址自動抓取商品標題與封面圖
│       └── analyze-product-image/ # Edge Function：貼圖自動 AI 辨識品名、分類、日幣價格與備註
├── web/                        # 零建置靜態前端（PWA + ES Modules）
└── scraper/                    # Outlet 爬蟲（MK Shopify API + Coach Playwright）
```

---

## 一、Supabase 新手建置教學（約 5～10 分鐘）

### 步驟 1：建立 Supabase 專案
1. 前往 [Supabase](https://supabase.com/)，使用 GitHub 帳號登入（完全免費、不需信用卡）。
2. 點擊 **New project**：
   - **Name**：例如 `jp-shopping-hub`
   - **Database Password**：設定一組強密碼並記下來（僅備用）。
   - **Region**：選擇離台灣／日本最近的節點，例如 `Northeast Asia (Tokyo)` 或 `Southeast Asia (Singapore)`。
3. 等待約 1～2 分鐘專案初始化完成。

### 步驟 2：執行資料庫初始化腳本（`schema.sql`）
1. 在 Supabase 左側選單點 **SQL Editor** → **New query**。
2. 打開本專案的 `supabase/schema.sql`，**全選複製並貼上**到 SQL Editor。
3. 點擊右下角 **Run**，看到 `Success` 即完成建表（`jp_shopping_items`、`jp_outlet_products`、`jp_outlet_price_changes`、`jp_app_settings`）、RLS 全站鎖定權限、角色 `GRANT` 授權（相容新版 `sb_publishable_` / `sb_secret_` 金鑰）、私有圖床 `jp-shopping-images` 與 Realtime 即時同步設定。

### 步驟 3：關閉公開註冊並建立你與旅伴的帳號
為了確保只有你與旅伴能看和改清單，不開放陌生人註冊：
1. 左側選單點 **Authentication** → **Sign In / Providers**（或 **Providers** → **Email**）。
2. 將 **Allow new users to sign up** 關掉（或於 **Authentication → Settings** 關閉新用戶註冊），並點 **Save**。
3. 左側選單點 **Authentication** → **Users** → **Add user** → **Create new user**：
   - 分別為自己與旅伴建立帳號（填入 Email 與密碼，並勾選 **Auto Confirm User**，這樣不用收驗證信即可直接登入）。

### 步驟 4：取得 3 個連線金鑰
前往左側選單 **Project Settings（齒輪）** → **API**（或 **Data API / API Keys**）：
1. **Project URL**（格式如 `https://xxxxxxxx.supabase.co`）→ 對應 `SUPABASE_URL`
2. **anon / public key**（或 Publishable Key）→ 對應 `SUPABASE_ANON_KEY`
3. **service_role key**（或 Secret Key）→ 對應 `SUPABASE_SERVICE_ROLE_KEY`（**機密！絕對不可貼進前端或公開程式**）

### 步驟 5：部署 `fetch-url-meta` Edge Function（貼網址自動抓圖功能）
> 若暫時略過此步驟，網頁仍可正常貼網址、傳圖片與使用所有功能，只是貼網址時不會自動預填標題與圖片。

最簡單的方式是直接在 **Supabase Dashboard** 部署（免裝額外 CLI）：
1. 左側選單點 **Edge Functions** → **Deploy a new function** → 選擇 **Via Editor**。
2. Function 名稱務必填寫：**`fetch-url-meta`**。
3. 打開本專案 `supabase/functions/fetch-url-meta/index.ts`，全選貼入編輯器中。
4. 確認右側設定中 **Enforce JWT Verification** 保持開啟（或預設即可，程式內也有雙重驗證登入狀態），點擊 **Deploy function** 即完成！

*(進階補充：若習慣用 CLI，也可執行 `supabase functions deploy fetch-url-meta`)*

### 步驟 6（選用）：部署 `analyze-product-image` Edge Function（貼圖 AI 自動辨識）
> 若暫時略過此步驟，所有貼圖、拍照、上傳與儲存功能皆正常運作，只是不會自動辨識圖片文字。

1. 前往 [Google AI Studio](https://aistudio.google.com/) 取得免費的 **Gemini API Key**。
2. 在 Supabase Dashboard → **Edge Functions → Secrets** 新增一筆 Secret：
   - Name：`GEMINI_API_KEY`
   - Value：貼上你的 Gemini API Key
   - （選填）如需指定模型，可新增 `GEMINI_MODEL`（預設為 `gemini-3.5-flash-lite`）
3. 在 **Edge Functions** → **Deploy a new function** → **Via Editor**：
   - Function 名稱務必填寫：**`analyze-product-image`**
   - 打開本專案 `supabase/functions/analyze-product-image/index.ts`，全選貼入編輯器中。
   - 保持 **Enforce JWT Verification** 開啟，點擊 **Deploy function** 即完成！
4. **運作與隱私說明**：
   - 在新增區貼上／選擇／拖曳／分享圖片後，會自動在背景呼叫 AI 辨識並補齊「商品名稱、分類、圖中明確標示的日幣價格與備註」（絕不會覆蓋你已手動輸入的文字）。
   - 若勾選「**🔒 僅自己可見**」，不會自動送出圖片到雲端辨識，仍可由本人手動點選「AI 辨識」。
   - 編輯視窗內也提供「AI 辨識」按鈕供手動補齊空白欄位。

---

## 二、GitHub Public Repo 與 GitHub Pages 設定

### 步驟 1：推送至 GitHub Public 倉庫
```bash
git init
git add .
git commit -m "feat: initial jp shopping list and outlet tracker"
git branch -M main
git remote add origin https://github.com/<你的帳號>/<你的倉庫名稱>.git
git push -u origin main
```
> 提醒：`.gitignore` 已排除 `.env`、`scraper/service_account.json` 與 `web/config.local.js`，推送前請確認沒有誤放任何金鑰檔案。

### 步驟 2：設定 GitHub Repository Secrets
前往 GitHub 倉庫的 **Settings → Secrets and variables → Actions → New repository secret**，新增以下項目：

| Secret 名稱 | 必填 | 說明 |
| :--- | :---: | :--- |
| `SUPABASE_URL` | 必填 | Supabase Project URL |
| `SUPABASE_ANON_KEY` | 必填 | Supabase anon / publishable key（給前端用） |
| `SUPABASE_SERVICE_ROLE_KEY` | 必填 | Supabase service_role key（僅給 MK 爬蟲寫入資料庫用） |
| `TELEGRAM_BOT_TOKEN` | 選填 | 保留原爬蟲 Telegram 日報用 |
| `TELEGRAM_CHAT_ID` | 選填 | 保留原爬蟲 Telegram 日報用 |
| `DISCORD_WEBHOOK_URL` | 選填 | 保留原爬蟲 Discord 日報用 |
| `GOOGLE_SHEET_ID` | 選填 | 保留原爬蟲 Google 試算表用 |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | 選填 | Google 服務帳戶 JSON 內容 |

### 步驟 3：啟用 GitHub Pages
1. 前往 GitHub 倉庫 **Settings → Pages**。
2. **Build and deployment → Source** 選擇 **GitHub Actions**。
3. 前往 **Actions** 頁籤，點擊 **Deploy Web App to GitHub Pages** → **Run workflow** 手動觸發一次部署。
4. 完成後會顯示網站網址（`https://<你的帳號>.github.io/<你的倉庫名稱>/`），把這個網址與帳號密碼傳給旅伴就能馬上使用！

---

## 三、本機測試與 Coach 爬蟲排程

### 1. 本機預覽前端網頁（免裝 Node.js）
```powershell
python -m http.server 8000 --directory web
```
打開瀏覽器前往 `http://localhost:8000`，展開登入畫面下方的「連線設定」，填入 `SUPABASE_URL` 與 `SUPABASE_ANON_KEY` 即可直接測試。

### 2. 本機執行 Outlet 爬蟲（Coach / MK）
```powershell
cd scraper
pip install -r requirements.txt
playwright install chromium
```
複製 `scraper/.env.example` 為 `scraper/.env`，填入 `SUPABASE_URL` 與 `SUPABASE_SERVICE_ROLE_KEY`（若要同步 Google 試算表，另將 `service_account.json` 放進 `scraper/`；其餘 Telegram / Discord 皆為選填），即可執行：
```powershell
# 只跑 Coach（本機建議）
python main.py --brand coach --once

# 只跑 Michael Kors（支援全自動 Shopify API 抓取）
python main.py --brand mk --once

# 同時跑 Coach + Michael Kors
python main.py --brand all --once
```
- **雲端排程（MK）**：GitHub Actions（`daily_scrape_mk.yml`）已設定每天 **台灣時間 09:00（UTC 01:00）** 自動執行一次，並附加 `--check-stale coach --stale-hours 36` 檢查 Coach 同步狀態（超過 36 小時未更新會發送 Telegram／Discord 提醒，不影響 MK 執行結果）；由於已改以 Supabase 作為價格歷史單一來源，Actions 不再每日自動 commit `price_history_mk.json`（僅在發現新活動分類時更新 `discovered_urls_mk.json`）。也可在 GitHub 倉庫 **Actions** 分頁手動點 **Run workflow** 立即執行。若短時間內手動重跑多次觸發官網 `429` 限流，間隔數分鐘再試即可。
- **開機＋每日定時補跑（Coach，一天最多自動跑一次）**：
  MK 交由 GitHub Actions 排程或手動執行；本機排程預設只跑 Coach（避免本機 IP 觸發 MK `429` 限流，且 Coach 實測 `HEADLESS=true` 與 `headless=new` 都會被 Akamai `403` 阻擋，需維持 `HEADLESS=false`，程式已阻擋圖片／字型／媒體載入以降低負擔）。專案提供 `scraper/run_on_boot.ps1`（等待網路連線就緒、每日成功執行後寫入當日標記避免重複執行、記錄 Log 至 `scraper/logs/` 並自動清理 14 天前舊檔）與 `scraper/setup_startup_task.ps1`（同時註冊「登入後延遲 60 秒」與「每日 `10:00` 錯過即補跑 `StartWhenAvailable`」雙觸發條件）：
  ```powershell
  # 註冊 Windows 排程（預設登入延遲 60 秒 + 每日 10:00 補跑，只跑 Coach）
  powershell -ExecutionPolicy Bypass -File scraper/setup_startup_task.ps1

  # 若想調整每日定時時間
  powershell -ExecutionPolicy Bypass -File scraper/setup_startup_task.ps1 -DailyTime 20:00

  # 若想立即手動測試（加上 -Force 可忽略「今日已執行」標記）
  powershell -ExecutionPolicy Bypass -File scraper/run_on_boot.ps1 -Brand coach -Force

  # 若要移除排程
  powershell -ExecutionPolicy Bypass -File scraper/setup_startup_task.ps1 -Unregister
  ```

### 3. 執行爬蟲單元測試
```powershell
# 在專案根目錄執行：
python -m unittest discover -s scraper/tests -t scraper -v

# 若終端機目前位於 scraper/ 資料夾內，改執行：
python -m unittest discover -s tests -v
```

---

## 四、旅伴超簡單操作指南（可複製給旅伴看）

1. **加到手機主畫面**：用手機瀏覽器（iPhone 用 Safari、Android 用 Chrome）打開網址 → 點「分享／選單」→「加入主畫面」，之後就像 App 一樣直接點開。
2. **登入一次即可**：輸入分配好的 Email 與密碼，手機會自動記住登入狀態。
3. **隨手新增要買的東西（4 種方式任選 1 種就行）**：
   - **剪貼簿貼圖 / 拍照 / 拖曳**：在手機從相簿或網頁「拷貝影像」後，點新增／編輯內的 **「貼上圖片」** 按鈕即可直接讀取剪貼簿圖片（iOS Safari 會跳出原生貼上確認氣泡）；也支援「選擇圖片 / 手機拍照」、電腦 `Ctrl + V` 或拖曳圖片上傳，Android 安裝 PWA 後更可直接從其他 App 按「分享 → 日本購物清單」。
   - **貼網址 / 分享文字**：在商品網址欄貼上連結（或手機「分享」複製的一整段文字＋網址），系統會自動萃取出網址並盡量抓品名、封面圖與日幣單價；改貼新網址時會自動替換先前帶入的標題、封面圖與單價（不會覆蓋你手動改過的文字），也可按右側「重抓」手動重試。
   - **只打名字**：直接輸入名稱（例如 `合利他命 270錠`），點一下分類按鈕再按「＋ 加入清單」就完成（若清單中已有相似或同網址商品會主動提醒；不想給旅伴看到的驚喜或私人清單可勾選 **「🔒 僅自己可見」**，在 Outlet 頁也可開啟「🔒 私密加入」，預設開啟防窺模式隱藏私密項目，需要查看時再點頁首「🙈 防窺隱藏中（顯示）」）。
4. **在日本店裡找貨與微調數量**：點一下清單上的商品小圖，會全螢幕放大圖片並顯示數量、價格與備註，還可直接在放大視窗點「標記已買」；卡片內可直接點 `− / ＋` 增減數量（大於 1 件時自動顯示單價），沒訊號時也會自動顯示上次同步的離線快取清單。
5. **買完打勾、分帳統計與免稅門檻**：買到後點「標記已買」，商品會自動移到下方可折疊的「已購買」區並計算總花費台幣；上方可展開「依對象統計與免稅參考」查看每人待買／已買金額與距離 ¥5,500 免稅門檻差額，需要刪除商品可於「編輯」視窗底部雙重確認刪除以避免誤觸。
6. **自訂旅程、匯率、標籤與私密備份**：進入 **「設定與備份」** 可一鍵帶入即時 JPY → TWD 參考匯率、修改預設旅程名稱（預設勾選同步更新所有「待購買」商品的旅程標籤，且不影響「已購買」歷史紀錄），並用標籤氣泡自由新增／刪除「誰要買」對象與「商品分類」標籤（支援輸入後按 Enter 或一次貼上多個逗號／頓號分隔的標籤），按「儲存設定」就會同步給所有旅伴；匯出 ZIP／CSV 時也可勾選是否包含「🔒 僅自己可見」項目。

---

## 五、回國歸檔、釋出免費資源與下次復活 SOP

### 回國後（整理並釋出 Supabase 名額）
1. 打開網站進入 **「設定與備份」** 分頁，點擊 **「一鍵匯出完整備份（ZIP 含圖片）」**，將 `.zip` 檔妥善存到電腦或 Google Drive（可順便按「匯出試算表格式 CSV」留存花費紀錄）。
2. 到 GitHub 倉庫 **Actions** → 點 **Daily Outlet Price Scraper (Michael Kors)** → 右上角 `...` → **Disable workflow**（並關閉本機 Windows 工作排程器的 Coach 任務）。
3. 若想將 Supabase 免費活躍專案名額讓給其他專案使用：到 Supabase Dashboard → **Project Settings → General → Delete project** 刪除專案（資料與圖片都已在你的 ZIP 備份裡）。

### 下次出國前（5 分鐘復活）
1. 在 Supabase 建新專案 → 到 SQL Editor 執行 `supabase/schema.sql` → 關閉公開註冊並建帳號 →（選用）部署 `fetch-url-meta`。
2. 到 GitHub 倉庫 **Settings → Secrets** 更新 `SUPABASE_URL`、`SUPABASE_ANON_KEY`、`SUPABASE_SERVICE_ROLE_KEY`。
3. 在 GitHub Actions 重新執行一次 **Deploy Web App to GitHub Pages**，並 **Enable** MK 爬蟲排程。
4. 登入網站進入 **「設定與備份」** → 上傳上次的 `.zip` 備份檔（可輸入新的旅程名稱如 `2027 東京行`），所有常買清單與圖片立刻回來！

---

## 六、開發進度與近期更新

- **2026-12-29｜Outlet 圖片載入修正（方案 1A）與 MK／Coach 額外／滿件折扣追蹤**
  - **圖片載入與破圖防護（方案 1A）**：
    - 確認 MK 偶發破圖主因為 Shopify CDN 批次換圖刪除舊檔名造成 404（非網頁程式碼壞掉）；`daily_scrape_mk.yml` 維持每日台灣時間 `09:00` 執行一次。
    - 「價格異動」頁籤縮圖與放大燈箱改為優先讀取最新商品圖（`matchedProd?.image_url || c.image_url`），避免持續吃到異動當時的舊快照 404 網址。
    - 新增 `optimizeOutletImageUrl()`（`web/js/utils.js`）：MK Shopify CDN 圖片於商品牆自動帶 `width=480`、價格異動縮圖帶 `width=160`（實測單張約 244 KB → 43 KB），放大燈箱維持原圖。
    - 前端 `<img>` 錯誤事件改為延遲 800ms 自動重試 1 次（若有縮圖參數則退回原圖網址）；仍失敗時改顯示可點擊的「圖片無法載入／點擊重試」佔位提示（避免嵌套按鈕）。
  - **額外折扣與滿件折追蹤（頂部公告條＋商品卡試算標籤，不覆寫 `sale_price`）**：
    - **MK 爬蟲（`scraper/mk_api.py`）**：零新增套件依賴（使用內建 `HTMLParser`），每次僅多抓 1 次首頁 HTML 解析 `#ruffruff-order-bonus-discount-campaigns` 結構化活動 JSON 與 `.announcement-bar__message`；以活動層級 `startsAt`／`endsAt` 判斷進行中狀態（忽略舊 `display.endsAt` 殘留日期）、排除公休／出貨等營運通知，並複用 `/collections.json` 建立 collection ID 對照與跨分類商品所屬紀錄，依規則產出 `promo_note`（含折後試算價，不影響原特價與降價比對）。
    - **Coach 爬蟲（`scraper/scraper.py`）**：擴充 `PROMO_CALLOUT_KEYWORDS`（`点以上`、`まとめ買い`、`さらに`、`カート`、`円引` 等並支援全形數字／`％`），補讀 `pickedProps.promotionData.orderLevelPromoCallout`、`promotionalCallouts`、`badgingContentSlots` 與已開啟頁面 DOM 的全站促銷橫幅，條件型／滿件折扣僅寫入 `promo_note` 與試算價而不覆寫 `sale_price`。
    - **共用輔助與同步保護（`scraper/utils.py`、`models.py`、`supabase_uploader.py`、`main.py`）**：全站活動公告直接寫入現有 `jp_app_settings`（key 為 `outlet_promos_mk`、`outlet_promos_coach`，**免改資料表結構**）；當次活動來源讀取失敗時（如 MK 首頁短暫 429）自動保留既有公告與商品 `promo_note`，不覆寫清空。
    - **前端展示與離線快取（`web/js/state.js`、`outletView.js`、`app.js`、`styles.css`、`sw.js`）**：Outlet 頁首新增「官網額外活動」公告條（支援 Realtime 更新、自動過濾過期 `ends_at`、無活動時隱藏）；商品卡將 `promo_note` 依 `｜` 拆為多顆獨立標籤並保護 `約¥XX,XXX` 手機雙欄不斷行、不橫向溢出；離線快取同步納入 `outletPromos`，Service Worker 升級為 `jp-shop-shell-v20`。
  - **驗證**：爬蟲單元測試擴充並全數通過（**39/39**），完成真實 MK 首頁 HTML 離線解析驗證（精準辨識 2 則進行中活動並排除過期／營運通知）與 Playwright Chromium 手機（390×844 深色模式）截圖與 ES module 載入驗證（零 Console／Page 錯誤、`mobileOverflow: false`）。

- **2026-12-26｜Stitch UI/UX 全面審查與實作優化（修復手機底部導覽、無障礙、店員純淨大圖、編輯 Sticky Footer、對比度與排版細節）**
  - **P0 關鍵修正**：
    - **修復手機版底部導覽列遭 `backdrop-filter` 鎖死在頂部的問題**：將 `.topbar` 的 `background` 與 `backdrop-filter: blur(10px)` 移至 `.topbar::before`（`z-index: -1`），解除 `position: fixed; bottom: 0` 的 `.nav-segmented` 被關在頂部遮蔽 Logo／圖示按鈕的 CSS 規範陷阱，並透過 Playwright 實測確認底部導覽列精準固定於視窗最底端。
    - **補齊全域 `:focus-visible` 鍵盤焦點環與導覽語意**：移除表單欄位單純 `outline: none`，於 `css/styles.css` 全域加上 `2px` 焦點外框（被 `overflow: hidden` 裁切的縮圖／數量鈕改採 `outline-offset: -2px`）；主導覽改用 `<nav>`＋`aria-current="page"`，Outlet 次分頁補齊 `role="tab"`、`aria-controls` 與 `role="tabpanel"`，編輯／燈箱彈窗補齊 `aria-labelledby`。
  - **P1 手機逛街與跨頁體驗升級**：
    - **放大觸控熱區**：手機版 `.qty-step-btn` 調升至 `36×36px`、`.item-actions`／`.change-card-add`／`.outlet-actions .btn`／`.quick-chip`／`.filter-mobile-toggle`／頂部圖示鈕皆調升至 `40px`、關閉按鈕 `40–42px`，精巧移除鈕 `.preview-clear-btn`／`.tag-chip-remove` 補上透明 `::after` 擴展熱區。
    - **Lightbox「店員大圖模式」與點擊縮放**：新增 `#btn-lightbox-clerk-mode` 切換白底純淨大圖（隱藏價格、台幣、備註、原網址與「標記已買」防店員誤觸），並支援點擊圖片放大／還原（`190%` 捲動檢視）。
    - **購物清單首屏精簡與桌面表單順手化**：手機版在新增區收合且無草稿時隱藏頂部重複的「隨手記一筆」展開條，保留右下角單一 FAB（點開後自動顯示、有草稿時維持顯示避免遺失）；桌面版將高頻欄位「日幣單價」「數量」移出 `<details>` 直接置於表單主區。
    - **編輯商品 Modal Sticky Footer 與防誤刪**：`.modal-card-edit` 改為固定標題／底部「儲存變更」按鈕、內容區獨立捲動；手機版 `分類／日幣單價／數量` 調整為「分類全寬＋單價／數量並排」；「誰要買」改以標籤藥丸優先、自訂文字輸入收進預設折疊的 `<details>`；「刪除商品」移至分隔線上方並與主按鈕拉開距離。
    - **防窺提示與 Outlet 一致性**：防窺隱藏膠囊改顯示隱藏件數（`🙈 防窺隱藏中・N 件（顯示）`）並加上統計金額不含私密項目的 tooltip；Outlet 私密加入的 Toast 同步提醒可點擊頁首顯示；商品牆缺貨商品按鈕由 `.btn-primary` 降階為次要外框 `＋候補`；價格異動外連標題補上 `↗` 圖示提示。
  - **P2 對比度、排版換行與細節打磨**：
    - 移除 `.is-bought`、`.is-stale` 整卡 `opacity: 0.72`（改採語意色階與圖片灰階，確保小字對比度符合 WCAG AA），`.change-thumb-btn` 底色改用 `var(--outlet-img-bg)` 適配深色模式；最小徽章／時間戳字級統一提升至 `0.75rem`。
    - 修正價格異動卡「曾補貨」badge 折行（補齊 `white-space: nowrap; flex-shrink: 0;`）、Outlet 商品牆品牌／品項／庫存分 span 避免單字孤行、購物清單卡片 `.item-price-row` 改為固定雙層價格槽位＋右側對齊數量調整鈕。
    - 編輯視窗價格／數量與設定頁匯率補齊 `inputmode="numeric"`／`inputmode="decimal"`；設定頁防窺開關補註「變更會即時自動儲存」且手機版「儲存設定」改滿寬；離線橫幅補齊最後同步時間；Service Worker 升級為 `jp-shop-shell-v19`。
  - **驗證**：通過 `scraper` 單元測試（35/35）及 Playwright Chromium 手機（390×844 淺／深色）與桌面（1280×840）實機驗證與截圖檢查，零 Console／Page 錯誤。

- **2026-12-26｜購買清單抓取與離線圖片全面升級（網址解析準確度、防競態覆蓋、長截圖 AI 清晰度、離線簽章圖快取）**
  - **Edge Function `fetch-url-meta` 解析與防護強化**（請記得至 Supabase Dashboard 重新貼上部署 `fetch-url-meta` 與 `analyze-product-image`）：
    - **JSON-LD 修正**：改為文件正序 DFS 走訪並跳過 `isRelatedTo`/`isSimilarTo` 等推薦關聯欄位（避免誤抓頁面尾端推薦商品），`offers` 嚴格限定於 `Product`/`ProductGroup` 節點內；補齊 `application/ld+json; charset=utf-8` 匹配、`priceSpecification` 陣列支援，並依 `InStock` → 未標示 → `OutOfStock` 順序取價。
    - **Shopify `.js` 與幣別安全**：支援 `/ja/products/...`、`/collections/.../products/...` 路徑與 `?variant=<id>` 指定變體價格／圖片，並可從回應標頭偵測 Shopify（含 HTML 403/503 時退回 `.js`）；Meta／JSON-LD／`__NEXT_DATA__`／Shopify 皆補齊幣別驗證，避免非日幣頁面誤標為 `¥`。
    - **相容性與雜訊清理**：HTML 讀取上限提升至 `1.5 MB`、改為分段與總計 `10s` timeout、重導向期間保留同主機 Cookie；先移除註解／`<template>`／`<script>`／`<style>` 再掃描 Meta；單趟 `decodeHtmlEntities` 防止雙重解碼；新增 `__NEXT_DATA__` 後備、`og:title` 尾端站名清理、細分錯誤碼（403/429/404/503、非 HTML、逾時、無資料）與 `image_insecure`（`http://` 封面圖）標記；兩支 Edge Function 同步補齊 `isBlockedHostname` 對 `localhost.` 尾點與 `100.64.0.0/10`、`198.18.0.0/15` 等保留網段的封鎖，並於 `analyze-product-image` 錯誤回應補上 `http_status`。
  - **前端防競態、短網址展開與剪貼簿／貼圖強化**：
    - `autoFilledMeta`／`editAutoFilledMeta` 改採來源追蹤（`url`／`share`／`ai`），避免同時分享網址與圖片或先後操作時互相覆蓋（允許 `url` 升級 `share` 標題提示，不互蓋 `ai` 與手動內容）；`handleEditFetchMeta` 與 `handleAnalyzeEditImage` 補齊請求序號與商品 ID 檢查，防止切換編輯商品時舊回應串資料。
    - 採用 `fetch-url-meta` 回傳的 `resolved_url` 展開短網址（如 `amzn.asia`、`a.r10.to`，含 HTTP 阻擋／無資料時仍展開，並排除登入頁重導向）；`canonicalizeProductUrl` 統一 `http/https`、`www.`，改以**黑名單**去除追蹤參數與 Outlet `variant`／`frp`（預設保留各站商品識別參數如 `saleid`、`colorid`、`id`、`sku`、`hinban` 等，避免不同商品共用 `/product` 路徑時誤判重複）。
    - 在「商品名稱」欄誤貼分享文字／網址時自動搬移網址至網址欄並觸發抓取；細分 Edge Function 錯誤提示（401／404／5xx／網站阻擋）；剪貼簿 `extractImgSrcFromHtml` 補上 HTML `&amp;` 解碼，`isLikelyImageUrl` 支援 `format=`／`fm=` 與常見無副檔名圖床 CDN；長型手機截圖送 AI 辨識改用 `compressImageForAnalysis`（長寬比 ≥ 1.6 時長邊上限提高至 `2048px`）保留小字清晰度，並於壓縮完成送出前二次檢查私密勾選狀態（勾選私密時中止自動背景辨識）。
  - **離線簽章圖片快取與資料同步防護**：
    - `supabaseClient.js` 將簽章圖片網址快取持久化至 `localStorage`（離線時允許沿用過期網址作為快取鍵），`web/sw.js`（升級至 `jp-shop-shell-v18`）新增 `jp-shop-images-v1` 快取並以去除 `?token=` 的正規化路徑存取（上限 200 張），斷網重開 PWA 也能顯示已上傳商品照片，登出與刪除商品時同步清除。
    - `loadAllData` 補齊序號防重入與進行中樂觀更新合併保護（避免蓋掉切換已買／加減數量），購物清單分頁按重整時不再每次強制重抓整份 Outlet 商品牆（超過 5 分鐘或空陣列才重抓），`jp_outlet_price_changes` 查詢上限調升至 `300` 筆，Realtime 刪除目前放大預覽商品時自動關閉燈箱提醒。
  - **驗證**：以 Playwright Chromium 完成 ES 模組載入、`sw.js` 語法、`fetch-url-meta` 解析邏輯單元測試、`compressImageForAnalysis` 長截圖壓縮尺寸（`1290×2796` → `945×2048`）及 4 項前端互動流程測試（名稱欄抽網址與短網址展開、HTTP 503 錯誤與短網址展開、AI 與網址防覆蓋、編輯視窗防串資料），全數通過。

- **2026-12-25｜Outlet 爬蟲全面優化（防誤下架、防漏跑、提速 2x、多色與額外折扣、Supabase 單一歷史來源）**
  - **下架保護與完整度檢查（防誤判）**：`ScrapeRunResult` 新增 `incomplete_targets` 與 `failed_watched_keys`；MK 與 Coach 分頁中途失敗、總數不符或達頁數上限皆標記為不完整並跳過該分類下架標記；`supabase_uploader.py` 新增 40% 安全閥（單次待下架超過合格上架數 40% 且達 10 筆以上時暫停下架並發送 Telegram／Discord 警告）；`price_tracker.py` 同步保留失敗與不完整分類紀錄。
  - **Coach 漏跑防護與逾期監控**：`setup_startup_task.ps1` 新增每日固定時間觸發（預設 `10:00`，搭配 `StartWhenAvailable` 錯過即補跑），與登入觸發並存並透過 `run_on_boot.ps1` 每日標記避免重複執行；`main.py` 新增 `--check-stale <brand> --stale-hours <hours>`，並於 `daily_scrape_mk.yml` 加入 `--check-stale coach --stale-hours 36`，超過 36 小時未更新即推播提醒。
  - **Coach API 提速與輕量化（實測 41s → 18.5s）**：`/api/get-shop` 每頁 `sz` 由 `32` 調升至 `200`（Men's Handbags 119 筆、Wallets 50 筆各只需 1 次請求）；Playwright 改以 `page.route` 阻擋 `image`/`font`/`media`（保留 JS/CSS 確保 Akamai 正常放行）。註：實測 `headless=True` 與 `headless=new` 皆會觸發 Akamai `403`，故維持 `HEADLESS=false`。
  - **額外折扣與多色庫存追蹤**：`models.py` 新增 `available_colors`、`total_colors`、`promo_note`（同步輸出至 CSV 與 Google 試算表 J/K 欄，並更新 `supabase/schema.sql` 選用欄位，`supabase_uploader.py` 遇未遷移的 `PGRST204` 會自動退回相容欄位寫入）；Coach 解析 `variantsOnSale`／`promotionPrice`／`promoPDP` 額外折扣與多色有貨數；MK 改以 `option1` 統計色數並優先連到最低價有貨色款（`?variant=<id>`）與對應變體圖片；前端商品牆與大圖燈箱顯示多色有貨色數與額外折扣標籤，並更新 Service Worker 快取版本（`jp-shop-shell-v16`）。
  - **Coach 關注商品直抓與 sitemap 探索強化**：關注商品直抓改從 Next.js `__next_f` `pricingInfo` 補回原價與額外折扣（實測 `Ethan Large Brief CEF41` 已可取回原價 `¥82,500`），並依 `?frp=` 呼叫 `/api/inventory?vgId=...` 查驗指定色即時庫存；新分類探索改讀 `/sitemap_index.xml` → `/sitemap_2-category.xml`（排除已監控子路徑，失敗時自動退回首頁掃描），實測成功探索到 `clearance`、`coach-reserve` 等 16 個男性包款／皮夾分類。
  - **Supabase 成為價格歷史單一來源**：`main.py` 在已設定 Supabase 時優先從 `jp_outlet_products` 載入歷史基準（含近 14 天內下架項目）且不再覆寫本機 JSON（僅於未設定或查詢失敗時退回本機 JSON）；移除 `daily_scrape_mk.yml` 每日自動 commit `price_history_mk.json`（保留新活動探索結果的 `discovered_urls_mk.json`）。
  - **測試驗證**：爬蟲單元測試擴充並全數通過（35/35），完成 Coach／MK／Supabase 唯讀實機驗證。

- **2026-12-22｜Outlet 補貨現況比對、手機排版修正與彈窗關閉圖示一致化**
  - **修正手機版「🔒 私密加入」排版跑版**：調整 `@media (max-width: 720px)` 下 `.outlet-subbar-controls` 撐滿整列並改用 `justify-content: space-between`（移除殘留的 `margin-left: auto`），讓「🔒 私密加入」貼齊左側、「＋清單歸屬」貼齊右側並統一高度（`38px`）。
  - **價格異動補貨與現況準確度升級**：
    - 前端即時比對商品牆最新庫存狀態（`getOutletChangeCurrentStatus`），新增 **「只看目前有庫存」** 篩選開關並**預設開啟**；取消勾選檢視歷史紀錄時，已售完／下架項目會以淡化灰階樣式呈現，補貨標籤改顯示 **「曾補貨」** 並加註 **「目前已缺貨」／「目前已下架」** 標籤（點擊縮圖的大圖燈箱亦同步顯示最新狀態）。
    - 修正異動紀錄 `recorded_at` 由 UTC 轉為台灣時間（`Asia/Taipei`）顯示，並精簡同價補貨顯示（不再重複顯示 `¥33,000 → ¥33,000`）。
    - Coach 爬蟲 `_coach_product_to_item` 若預設色缺貨但其他顏色仍有庫存，優先改連有庫存色的商品網址與圖片（並補齊單元測試 `scraper/tests/test_coach_scraper.py`）；MK 排程依需求維持每日執行一次。
  - **彈窗關閉按鈕改為一致的 `×` 圖示**：將放大燈箱（`#close-lightbox`）與編輯商品彈窗（`#close-edit`）右上角文字按鈕統一改為 `36×36px` 圓形 SVG `×` 圖示按鈕（保留 `aria-label`、`title` 與鍵盤焦點），避免長標題折行擠壓按鈕；更新 Service Worker 快取版本（`jp-shop-shell-v15`）。
- **2026-12-19｜貼圖 AI 自動辨識商品資訊（方案 A：Gemini Vision Edge Function）**
  - **新增 `analyze-product-image` Edge Function**：透過 Supabase Secret `GEMINI_API_KEY` 呼叫 Gemini Interactions API（預設 `gemini-3.5-flash-lite`、`store: false` 避免雲端保留對話），支援前端壓縮圖 base64 與剪貼簿圖片網址（含 SSRF 防護），以 JSON Schema 結構化回傳繁體中文 `title`、`category`（限定為現有分類標籤）、圖中明確標示的 `price_jpy`（不猜測市價）與找貨 `note`。
  - **前端自動補齊與防覆蓋保護**：新增區貼上／拍照／拖曳／分享圖片後自動於背景辨識並補齊空白或前次自動填入欄位（自動展開「更多細節」顯示辨識出的價格與備註，並同步觸發重複提醒與台幣試算）；勾選「🔒 僅自己可見」時不自動送出雲端，改由手動點擊「AI 辨識」；編輯視窗同步提供手動「AI 辨識」按鈕，並更新 Service Worker 快取版本（`jp-shop-shell-v14`）。
- **2026-12-18｜價格異動縮圖比例修正與手機長清單瀏覽優化**
  - **直式縮圖與小皮件構圖修正**：修正價格異動 `.change-thumb-btn`（及購物清單 `.item-thumb-btn`）在 CSS Grid 隱式列高下撐開 MK 直式商品圖造成下半部被裁切的問題，改採 `position: relative`＋絕對定位 `object-fit: contain` 白底置中顯示，並套用 `.is-slg` 皮夾／卡夾特寫裁切與破圖 fallback。
  - **手機版長清單瀏覽與篩選升級**：手機版價格異動卡片重構為精簡橫排（縮圖＋精簡資訊＋右側 `＋清單`，單卡高度減半、單屏可瀏覽筆數翻倍）；新增「品項分類」篩選（支援中文別名搜尋）與排序（最新異動／降幅最大／價格低到高／價格高到低），手機端改為快速類型標籤（`全部／降價／補貨`）＋可收合篩選面板；加入分批載入（預設 30 筆，提供「載入更多異動」與「顯示全部」）與右下角浮動「回到頂部 ↑」按鈕，並更新 Service Worker 快取版本（`jp-shop-shell-v13`）。
- **2026-12-17｜「🔒 僅自己可見」私密清單隔離（方案 A）**
  - **資料庫與圖床雙層隔離（`supabase/schema.sql`）**：`jp_shopping_items` 新增 `is_private` 欄位與可見性索引，更新 RLS Policy 讓私密項目僅建立者本人（`created_by = auth.uid()`）可讀寫刪；Storage `jp-shopping-images` 針對 `private/{userId}/...` 路徑套用本人限定存取規則。
  - **前端跨頁支援與防窺保護**：新增、編輯（僅建立者可切換）、Outlet「🔒 私密加入」皆支援設定私密項目；切換公開／私密會自動搬移 Storage 圖片路徑；篩選器新增「全部／共用／僅自己可見」，Realtime 同步額外防呆過濾；新增 **防窺模式**（於設定頁「帳號與裝置狀態」可切換自動隱藏，預設開啟或離開頁面逾 2 分鐘自動隱藏私密項目、總金額、對象統計、重複提醒與 Outlet「已在清單」角標，頁首提供一鍵顯示／隱藏切換）；ZIP／CSV 匯出與還原同步保留 `is_private`（設定頁可切換是否匯出私密項目），並更新 Service Worker 版本（`jp-shop-shell-v12`）。
- **2026-12-17｜手機剪貼簿貼圖、單手瀏覽體驗與離線／功能全面升級**
  - **手機剪貼簿貼圖與多途徑上傳**：新增／編輯視窗加入「貼上圖片」按鈕（同步呼叫 `navigator.clipboard.read()` 相容 iOS Safari／Android Chrome，並支援 HTML `<img>` 與圖片網址備援）；同步支援桌機拖曳圖片上傳，以及 Android PWA 系統分享（`manifest.webmanifest` `share_target` + `sw.js` 攔截處理）。
  - **圖片壓縮強韌性與儲存清理修正**：`imageUtils.js` 補齊 `Image` 載入備援並於 JPEG fallback 先鋪白底避免透明圖變黑底；修正編輯視窗「讀取網址」覆蓋封面圖時保留原 `image_path` 供儲存時正確刪除 Storage 舊圖。
  - **手機介面與防誤觸最佳化**：手機版將主分頁移至底部導覽列並調整輸入字級為 `16px` 防止 iOS 自動縮放；觸控裝置開啟編輯視窗不主動彈出虛擬鍵盤；購物清單與 Outlet 篩選改為快速狀態標籤＋可折疊進階篩選面板；新增右下角浮動「＋」鈕（FAB）與「已購買」區塊一鍵折疊；將刪除動作移入編輯視窗底部並改為雙重確認防誤刪。
  - **逛街實用功能擴充**：新增「依對象統計與 ¥5,500 免稅門檻參考」摺疊面板、數量 > 1 時顯示單價、放大燈箱顯示數量／價格／備註並可直接「標記已買」、新增商品時即時偵測重複項目提醒、Outlet「價格異動」補齊類型／品牌／關鍵字篩選與縮圖／一鍵「＋清單」、設定頁新增「即時匯率」帶入鈕。
  - **PWA 與離線可靠性**：補齊 `apple-touch-icon.png` 與 `192/512` PNG 圖示；將 `localStorage` 離線快取拆分為購物清單與 Outlet 獨立鍵值避免配額互相影響；更新 `sw.js`（`jp-shop-shell-v10`）將 `esm.sh` 核心相依模組納入離線快取。
- **2026-12-16｜手機版與全站 UI/UX 全面優化**
  - **Outlet 最近更新膠囊化**：將跨行長字串改為不換行品牌狀態膠囊（`Coach MM/DD HH:MM`、`MK MM/DD HH:MM`），完整時間保留於 tooltip。
  - **搜尋與篩選面板重構（方案 A）**：購物清單與 Outlet 追蹤改用獨立卡片面板，搜尋欄滿寬搭配放大鏡圖示、自訂下拉選單並排為整齊 2 欄 Grid、套用條件時高亮邊框，補齊 Outlet「清除篩選」按鈕並修正 `[hidden]` 顯示問題；`只看有庫存` 改為膠囊開關。
  - **手機版操作體驗提升**：修正 Outlet「＋清單歸屬」手機錯位、收合購物清單「隨手記一筆」面板（剪貼簿貼圖會自動展開）、價格異動紀錄於手機改為卡片式排版、購物卡片將價格與數量按鈕整合同一列並加大觸控目標、Outlet 卡片改為標題 2 行截斷與圖片右上角「已在清單」角標。
  - **細節與一致性**：Topbar 手機版精簡為圖示按鈕並將登出收納至「設定與備份」避免誤觸、編輯視窗「誰要買」改用點選膠囊、Toast 適配手機底部安全區域、柔化深色模式 Outlet 商品圖底色，並更新 PWA Service Worker 快取版本（`jp-shop-shell-v9`）。
- **2026-12-15｜帳號預設對象、網址抓取與同步機制強化**
  - 依帳號／裝置記住預設「誰要買」對象並於 Outlet 頁提供「＋清單歸屬」切換。
  - 貼上新網址自動覆蓋先前自動填入的中繼資料；變更預設旅程時可同步更新「待購買」商品；Edge Function 改用原生 fetch 驗證登入狀態並強化離線快取與 Windows 開機排程腳本。
- **2026-12-14｜前端模組化、標籤氣泡管理與 Outlet 智慧分類**
  - 前端拆分為模組化結構（`state.js`、`views/*`），新增「設定與備份」Tag Chips 編輯器與 9 大 Outlet 品項分類。
