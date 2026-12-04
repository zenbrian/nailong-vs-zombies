# naiwa-mp：多人模式的「傳話站」Worker

多人模式（同一個 Wi-Fi、最多 4 人）需要一個小小的伺服器幫忙三件事：

1. **列房間**：只把「跟你同一個 Wi-Fi」（對外位址相同）的房間列出來
2. **房號**：建房時配一組 4 碼房號
3. **牽線**：轉送 WebRTC 連線資訊，連上之後遊戲資料直接在 Wi-Fi 裡傳，**不經過 Cloudflare**

所以流量只有列房間（每 3 秒一次）和牽線（每個人幾 KB），量很小，留在免費方案就夠。
這個 Worker 沒有任何遊戲邏輯，遊戲改版不用重新部署它。

```
mp-worker/
  src/hub.ts       房間列表／房號／牽線邏輯（Worker 與本地開發共用）
  src/worker.ts    Cloudflare Worker + Durable Object（WebSocket 休眠 API）
  src/devHub.ts    本地開發：掛在 vite dev 伺服器的 /mp/ws（vite.config.ts 會載入）
  wrangler.jsonc   部署設定（Worker Route：playnaiwa.com/mp/*）
```

## 本地開發

不用另外跑任何東西：`npm run dev` 時 vite 會自己在 `/mp/ws` 開一個本地傳話站（大家都算同一個 Wi-Fi）。

- 同一台電腦測：開兩個分頁，一個建房、一個加入
- 用手機測：`npx vite --host`，手機連同一個 Wi-Fi 打開終端機印出的 `Network` 網址

## 部署到 playnaiwa.com（要自己做一次）

需要 Cloudflare 帳號裡已經有 `playnaiwa.com` 這個網域（目前網站就在上面）。

1. 登入 Cloudflare（會開瀏覽器授權）：

   ```powershell
   npx wrangler login
   ```

2. 部署（在專案根目錄執行）：

   ```powershell
   npx wrangler deploy --config mp-worker/wrangler.jsonc
   ```

   第一次部署會建立 Durable Object `HubObject`，並把 Worker 掛到 `playnaiwa.com/mp/*`。

3. 確認：打開 <https://playnaiwa.com/mp/health>，看到 `ok` 就成功了。

4. 把 `multiplayer` 分支合併到 `cloudflare` 分支，網站重新建置後主畫面就會出現「多人遊戲」。

### 如果 Route 沒有自動建立

到 Cloudflare 後台 → `playnaiwa.com` → **Workers Routes** → 新增：

- Route：`playnaiwa.com/mp/*`
- Worker：`naiwa-mp`

### 費用與省額度設計

- Worker 跟 Durable Object 都在**免費方案**的額度內（免費方案只能用 SQLite 版 Durable Object，設定裡已經是），完全不用綁卡。
- 超過每日免費額度只會暫時開不了房，不會產生帳單。
- 省額度設計：
  - 房間存在 SQLite 並對 `(grp, hidden, started)` 建複合索引，列房間只掃描同一 Wi-Fi 的未開局房間，不掃描全球所有房間。
  - 房主連線保活用純文字 `ping`／`pong` 交由 Cloudflare `setWebSocketAutoResponse` 在邊緣回覆（不喚醒 DO、不寫資料庫）；房間欄位真的有變才寫入 SQLite。
  - 瀏覽房間列表在背景分頁自動暫停、閒置 1 分鐘降頻至 10 秒、5 分鐘後暫停（互動或切回分頁自動恢復）。
- 每條連線有簡單的頻率限制（10 秒最多 200 則訊息、每則最多 16 KB）。

## 連不上的時候

遊戲資料只走 Wi-Fi 直連，沒有經過伺服器的備援。下面這些情況會連不上，遊戲會提示「換一個 Wi-Fi 或開手機熱點」：

- 訪客網路、公共 Wi-Fi 常開「AP 隔離」，同一個 Wi-Fi 的裝置之間不能互連
- 公司或學校網路擋 WebRTC

列表裡看不到房間（例如同一台分享器上有人走 IPv4、有人走 IPv6）時，可以請房主唸房號，用「用房號加入」。
