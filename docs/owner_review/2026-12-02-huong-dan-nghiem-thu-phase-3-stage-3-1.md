# Hướng dẫn nghiệm thu từng bước — Phase 3 · Chặng 3.1 (`Hybrid Desktop Core & Delta SSE`)

- **Phạm vi chặng:** Chặng 3.1 của [Master Plan cải tổ](../plans/2026-12-01-plan-harness-reform-master-plan.md) theo [Plan Chặng 3.1](../plans/2026-12-02-plan-phase3-stage-3-1-hybrid-desktop-and-delta-sse.md).
- **Revision đã ký độc lập kép (`QA_PASS` R3 + `CTO_APPROVE` R3 · `G1–G10` 10/10 PASS):**
  - Manifest `115` tệp SHA-256: `0F62B19E0708016FC4D9063B8EBE7B3692B9F25CEB7F704586201117A949D3D9`
  - Gói Windows Portable Clean-Room & Playwright Edge Portable dùng chung cùng `packageSha256`: `c6f7fa4c7c13c53f0747a471e1436d187870b41791a745bdb9d4ffaa3c1d13bc` (`0 node_modules`, `0` bước build runtime)
  - Biên bản kiểm định: [QA R3](../reviews/2026-12-02-stage-3-1-qa-r3.md) · [CTO R3](../reviews/2026-12-02-stage-3-1-cto-review-r3.md)
- **Nguyên tắc UAT cô lập:** Toàn bộ thao tác dùng thư mục dữ liệu tạm `%LOCALAPPDATA%\AH-Stage31-UAT` và cổng riêng `4791` — không đụng dữ liệu vận hành thật, không tự đốt quota AI.

---

## Phần A — Khởi chạy ứng dụng & Nghiệm thu giao diện Desktop thật

### Bước 0. Khởi chạy từ mã nguồn đã build tĩnh (`dist/`)

Mở PowerShell tại `D:\Multi-Agents-Harness` và chạy:

```powershell
$env:HARNESS_DATA_DIR = "$env:LOCALAPPDATA\AH-Stage31-UAT"
$env:PORT = "4791"
npm run build:frontend
node Tools/AgentHarness/src/server.mjs
```

Lấy mã đăng nhập cục bộ ở một cửa sổ PowerShell khác:

```powershell
Get-Content "$env:LOCALAPPDATA\AH-Stage31-UAT\owner_local_secret.key"
```

- **Tiêu chí PASS Bước 0:** Build `dist/` báo `built in ...ms` không lỗi; `Tools/AgentHarness/node_modules` không được tạo ra; mở `http://127.0.0.1:4791/` trên trình duyệt hiện trang đăng nhập **Agent Harness**; nhập mã cục bộ vào `#login-password` và bấm **Đăng nhập** → vào thẳng giao diện React 3-vùng (không lỗi Console).

### Bước 1. Giao diện Soft Navy Charcoal Dark Mode, Light Mode & Bố cục 3-vùng

1. Quan sát giao diện mặc định (Dark Mode **Soft Navy Charcoal**: nền tối xanh than dịu mắt, nút chính xanh ngọc `#53C7B7`).
2. Bấm nút **Đổi giao diện** (`theme-toggle`) để chuyển sang **Light Mode** rồi chuyển lại **Dark Mode**.
3. Kéo thanh chia dọc giữa Sidebar trái và Chat (`resize-sidebar`), kéo thanh chia dọc giữa Chat và Control Center phải (`resize-control`).
4. Thử bấm thu gọn/mở lại Sidebar (`toggle-sidebar`), thu gọn/mở lại Control Center (`toggle-control`), và thử nút mở rộng toàn màn hình Chat / Control Center (`fullscreen-chat` / `fullscreen-control`).
5. Nhấn **F5** (tải lại trang) và đăng nhập lại bằng mã cục bộ.

- **Tiêu chí PASS Bước 1:** Đổi Dark/Light mượt mà; kéo giãn, thu gọn, mở toàn màn hình hoạt động mượt trên cả 3 vùng; sau khi F5 và đăng nhập lại, theme và kích thước hai cột đã chọn được khôi phục đúng như trước F5.

### Bước 2. Chọn thư mục trên Windows thật (`F-05` · `RK-036` · **`UAT_PENDING · OWNER-ONLY`**)

> **Lưu ý kiểm định:** Đây là hạng mục duy nhất ở trạng thái `UAT_PENDING · OWNER-ONLY` (do luật `IDE-07` cấm AI tự bấm chuột trên hộp thoại GUI Windows desktop của Owner).

1. Ở Sidebar trái mục **Mở dự án**, bấm nút **Chọn thư mục trên Windows...** (`browse-project`).
2. Xác nhận hộp thoại File Explorer chuẩn của Windows bật lên ở **tiền cảnh (foreground)** phía trước trình duyệt.
3. Chọn một thư mục dự án đã biết trên máy (ví dụ `D:\Multi-Agents-Harness`) rồi bấm chọn.
4. Đối chiếu đường dẫn tự điền vào ô **Đường dẫn dự án** (`project-path`), sau đó bấm **Mở**.
5. Thử bấm lại **Chọn thư mục trên Windows...** rồi bấm **Cancel** để xác nhận không mất đường dẫn đang có và không hiện lỗi.

- **Tiêu chí PASS Bước 2:** Hộp thoại bật ngay ở foreground, đường dẫn điền khớp 100% thư mục đã chọn, dự án mở ra đúng tên cùng badge VCS/stack, và khi bấm Cancel không phát sinh lỗi hay treo tiến trình `powershell.exe`.

### Bước 3. Accounts & Usage (`% còn lại` căn phải, `ACC-09` click-only, thứ tự ưu tiên `#1 / #2`)

1. Ở cột trái, bấm **Accounts & Usage** (`nav-accounts-usage`).
2. Rê chuột (hover) qua biểu tượng/nút chi tiết trạng thái `ACC-09` trên thẻ tài khoản → **không tự bung popover/panel**.
3. Bấm chuột (click) vào nút `ACC-09` → mở đủ 4 nhãn (`AUTHENTICATED`, `CAPABLE`, `QUOTA`, `POLICY`); bấm lại lần nữa → đóng gọn.
4. Nếu có từ 2 hồ sơ trở lên, quan sát cột **`% còn lại`** căn thẳng bên phải trên từng thanh hạn mức, bấm nút **`↑ / ↓`** (hoặc kéo-thả) đổi vị trí `#1 ↔ #2`, nhấn **F5** và đăng nhập lại.
5. Quan sát nhóm nhà cung cấp tạm gác (Claude Code / Custom CLI) được xếp gập gọn cuối trang.

- **Tiêu chí PASS Bước 3:** Không có hiệu ứng hover tự bung `ACC-09`; chỉ mở/đóng khi click; `% còn lại` căn phải rõ ràng; thứ tự `#1 / #2` đổi ngay và giữ nguyên sau F5.

### Bước 4. Chat Composer, Tách Model đang chạy / lượt sau, Context Usage & Nút Thu gọn phản hồi Orchestrator (`OL-2026-12-02-A16`)

1. Quay lại khung **Chat**. Nhập một dòng vào ô soạn (`#composer-prompt`), nhấn **`Shift+Enter`** và **`Ctrl+Enter`** → xác nhận chỉ xuống dòng, **không gửi**.
2. Kiểm tra trên thanh trạng thái Composer tách rõ:
   - **`Đang chạy · ...`** (`running-model`) vs **`Lượt tiếp theo · ...`** (`next-model`),
   - **`Ngữ cảnh · ...`** (`context-usage`: hiển thị `Chưa có số liệu tin cậy` khi runtime không trả số liệu tin cậy, không lấy nhầm % quota tài khoản).
3. Trên các khối phản hồi của Orchestrator trong hội thoại, bấm nút **Thu gọn phản hồi** (`toggle-orchestrator-response-<messageId>`) → chỉ phần nội dung của phản hồi đó ẩn gọn, vẫn thao tác được Composer, Timeline và các phản hồi khác; bấm **Mở rộng phản hồi** → hiện lại nguyên văn đầy đủ.

- **Tiêu chí PASS Bước 4:** `Shift+Enter` và `Ctrl+Enter` xuống dòng; `Enter` gửi đúng 1 yêu cầu; nút Thu gọn/Mở rộng phản hồi Orchestrator hoạt động độc lập, giữ focus tại nút, nội dung giữ nguyên sau khi mở lại.

---

## Phần B — Kiểm chứng tự động hóa, SQLite `v28` & Windows Portable Clean-Room

Chạy lần lượt tại PowerShell (`D:\Multi-Agents-Harness`):

### B.1. Xác minh Cổng tiên quyết 2 (TypeScript AST scanner + `tsc --noEmit` + secrets)

```powershell
npm run typecheck:frontend
node Tools/AIControlPlane/scan_javascript_rules.mjs
node Tools/AIControlPlane/scan_secrets.mjs
```

- **Tiêu chí PASS B.1:**
  - `tsc --noEmit` thoát `0` (`0` lỗi).
  - `scan_javascript_rules.mjs` báo `0 blocker`, `0` vi phạm `BR-026` mới (giữ nguyên mốc `610` nợ cũ cho Chặng 3.4).
  - `scan_secrets.mjs` báo `CHẮC = 0 · NGHI VẤN = 0`.

### B.2. Xác minh SQLite `user_version = 28` (chế độ chỉ đọc `{ readOnly: true }`)

*(Chạy sau khi Bước 0 đã khởi chạy server tối thiểu 1 lần)*:

```powershell
node -e "import('node:sqlite').then(({ DatabaseSync }) => { const p = process.env.LOCALAPPDATA + '\\\\AH-Stage31-UAT\\\\harness_state.db'; const db = new DatabaseSync(p, { readOnly: true }); console.log(db.prepare('PRAGMA user_version').get(), db.prepare(\"SELECT name FROM sqlite_master WHERE type='table' AND name='chat_message_deltas'\").get()); db.close(); })"
```

- **Tiêu chí PASS B.2:** In ra `{ user_version: 28 }` và `{ name: 'chat_message_deltas' }`.

### B.3. Xác minh Delta SSE ($O(N)$), Phân phối tĩnh, Desktop Playwright Edge & Clean-Room Portable

```powershell
node --test Tools/AgentHarness/test/test_phase3_chat_message_deltas.mjs Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs Tools/AgentHarness/test/test_phase3_frontend_distribution.mjs Tools/AgentHarness/test/test_javascript_rules_scanner.mjs
node Tools/AgentHarness/scripts/clean_room_smoke_test.mjs
node --test Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs
```

- **Tiêu chí PASS B.3:**
  - Bộ 4 suite đầu: **`37/37` PASS** (`7` Delta SSE gồm tỷ lệ `512/256` SSE `~2.0×`, SQLite `~2.0×`, WAL `~2.07×`, `0` GET history theo chunk + nâng cấp `v27 -> v28` Resume; `7` Desktop contracts; `4` Frontend distribution; `19` Scanner TS/TSX).
  - `clean_room_smoke_test.mjs`: `ok: true`, `manifestVerified: true`, `cleanRoomE2ePassed: true`, `0 node_modules`, `0` build runtime.
  - `test_phase3_desktop_playwright.mjs`: **`2/2` PASS** trên Microsoft Edge thật (cả `source` lẫn `portable`).

### Dọn dẹp sau khi nghiệm thu xong

Nhấn `Ctrl + C` ở cửa sổ chạy server cổng `4791`, sau đó có thể xóa thư mục dữ liệu tạm UAT nếu muốn:

```powershell
Remove-Item -Recurse -Force "$env:LOCALAPPDATA\AH-Stage31-UAT" -ErrorAction SilentlyContinue
```
