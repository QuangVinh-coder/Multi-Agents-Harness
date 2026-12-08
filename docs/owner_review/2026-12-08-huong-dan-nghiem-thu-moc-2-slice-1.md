# Hướng dẫn nghiệm thu Mốc 2 — Lát cắt 1 (`M2-Slice-1`: Vòng Tự Kiểm, Review Độc Lập & SSE)

- **Ngày:** 2026-12-08
- **Nhánh:** `spike/harness-integration` (`D:\Harness-Orchestrator-Lab`)
- **Phạm vi (`OL-2026-12-08-C10..C12`):**
  - SQLite schema & Store (`harness_role_configs`, `harness_review_states`, `harness_review_rounds`) với kế thừa 3 tầng `APP → PROJECT → SESSION`, khóa đơn-lượt (`ErrHarnessRunBusy`), kiểm tra stale (`ErrHarnessStaleRun`), đếm `lint_attempts` tối đa `2` không reset khi commit/restart, `Escalation Cap = 2`, và đối chiếu PID khi restart (`ReconcileInterruptedHarnessRuns`).
  - Runner `lint/test` có timeout và dọn toàn bộ process tree (`taskkill /T /F /PID` trên Windows), băm revision (`HEAD SHA` hoặc `snap:<16-hex>` khi dirty).
  - HTTP API & SSE `/api/v1/events` (`GET/PUT /api/v1/harness/role-configs`, `GET /api/v1/harness/reviews`, `GET /api/v1/sessions/{sessionId}/harness-review`, `POST .../run`, `POST .../qa-submit`) và giữ `POL-02` (`HARNESS_ENABLE_AGY_ACCOUNTS=0` mặc định).
  - Giao diện React: bỏ polling 4s (`refetchInterval: 4000`), cập nhật qua SSE `/api/v1/events`, hiển thị `KIỂM THỬ & QA` trong `HarnessGrantPanel` và ánh xạ cột trên `SessionsBoard`.

---

## 1. Bằng chứng kiểm chứng độc lập đã chạy

### 1.1. Backend Go (`cd D:\Harness-Orchestrator-Lab\backend; $env:GOTOOLCHAIN='auto'`)

1. **Store & Schema (`go test ./internal/storage/sqlite/store -run "TestHarness(Grant|Review|Role)" -v`):**
   - Kết quả: **PASS (6/6)**
   - Ca đã chạy: `TestHarnessGrantLifecycleAndPhase2Gate`, `TestHarnessRoleConfigThreeTierInheritance`, `TestHarnessRoleIndependenceCheck`, `TestHarnessReviewConcurrentAcquireSingleWinner`, `TestHarnessReviewReconcileInterruptedRuns`, `TestHarnessReviewStaleResultLintPersistenceAndEscalationCap`.
2. **Harness Loop & Coordinator (`go test ./internal/harnessloop/... -v`):**
   - Kết quả: **PASS (10/10, 11.864s)**
   - Bao gồm đủ 4 ca biên Q2:
     - Hai trigger đồng thời (`TestCoordinator_ConcurrentTrigger_ErrHarnessRunBusy`).
     - Restart giữa lượt với PID sống vs PID đã dừng (`TestCoordinator_ReconcileOnStartup_LiveVsStoppedPID`).
     - Test treo timeout + kill process tree (`TestCoordinator_HangingTestTimeoutKillsProcessTree`, `TestRunLintTest_TimeoutKillsProcessTree`).
     - Kết quả cũ về muộn sau khi revision đổi (`TestCoordinator_StaleResultAfterRevisionChange`).
   - Luồng worktree đầy đủ (`TestCoordinator_FullWorktreeLoop_QAFindingFixAndPassOnNewSHA`) + hash ổn định sạch/dirty (`TestComputeWorktreeRevision_CleanAndDirtyStability`).
3. **HTTP Controllers (`go test ./internal/httpd/controllers -run "TestHarness" -v`):**
   - Kết quả: **PASS (2/2, 2.804s)**: `TestHarnessGrantsControllerLifecycle`, `TestHarnessReviewController_RoleConfigsAndReviewLoop`.
4. **POL-02 (`backend/internal/daemon/daemon.go:2332`):**
   - Xác nhận `ProviderAgy` chỉ bật khi `HARNESS_ENABLE_AGY_ACCOUNTS == "1"`; mặc định tắt.

### 1.2. Frontend React (`cd D:\Harness-Orchestrator-Lab\frontend`)

1. `npm run typecheck` (`tsgo --noEmit`): **exit code 0**.
2. `npx vite build --config vite.renderer.config.ts`: **exit code 0** (`✓ built in 2m 53s`).
3. Kiểm tra `frontend/src/renderer/lib/harness-grant-api.ts`: không còn `refetchInterval: 4000`; đã nối `EventSource` tới `/api/v1/events?after=latest` và invalidate khi có sự kiện `harness.*` hoặc reconnect `open`.

### 1.3. Kiểm thử Live E2E (`ao-spike.exe serve` + Vite + Playwright Headless Edge)

- Chạy trên `AO_DATA_DIR` cô lập, `HARNESS_ENABLE_AGY_ACCOUNTS=0`, repo git thật + bare remote `origin.git`:
  - Tạo project (`repo`), spawn session (`repo-1`), gắn & duyệt Assignment Grant `PHASE_2`, cấu hình vai `EXECUTOR` (`openai / gpt-5.4`) và `TESTER` (`anthropic / claude-sonnet-4-5`).
  - Vòng 1: `POST /harness-review/run` (`lint/test` pass → `QA_REVIEW`) → `POST /harness-review/qa-submit` (`QA_FAIL` kèm finding `AC-1` trên `app.txt`) → UI cập nhật tức thì qua SSE sang badge `QA_FAIL`, `QA Fail: 1/2`, hiển thị finding `AC-1`.
  - Vòng 2: `POST /harness-review/run` → `POST /harness-review/qa-submit` (`QA_PASS`) → UI cập nhật tức thì qua SSE sang badge `QA_PASS`.
  - Theo dõi mạng trong 5 giây nhàn rỗi: `sawEventSource: true`, số request `GET /harness-grants` phát sinh thêm = `0` (không còn polling 4s).

### 1.4. Ghi nhận phụ (`ADVISORY`)

- Trong `frontend/src/renderer/components/HarnessGrantPanel.tsx` (dòng 194–197), khi vòng mới nhất đạt `QA_PASS` với `findings: []`, UI vẫn fallback về finding của vòng `QA_FAIL` cũ (`review?.rounds?.find((round) => round.findings?.length > 0)`), khiến khung đỏ `AC-1` vẫn hiển thị dưới badge `QA_PASS`. Không chặn nghiệm thu M2-Slice-1 nhưng nên dọn ở lượt chỉnh UI tiếp theo.

---

## 2. Các bước Owner tự nghiệm thu (UAT)

1. **Khởi động hệ thống ở chế độ Web cô lập:**
   ```powershell
   cd D:\Harness-Orchestrator-Lab
   .\scripts\dev-harness.ps1 -Web
   ```
   *(Script tự đặt `HARNESS_ENABLE_AGY_ACCOUNTS=0` và khởi chạy `ao-spike.exe serve` + Vite).*
2. **Mở trình duyệt** tới `http://127.0.0.1:5173`, chọn hoặc thêm 1 project Git và mở 1 worker session.
3. **Duyệt Assignment Grant `PHASE_2`:**
   - Trong panel bên phải (`Assignment Grant (Harness)`), điền đủ `Phạm vi`, `Vai`, `Model`, `Mã OL`, `Pha = PHASE_2` → bấm **Duyệt**.
4. **Kiểm tra vòng `Kiểm thử & QA` & SSE:**
   - Mở DevTools → tab **Network**, lọc `events` và `harness-grants`: xác nhận có kết nối `EventSource` tới `/api/v1/events` và **không** có request lặp mỗi 4 giây.
   - Bấm **Chạy kiểm thử & QA** (hoặc gọi `POST /api/v1/sessions/{id}/harness-review/run`): xác nhận badge chuyển sang `QA_REVIEW`, hiển thị `Executor`, `QA` (khác model/provider), `Revision` (`HEAD SHA` hoặc `snap:...`), `Lint 0/2`, `QA Fail 0/2`.
   - Gửi kết quả `QA_FAIL` qua `POST /api/v1/sessions/{id}/harness-review/qa-submit` với `findings` có `acId`, `evidence`, `scope`: xác nhận UI tự cập nhật sang `QA_FAIL` mà không cần F5.
   - Sửa code, chạy lại review và gửi `QA_PASS`: xác nhận UI tự cập nhật sang `QA_PASS`.
