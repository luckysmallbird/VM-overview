# VM Overview

以 Node.js 和 Bootstrap 製作的內部主機與服務管理網站。首頁在同一頁顯示所有有權查看的環境與部署關係。進入明細後，由使用者手動執行 SSH 查詢或服務健康檢查。主機群組和服務群組可以個別建立及批次執行。

## 本機啟動

準備 Node.js 18.15 或以上版本及 npm。在專案目錄執行以下指令。

```bash
npm ci
cp .env.example .env
openssl rand -hex 32
```

將產生的 64 位十六進位金鑰填入 `.env` 的 `CREDENTIAL_KEY`。既有憑證需要原金鑰解密。

用 Bash 建立第一個管理員。密碼須為 6 至 256 字元，經標準輸入交給初始化程式。

```bash
read -r -s -p '管理員密碼：' vm_admin_password
printf '\n'
printf '%s\n' "$vm_admin_password" | npm run init-admin -- admin
unset vm_admin_password
npm start
```

開啟 `http://127.0.0.1:35800`，使用剛建立的帳號登入。預設只在本機位址監聽。若既有的 `.env` 設了其他埠號，請把 `PORT` 更新為 `35800`。透過 HTTPS 提供時，將 `COOKIE_SECURE` 設為 `true`。

## 設定主機及服務

1. 在「管理 → 憑證」建立 SSH 密碼或 SSH 私鑰憑證。若目標主機的 `sudo` 需要密碼，再建立專用的 sudo 憑證。
2. 在「管理 → 跳板」登記各跳板，再在主機設定選擇跳板並調整順序。每個 SSH 端點都需要從可信來源取得其 SHA256 主機金鑰指紋。可由管理員在對應機器上以 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub -E sha256` 讀取 Ed25519 指紋。多種主機金鑰並存時，所填指紋需與該連線協商使用的主機金鑰一致。
3. 新增主機並選擇所屬環境、登入憑證和提權方式。需要免密碼 sudo 時，勾選「允許 sudo」並將 sudo 憑證留空。第一版的密碼認證支援 SSH password，提權支援 sudo，連續跳板需要允許 SSH TCP forwarding。
4. 在「管理 → 服務」新增服務，選擇所在主機。SSH 檢查填寫 systemd 單元名稱，HTTP 檢查填寫可由應用程式所在主機連線的完整 URL。
5. 在「主機」或「服務」執行查詢。要批次執行時，先建立相應類型的群組。HTTP 檢查將 2xx 視為成功，重新導向會呈現為異常結果。

命令模板由管理員維護。內建 Kernel、作業系統、CPU、磁碟及服務健康檢查模板。主機命令以已選定的遠端帳號執行，管理員可以在發布之前用範例輸出測試解析。

## 檔案與驗證

- 持久化資料預設存於 `data/`，包括帳號權限、主機及服務、各類群組、加密憑證和執行紀錄。第一版以單一應用實例集中寫入。若另設 `DATA_DIR`，請使用工作目錄外的路徑，或將該目錄加入 Git 忽略規則。
- `.env.example` 是可提交的環境變數範例。私人 `.env`、執行資料、依賴和日誌由 `.gitignore` 排除。
- Bootstrap CSS 使用固定版本的 jsDelivr 樣式及完整性校驗。專案內的共用樣式也提供基本版面，適用於 CDN 無法載入時。
- 請以實際環境驗證多層跳板、私鑰及提權設定。
