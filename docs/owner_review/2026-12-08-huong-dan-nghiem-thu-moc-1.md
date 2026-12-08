# Hướng dẫn nghiệm thu Mốc 1 — Multi-Agents-Harness trên nền Orchestrator

- **Repo đích:** `D:\Harness-Orchestrator-Lab` (nhánh `spike/harness-integration`, nền upstream `3bb5062fc20b2333f6114b79158c98ac6b9982b0`, `Apache-2.0`).
- **Quyết định liên quan:** `OL-2026-12-08-C09` + vòng `/grill-me` Mốc 1.
- **Bảo vệ `POL-02`:** Tài khoản Antigravity (`ProviderAgy`) và background poll `KeepReadingLimits` bị tắt mặc định (`HARNESS_ENABLE_AGY_ACCOUNTS=0`) cho đến Mốc 2.

---

## 1. Lệnh mở app (1 lệnh)

Chạy bằng PowerShell tại `D:\Harness-Orchestrator-Lab`:

- **Chế độ Desktop Electron (mặc định, dùng `ao-spike.exe` + dữ liệu cô lập `%LOCALAPPDATA%\Multi-Agents-Harness-Dev`):**
  ```powershell
  .\scripts\dev-harness.ps1
  ```
- **Chế độ Trình duyệt (`ao-spike.exe serve` + Vite UI tại `http://127.0.0.1:5173`):**
  ```powershell
  .\scripts\dev-harness.ps1 -Web
  ```

---

## 2. Những gì đã tích hợp trong Mốc 1

1. **SQLite & Go daemon (`ao-spike.exe`):**
   - Migration [`20261208165600000_harness_session_grants.sql`](../../backend/internal/storage/sqlite/migrations/20261208165600000_harness_session_grants.sql) thêm bảng `harness_session_grants` vào `ao.db`.
   - Store [`harness_grant_store.go`](../../backend/internal/storage/sqlite/store/harness_grant_store.go): kiểm đủ 4 trường bắt buộc cho `PHASE_2` (`scope`, `role`, `model`, `ownerOlId` khớp `OL-...`). Duyệt chỉ chuyển `PENDING_APPROVAL` → `APPROVED_WAITING_RUN`, không tự chuyển `RUNNING`.
   - REST API [`harness_grants.go`](../../backend/internal/httpd/controllers/harness_grants.go): `/api/v1/harness/grants` và `/api/v1/sessions/{sessionId}/harness-grant{,/approve,/reject,/mark-running}`.
   - Hook [`sessions.go`](../../backend/internal/httpd/controllers/sessions.go): chặn `POST /api/v1/sessions/{sessionId}/send` bằng HTTP `409 HARNESS_GRANT_REQUIRED` khi Grant còn `PENDING_APPROVAL`/`REJECTED`, và chuyển `APPROVED_WAITING_RUN` → `RUNNING` khi agent thực sự nhận lệnh chạy.
2. **Giao diện React & nhận diện Harness:**
   - Tiêu đề app & header sidebar đổi thành `Multi-Agents-Harness` ([`index.html`](../../frontend/index.html), [`TitlebarNav.tsx`](../../frontend/src/renderer/components/TitlebarNav.tsx), [`Sidebar.tsx`](../../frontend/src/renderer/components/Sidebar.tsx)).
   - Board Kanban ([`SessionsBoard.tsx`](../../frontend/src/renderer/components/SessionsBoard.tsx), [`SessionsBoardAdapters.tsx`](../../frontend/src/renderer/components/SessionsBoardAdapters.tsx)): hiện thẻ **Harness · ROLE** và đưa phiên chờ duyệt / đã duyệt chờ chạy vào cột **Needs you**, chỉ đưa sang **Working** khi trạng thái chuyển `RUNNING`.
   - Detail Panel ([`HarnessGrantPanel.tsx`](../../frontend/src/renderer/components/HarnessGrantPanel.tsx), gắn trong [`SessionInspector.tsx`](../../frontend/src/renderer/components/SessionInspector.tsx)): hiển thị `Phạm vi`, `Vai`, `Model`, `Mã OL`, `Pha`, khóa nút **Duyệt** khi thiếu trường `PHASE_2`, hiển thị **`Đã duyệt · Chờ chạy`** sau khi duyệt, và nút **Bắt đầu chạy** để khởi chạy thực tế.

---

## 3. Các bước nghiệm thu tay của Owner

1. Mở app bằng `.\scripts\dev-harness.ps1` (hoặc `-Web`).
2. Mở một dự án và tạo task/session mới (hoặc chọn một session trên Board), mở chi tiết session (Inspector bên phải) và bấm **Gán Assignment Grant**.
3. Thử lưu Grant `PHASE_2` thiếu `Model` hoặc `Mã OL`:
   - Kiểm tra thẻ nhảy về cột **Needs you** với huy hiệu **Harness** và trạng thái **`Chờ duyệt Harness`**.
   - Trong chi tiết session, xác nhận có cảnh báo thiếu trường `PHASE_2` và nút **Duyệt** bị vô hiệu hóa.
4. Bấm **Sửa**, điền đủ `Phạm vi`, `Vai`, `Model`, `Mã OL` (`OL-...`) và bấm **Lưu Grant**.
5. Bấm **Duyệt**:
   - Xác nhận trạng thái đổi sang **`Đã duyệt · Chờ chạy`** (KHÔNG nhảy sang **Working**), tải lại trang vẫn giữ nguyên trạng thái từ SQLite.
6. Bấm **Bắt đầu chạy** (hoặc gửi lệnh chạy thật trong khung chat của session):
   - Xác nhận agent nhận lệnh thực thi và thẻ chuyển sang cột **Working**.

---

## 4. Bằng chứng kiểm thử tự động đã chạy

- **Go Store Unit Test:** `go test ./internal/storage/sqlite/store -run TestHarnessGrant -v` → `PASS` (`TestHarnessGrantLifecycleAndPhase2Gate`).
- **Go Controller HTTP Test:** `go test ./internal/httpd/controllers -run TestHarnessGrants -v` → `PASS` (`TestHarnessGrantsControllerLifecycle`).
- **Live End-to-End (Headless Edge + `ao-spike.exe serve` thật + SQLite thật):**
  - Tạo repo Git + project + session `codex` (`repo-1`).
  - Kiểm `POST .../approve` thiếu trường `PHASE_2` trả `400 HARNESS_GRANT_INCOMPLETE`; `POST .../send` trước khi duyệt trả `409 HARNESS_GRANT_REQUIRED`.
  - Xác minh trên giao diện thật qua các chặng: **Needs you (`Chờ duyệt Harness`)** → khóa **Duyệt** khi thiếu trường → bổ sung và duyệt thành **`Đã duyệt · Chờ chạy`** (reload giữ nguyên ngoài cột Working) → **Bắt đầu chạy** đưa thẻ sang **`Working`**.
