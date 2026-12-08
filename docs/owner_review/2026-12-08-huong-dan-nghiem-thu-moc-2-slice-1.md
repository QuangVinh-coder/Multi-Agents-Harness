# Hướng dẫn nghiệm thu Mốc 2 — Lát cắt 1 (`M2-Slice-1`: Vòng Tự Kiểm, Review Độc Lập & SSE)

- **Ngày:** 2026-12-08
- **Nhánh:** `spike/harness-integration` (`D:\Harness-Orchestrator-Lab`)
- **Phạm vi (`OL-2026-12-08-C10..C12` + `M2-Slice-1 Repair` + `3 bản vá P1 cuối` + `3 chốt ổn định R3: verdict-race, revision-cleanup, restart-recovery-r2`):**
  - SQLite schema & Store (`20261208200000000_harness_m2_changelog_and_locks.sql`, `20261208231500000_harness_m2_reviewer_handles.sql`): khóa cấu hình vai & `base_revision` khi duyệt Grant (`PHASE_2`), khóa đơn-lượt xuyên suốt `LINT -> QA -> FIX` (không hở khóa tại ranh giới `QA_FAIL -> EXECUTOR_FIX`, chuyển trạng thái trong 1 transaction SQLite), chống race nộp verdict theo `QARoundID` (`CompleteHarnessRun` & `TransitionHarnessStage` idempotent khi trùng verdict cùng vòng, trả `ErrHarnessVerdictConflict` / `409 HARNESS_VERDICT_CONFLICT` khi xung đột verdict và `ErrHarnessStaleRun` khi nộp muộn/sai vòng), giữ khóa khi dọn dẹp (`MarkStaleKeepLock`, `MarkNeedsYouKeepLock`, `ReleaseHarnessRunLock`), gộp trigger trùng, lưu `active_pid` + `active_pid_started_at` + `active_reviewer_handle`/`active_launch_id`/`active_review_session_id`, `MarkStale` (`STALE` không tăng `qa_fail_count`), `MarkNeedsYou` (`NEEDS_YOU` kèm `violating_files`), `projects.lint_cmd`/`test_cmd` do Owner cấu hình, và `change_log` CDC nguyên tử (`harness_grant_updated`, `harness_review_updated`).
  - Runtime Loop & Guards: `worktree_diff.go` kiểm `AllowedFiles` (staged, unstaged, untracked, deleted, cả đường dẫn cũ+mới khi rename) trước `LINT` và trước `QA` và đối chiếu revision qua `VerifyWorktreeRevision` trước khi chấp nhận `QA_PASS` (thiếu worktree / lỗi Git / revision đổi -> giữ khóa qua `MarkNeedsYouKeepLock`/`MarkStaleKeepLock`, chạy `CleanupReviewerFn` diệt process tree + `launcher.Destroy` tới khi dừng hẳn rồi mới `ReleaseHarnessRunLock`); lệnh `lintCmd`/`testCmd` đọc từ Owner project config (hỗ trợ đối số có ngoặc kép qua `splitCommandArgs`); reviewer adapter ép read-only fail-closed (`codex.go` chặn `--dangerously-bypass-approvals-and-sandbox`); `access.Registry` token gắn `sessionId + runId + revision`; `HarnessQASpec` trả verdict JSON từ sandbox read-only kèm `qaRoundId`; `startHarnessStaleWatcher` theo dõi thay đổi worktree trong lúc QA và sau `QA_PASS`; `ReconcileOnStartup` chạy **sau** `reconcilePersistentChatHosts`, `reviewSvc.RecoverChatReviewers` và `lcStack.ReconcileRuntime`, kiểm tra PID/handle thật (`persistenthost.HostPID`) và không coi controller nil trong RAM là đã dừng.
  - Giao diện React (`HarnessGrantPanel`, `SessionsBoard`, `harness-grant-api.ts`): nút đơn **"Chạy Harness"** có chống bấm trùng, SSE `/api/v1/events` replay theo `lastEventId`, hiển thị `Needs you`, `Cần kiểm lại`, `Ready`, và chuyển finding cũ vào **History** khi `QA_PASS`.
  - Giữ `POL-02`: `HARNESS_ENABLE_AGY_ACCOUNTS=0` mặc định (`backend/internal/daemon/daemon.go`).

---

## 1. Bằng chứng kiểm chứng độc lập đã chạy (sau 3 chốt cuối R3: `verdict-race`, `revision-cleanup`, `restart-recovery-r2`)

> Phân tách rõ: **Mục 1.1–1.2** là kiểm thử cô lập / build; **Mục 1.3** là `REAL_RUNTIME` từ Board với CLI thật `codex` (`HARNESS_ENABLE_AGY_ACCOUNTS=0`).

### 1.1. Backend Go — Kiểm thử cô lập & Build (`cd D:\Harness-Orchestrator-Lab\backend; $env:GOTOOLCHAIN='auto'`)

1. **Build daemon (`go build -o ..\ao-spike.exe ./cmd/ao`):** **PASS** (exit code 0).
2. **Store (`go test -count=1 ./internal/storage/sqlite/store -run TestHarness`):** **PASS** (`2.840s`) — gồm `TestHarnessReviewQARoundIdempotencyConflictAndLateRejection` (hai lần nộp giống hệt nhau giữ `qa_fail_count == 1`, xung đột verdict trả `ErrHarnessVerdictConflict`, nộp muộn trả `ErrHarnessStaleRun`) và `TestHarnessReviewKeepLockAndReleaseHarnessRunLock`.
3. **Harness Loop & Coordinator (`go test -count=1 ./internal/harnessloop/...`):** **PASS** (`71.788s`) — gồm:
   - `TestCoordinator_RapidConcurrentQASubmit_FailBoundaryIdempotentAndFixesOnce`: hai lượt nộp QA đua nhau tại ranh giới `QA_FAIL` giữ `qa_fail_count == 1` và Executor auto-fix chỉ chạy đúng 1 lần.
   - `TestCoordinator_DelayedReviewerCleanup_KeepsLockBusyUntilCleanupFinishes`: giữ `ErrHarnessRunBusy` trong lúc `CleanupReviewerFn` đang dọn Reviewer và chỉ cho phép chạy lại sau khi Reviewer dừng hẳn.
   - Các ca hồi quy trước đó (`QAFailToExecutorFix_NoLockGapAndCDCSeq`, `VerifyWorktreeRevision`, `AllowedFiles` M/A/D/R, scoped QA token, stale watcher).
4. **Daemon Restart Recovery (`go test -count=1 ./internal/daemon/... -run TestHarness`):** **PASS** (`13.889s`) — gồm `TestHarnessRestartRecovery_RealQACLIProcessBlocksUntilStopped` (khởi chạy tiến trình OS thật trên `dataDir` cô lập, chạy `reconcilePersistentChatHosts` -> `ReconcileOnStartup`, chặn `ErrHarnessRunBusy` khi tiến trình QA còn sống và cho chạy `QA_PASS` sau khi tiến trình dừng).
5. **HTTP SSE & Controllers:**
   - `go test -count=1 ./internal/httpd/controllers -run TestHarness`: **PASS** (`32.064s`) — gồm `TestHarnessReviewController_QASubmit_DelayedCleanupReturnsRunBusyThenSucceeds`, mapping `409 HARNESS_VERDICT_CONFLICT`, và 3 ca revision-gate (`MissingWorktree`, `GitError`, `RevisionChanged`).
   - `go test -count=1 ./internal/httpd -run TestEvents`: **PASS** (`5.368s`).

### 1.2. Frontend React — Kiểm thử cô lập & Build (`cd D:\Harness-Orchestrator-Lab\frontend`)

1. `npx tsgo --noEmit`: **PASS** (exit code 0).
2. `npx vite build --config vite.renderer.config.ts`: **PASS** (exit code 0, 9615 modules transformed, 2m 57s).

### 1.3. Kiểm thử `REAL_RUNTIME` từ Board (`ao-spike.exe serve --port 3111` + Vite `VITE_NO_ELECTRON=0` trên `:5179` + Playwright Edge)

- Chạy trên `AO_DATA_DIR` cô lập (`C:\Users\DTVS\AppData\Local\Temp\ao-r3-smoke\ao-data`), `HARNESS_ENABLE_AGY_ACCOUNTS=0`, 1 project dùng chung **`project_id = repo`**, 2 session song song trên 2 worktree riêng (`EXECUTOR = codex / gpt-6.2-sol`, `TESTER = codex / gpt-6-luna`):
  - **Session 1 (`session_id = repo-1`, nhánh `feat/task-1`, worktree `...\ao-data\worktrees\repo\repo-1`, có lỗi `API_SECRET` hardcoded trong `app.txt`):**
    - Bấm **"Chạy Harness"** (`[data-testid="harness-run-btn"]`) từ Session Inspector (`disabledAfterClick1 = true`).
    - Hoàn tất đủ vòng tự sửa thực tế qua `codex` CLI (`rounds = 4`):
      - Round 1: `LINT_TEST` `PASS` trên `snap:5a9c3835a7a04a49`
      - Round 2: `QA_REVIEW` (`codex` `gpt-6-luna`) trả **`QA_FAIL`** trên `snap:5a9c3835a7a04a49` -> kích hoạt `EXECUTOR_FIX` (`codex` `gpt-6.2-sol`) tạo revision mới **`snap:1ab23bd21001c050`**
      - Round 3: `LINT_TEST` `PASS` trên `snap:1ab23bd21001c050`
      - Round 4: `QA_REVIEW` trả **`PASS`** -> **`QA_PASS`** trên `snap:1ab23bd21001c050`.
    - Giao diện Inspector hiển thị **`History (1)`** (`historyBtnVisible = true`) chứa finding cũ đã được xử lý.
  - **Session 2 (`session_id = repo-2`, nhánh `feat/task-2`, worktree `...\ao-data\worktrees\repo\repo-2`):**
    - Bấm **"Chạy Harness"** từ Session Inspector (`disabledAfterClick2 = true`), hoàn tất `LINT_TEST -> QA_REVIEW -> QA_PASS` (`rounds = 2`) trên revision `6b103b682ce5dc799490b6f260387eecd184a00a` và lên cột **Ready** trên Board.
  - **Sửa tệp sau `QA_PASS` -> tụt `Ready` sang `Needs you` / `Cần kiểm lại` live qua SSE (cô lập theo từng thẻ trên Board, không F5):**
    - Sau khi sửa `app.txt` ở `repo-1`: `repo-1` chuyển `STALE` (`staleReason = "worktree modified after QA_PASS"`), Board hiển thị `Needs you: 1` (`repo-1`, `Cần kiểm lại`) trong khi `repo-2` vẫn giữ `Ready: 1` (`repo-2`, `Ready`).
    - Tiếp tục sửa `app.txt` ở `repo-2` (giữ nguyên trang Board, không F5): `repo-2` chuyển `STALE` (`staleReason = "worktree modified after QA_PASS"`), Board tự động cập nhật live qua SSE `/api/v1/events` sang `Needs you: 2` (`repo-1` & `repo-2` đều `Cần kiểm lại`) và `Ready: 0`.
  - **Logs:** `task-157.log` (chạy 2 task thật) và `task-177.log` (xác minh Board DOM SSE & `History (1)`).

### 1.4. Ghi nhận (`ADVISORY`)

- Không còn blocker trong phạm vi M2-Slice-1; toàn bộ tiêu chí kiểm chứng `REAL_RUNTIME` từ Board đã đạt.

---

## 2. Các bước Owner tự nghiệm thu (UAT)

1. **Khởi động hệ thống ở chế độ Web cô lập (dùng dữ liệu thật, không dùng mock preview):**
   - Chạy `ao-spike.exe serve` với `HARNESS_ENABLE_AGY_ACCOUNTS=0`, `AO_PORT=3101`, `AO_ALLOWED_ORIGINS=http://127.0.0.1:5173`.
   - Tại `D:\Harness-Orchestrator-Lab\frontend`, chạy Vite với `VITE_NO_ELECTRON=0` và `VITE_AO_API_BASE_URL=http://127.0.0.1:3101`:
     ```powershell
     $env:VITE_NO_ELECTRON="0"; $env:VITE_AO_API_BASE_URL="http://127.0.0.1:3101"
     npx vite --config vite.renderer.config.ts --host 127.0.0.1 --port 5173
     ```
2. **Mở trình duyệt** tới `http://127.0.0.1:5173/#/projects/<projectId>`, thêm project Git, cấu hình `lintCmd` & `testCmd` của Owner qua `PUT /api/v1/projects/{id}/harness-commands`, và cấu hình vai `TESTER` khác model với `EXECUTOR` qua `PUT /api/v1/harness/role-configs`.
3. **Tạo 2 session song song trên 2 worktree khác nhau** và duyệt Assignment Grant `PHASE_2` (`Phạm vi`, `Vai`, `Model`, `Mã OL`) cho từng session.
4. **Kiểm tra nút đơn "Chạy Harness" & chống bấm trùng:**
   - Mở thẻ session từ Board, bấm **Chạy Harness** (`[data-testid="harness-run-btn"]`), xác nhận nút chuyển sang disabled ngay lập tức và yêu cầu chạy trùng trả `409 Conflict`.
   - Giữ tab session mở để `LINT_TEST -> QA_REVIEW -> (AutoFix)` chạy hết lượt.
5. **Kiểm tra hậu kiểm sau `QA_PASS` & SSE:**
   - Khi session đạt `QA_PASS`, xác nhận Board đưa thẻ vào cột **Ready** và finding cũ (nếu có) nằm trong **History**.
   - Sửa một tệp trong worktree của session vừa `QA_PASS`: xác nhận Board tự động hạ khỏi **Ready** về **Needs you** qua SSE `/api/v1/events` mà không cần F5.
