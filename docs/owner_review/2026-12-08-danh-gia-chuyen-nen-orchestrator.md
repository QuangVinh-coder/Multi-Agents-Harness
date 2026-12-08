# Báo cáo đánh giá thử nghiệm nền Orchestrator (`D:\Harness-Orchestrator-Lab`)

Báo cáo này tổng hợp kết quả chạy thử thực tế bản `agent-orchestrator` trên Windows để Owner quyết định có chuyển hẳn sang nền này hay giữ nền Tauri + React + Node hiện tại.

---

## 1. Những gì đã chạy thật trên bản thử

- **Clone & tạo nhánh riêng:** Đã clone `https://github.com/OrchestratorInc/agent-orchestrator` tại commit **`3bb5062fc20b2333f6114b79158c98ac6b9982b0`** (`Apache-2.0`) sang `D:\Harness-Orchestrator-Lab`, nhánh `spike/harness-integration`. Repo gốc `D:\Multi-Agents-Harness` được giữ nguyên chỉ đọc.
- **Build thành công Go daemon (`ao-spike.exe`):** Tải Go `1.27.4` tự động và biên dịch sạch (`exit 0`).
- **Chạy thật Go daemon cô lập (`AO_DATA_DIR`, `AO_PORT=13102`):**
  - Mở dự án Git thử (`demo-repo`) -> `GET /api/v1/projects` trả về `demo-repo`.
  - Đổi cài đặt xoay tài khoản (`PATCH /api/v1/settings/account-handoff` `enabled: true`) -> `GET /api/v1/settings` xác nhận lưu bền vững `accountHandoff: true`.
  - Đọc `/api/v1/usage/report?days=7` (`200 OK`), `/api/v1/usage/limit-windows` (`200 OK`), `/api/v1/sessions` (`200 OK`).
- **Frontend (`Electron + React`):** Sau khi cài & build `packages/product-ui` (`78ms`) và `frontend`, chạy `tsgo --noEmit` đạt **0 lỗi** và `vite build --config vite.renderer.config.ts` build xong **9.613 modules (`1m 51s`)**.
- **Test cơ chế xoay acc (`Move to another account at a usage limit`):**
  - Bộ test service tài khoản (`internal/service/agentaccounts`) **PASS (`0.396s`)**.
  - Bộ test xoay acc khi chạm limit (`internal/service/chat`, lọc `AccountHandoff|UsageLimit`) **PASS (`30.258s`)**.

## 2. Những lỗi nền & Xung đột nghiêm trọng phát hiện trên Windows

1. **Xung đột `POL-02` (Đọc tệp OAuth token của Antigravity):**
   - Upstream (`agy_folders.go:112-141`) ép lưu token ra đĩa (`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true`) và **đọc trực tiếp tệp `antigravity-oauth-token`** bằng `os.ReadFile`. Điều này **trái trực tiếp** với quy tắc `POL-02` (`os.read == 0`) của Harness.
2. **Lỗi Windows Developer Mode (Symlink fail):**
   - Bộ test `internal/adapters/agentaccount` **FAIL** trên Windows thường (`A required privilege is not held by the client`) do `agy_folders.go` và `codex.go` dùng `os.Symlink` chia sẻ lịch sử với thư mục gốc. Nếu người dùng Windows chưa bật Developer Mode thì tính năng đa tài khoản Antigravity/Codex của upstream **không chạy được**.
3. **Lỗi test đường dẫn Windows (`handoff_history_files_test.go`):**
   - FAIL vì ghép ổ đĩa `C:` vào tên thư mục con.
4. **Xung đột đóng gói & trọng lượng:**
   - Bản gốc dùng **Electron + `better-sqlite3` + Go daemon + Expo Mobile**, nặng hơn nhiều so với **Tauri + WebView2** vừa dựng và phá vỡ quy định **Windows Portable `0 node_modules`** trong `AGENTS.md` §2.
5. **Thiếu nghiệp vụ cốt lõi của Harness:**
   - Upstream **chưa có** phân vai 9 role, khóa `candidateRevision` SHA-256, `QA_PASS`/`CTO_APPROVE`, `5-Strategy Anti-Loop Ledger` (`BR-024`) và xoay theo thứ tự ưu tiên tách riêng từng hãng (`Codex` vs `Antigravity`).

## 3. Cách chạy bản thử & Cách quay lại bản cũ

- **Chạy Go daemon bản thử trên dữ liệu cô lập (PowerShell):**
  ```powershell
  $env:AO_DATA_DIR = "$env:TEMP\ao-lab-test"
  $env:AO_PORT = "13102"
  D:\Harness-Orchestrator-Lab\ao-spike.exe daemon
  ```
- **Chạy Electron dev UI bản thử:**
  ```powershell
  cd D:\Harness-Orchestrator-Lab\frontend
  npm run dev
  ```
- **Quay lại bản Harness Tauri hiện tại (bất cứ lúc nào):**
  ```powershell
  cd D:\Multi-Agents-Harness
  npm run desktop:run
  ```

## 4. Đề xuất cho Owner: Có nên chuyển hẳn sang nền Orchestrator không?

**Khuyến nghị: KHÔNG nên chuyển hẳn toàn bộ sang nền Electron + Go của Orchestrator; nên GIỮ nền Tauri + React + Node.js 24 hiện tại của `D:\Multi-Agents-Harness` và tiếp tục tham khảo/port các phần UI + ý tưởng hay từ `D:\Harness-Orchestrator-Lab`.**

**Lý do cốt lõi:**
1. Bạn đã có **~40.000 dòng backend Node.js 24** với đầy đủ nghiệp vụ khó nhất (`POL-02` `os.read == 0`, WSL2 đa tài khoản Antigravity, 9 role, `QA_PASS`/`CTO_APPROVE` SHA-256, `BR-024`, Portable `0 node_modules`, Mobile PWA + LAN/Tailscale QR) và **33 bộ test đã kiểm định** — cộng thêm **Tauri + WebView2** nhẹ hơn Electron rất nhiều.
2. Nếu chuyển hẳn sang nền Orchestrator, bạn sẽ phải **port lại toàn bộ cổng kiểm định Harness sang Go**, đồng thời phải **viết lại adapter Antigravity** (bỏ đọc `antigravity-oauth-token` và bỏ symlink cần Developer Mode trên Windows) và đánh mất lợi thế nhẹ của Tauri + Portable `0 node_modules`.
3. Ngược lại, **giữ `D:\Harness-Orchestrator-Lab` làm repo tham khảo sống** là rất đáng giá để port có chọn lọc: cơ chế `SessionInterfaceTransitionDrain` (giữ phiên & retry 1 lần khi hết quota rồi fallback `AutoResume`), UX chi tiết của `SessionsBoard`, `UsageSpend` và `Settings`.
