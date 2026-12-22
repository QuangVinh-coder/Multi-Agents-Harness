> **[LƯU TRỮ LỊCH SỬ — V1/V2 (09/12–22/12/2026)]** Toàn bộ nhật ký thi công và bằng chứng kiểm thử giai đoạn nền V1–V2. Nhật ký hiện hành (từ Nấc 1/Nấc 2 trở đi) nằm tại [progress.md](../../progress.md).

# Progress — Nhật ký tiến độ Multi-Agents-Harness (`D:\Multi-Agents-Harness`)

## Bàn giao 09/12/2026

- **Nền dự án.** Dùng Agent Orchestrator cho Board Kanban, Go daemon, SQLite và worktree riêng. Multi-Agents-Harness bổ sung Owner Grant, phân vai và các cổng kiểm chứng.
- **Đã chạy.** Mốc 1 có Grant và trạng thái Board. M2-Slice-1 đã chạy CLI thật với hai task cùng dự án trên hai worktree. SQLite của verifier-r3 xác nhận một task đi từ QA_FAIL qua Executor tự sửa tới QA_PASS trên revision mới. Sau khi sửa file, cả hai task chuyển STALE. Review độc lập đọc lại dữ liệu đã lưu. Test Harness, daemon, SQLite, HTTP/SSE và frontend typecheck chạy lại đều đạt. Chưa chạy lại Board hoặc restart CLI thật.
- **P1 còn mở.** Verdict cũ của vòng QA 1 có thể làm vòng QA 2 cùng run_id chuyển STALE và mất khóa. SubmitQA kiểm worktree và gọi cập nhật STALE trước khi transaction kiểm định danh vòng QA. Ca hồi quy bổ sung bằng Go overlay trên TestCoordinator_FullWorktreeLoop_QAFindingFixAndPassOnNewSHA tái hiện active_run_id rỗng ở vòng QA 2 dù yêu cầu cũ trả ErrHarnessStaleRun. Cần đối chiếu đúng vòng trước mọi thay đổi trạng thái, cleanup hoặc nhả khóa, rồi chạy lại ca này qua coordinator. Đường nhận verdict cũ: `backend/internal/harnessloop/coordinator.go#L724` *(đã tách thành `coordinator_*.go` ở V2)*.
- **Windows.** TestLauncherSpawnPrependsNodeRuntimeForNodeShimReviewer đã tái hiện trên mốc nền ffd19ef. Báo cáo trước còn ghi nhận các lỗi suite rộng liên quan đến sh, chmod, quyền symlink và lock search.db. Chưa xác nhận toàn suite xanh.
- **Mốc sau.** M2-Slice-2 dành cho xoay tài khoản Codex ở ngưỡng ≤5% và kiểm mỗi 5 phút. Quản lý tài khoản Antigravity vẫn tắt theo POL-02 trong lúc xác minh đường CLI chính thức.

## Đã hoàn tất trước điểm dừng hiện tại
- **Mốc 1 (Assignment Grant & Board cơ bản):** Đã triển khai `harness_session_grants`, API `/api/v1/harness/grants`, chặn `409 HARNESS_GRANT_REQUIRED` trên `/send`, tắt `ProviderAgy` mặc định (`POL-02`), React Board + Inspector Grant Panel, `scripts/dev-harness.ps1` (`-Web` và Desktop Electron với `better_sqlite3.node` build cho VS 18).
- **Khảo sát & `/grill-me` Mốc 2:** Hoàn tất bản khảo sát 4 repo ([`docs/research/2026-12-08-khao-sat-review-loop-va-xoay-acc.md`](../research/2026-12-08-khao-sat-review-loop-va-xoay-acc.md)) và 2 vòng `/grill-me`, khóa bản Plan sửa `M2-Slice-1` tại [`docs/plans/2026-12-08-plan-moc-2-review-loop-va-xoay-acc.md`](../plans/2026-12-08-plan-moc-2-review-loop-va-xoay-acc.md).
- **M2-Slice-1 khung nền (đợt 1, chưa nối CLI thật & các bản vá 1–5):**
  - Đã tạo migration `20261208185900000_harness_m2_review_loop.sql`, `harness_review_store.go`, `runner.go`, `coordinator.go`, `harness_review.go`, và cập nhật SSE/UI ban đầu.

## Kết quả test đã chạy (trước bản sửa Chặng 1–4)
- `go test ./internal/storage/sqlite/store -run "TestHarness(Grant|Review|Role)" -v`: **6/6 PASS**
- `go test ./internal/harnessloop/... -v`: **10/10 PASS**
- `go test ./internal/httpd/controllers -run "TestHarness" -v`: **2/2 PASS**
- `go build -o ..\ao-spike.exe ./cmd/ao`: **exit 0**
- `frontend`: `npm run typecheck` (`tsgo --noEmit`) và `npx vite build --config vite.renderer.config.ts`: **exit 0**
- Live E2E khung nền M2-Slice-1 (dùng `qa-submit` API): `QA_FAIL` → `QA_PASS` qua SSE, không còn polling 4s.

## Đã hoàn tất Chặng 1 – Chặng 3 (Sửa M2-Slice-1)
- **Lane `store-guards`:**
  - Migration `20261208200000000_harness_m2_changelog_and_locks.sql` mở rộng `change_log` (`harness_grant_updated`, `harness_review_updated`) giữ nguyên mọi CDC trigger, thêm `base_revision`, `locked_role_configs_json`, `active_pid_started_at`, `review_status`, `stale_reason`, `stale_at`, `needs_you_reason`, `violating_files_json`, `projects.lint_cmd`, `test_cmd`.
  - Cập nhật `harness_grant_store.go`, `harness_review_store.go`, `changelog_store.go`, `migrate_burned_versions_test.go`.
  - Test `store`: `go test ./internal/storage/sqlite/store` PASS (`9/9 TestHarness*` PASS); `TestMigrationVersionLedger` PASS.
- **Lane `runtime-loop`:**
  - Tạo `worktree_diff.go` + `worktree_diff_test.go` (kiểm `AllowedFiles` gồm staged/unstaged/untracked/deleted/both rename paths).
  - Thêm `PUT/GET /api/v1/projects/{id}/harness-commands` (`projects.go`) + khóa đọc `lintCmd`/`testCmd` từ cấu hình Owner; ép read-only ở `adapters/reviewer/*` & `review/launcher.go`; cấp token `Grant.Harness` (`sessionId+runId+revision`) trong `access/grant.go` + `access_gate.go` + `submitQA`.
  - Nối `DefaultAutoFixFn`, `DefaultAutoQAFn`, debounced stale watcher, process-identity tree kill trong `daemon.go` / `coordinator.go` / `runner.go`, và ghi CDC qua SQLite `change_log`.
  - Test cô lập: `go test ./internal/harnessloop/...` **15/15 PASS**, `go test ./internal/httpd/controllers -run TestHarness` **2/2 PASS**, `go test ./internal/adapters/reviewer ...` PASS, `go build ./internal/daemon/... ./internal/review/...` PASS.
- **Lane `board-ui`:**
  - Nút đơn **"Chạy Harness"** sau duyệt Grant với khóa chống bấm trùng; hiển thị `Needs you` (kèm danh sách tệp vượt phạm vi), `Cần kiểm lại` (`STALE`), `Ready` (`QA_PASS`), đẩy finding cũ vào `History`, replay SSE `change_log` theo `lastEventId`.
  - `npx tsgo --noEmit`: PASS (exit 0); `npx vite build --config vite.renderer.config.ts`: PASS (exit 0); `SessionsBoardSharedStatus.test.tsx`: **7/7 PASS**.

## Đã hoàn tất Chặng 4 — Nghiệm thu (`REAL_RUNTIME` & Test cô lập)
- **Build & Test cô lập:**
  - `GOTOOLCHAIN=auto go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (exit 0)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/harnessloop/...`: **PASS** (`16/16`, `42.355s`)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/httpd/controllers -run TestHarness`: **PASS** (`2/2`, `5.704s`)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/adapters/reviewer ./internal/adapters/reviewer/codex ./internal/adapters/reviewer/opencode ./internal/adapters/reviewer/opencodev2 ./internal/adapters/reviewer/aider`: **PASS**
  - `GOTOOLCHAIN=auto go test -count=1 -run TestHarness ./internal/storage/sqlite/store`: **PASS** (`9/9`, `2.220s`) + `TestMigrationVersionLedger`: **PASS**
  - Frontend (`D:\Harness-Orchestrator-Lab\frontend`): `npx tsgo --noEmit` (**PASS**, exit 0), `npx vite build --config vite.renderer.config.ts` (**PASS**, 9615 modules, `2m 38s`), `SessionsBoardSharedStatus.test.tsx` (**PASS**, `7/7`).
  - Lưu ý `go test ./...`: exit 1 chỉ ở các test Windows-env có sẵn từ trước (`sh` missing, `chmod 0600`, symlink privilege, `search.db` lock).
- **`REAL_RUNTIME` từ Board (`ao-spike.exe serve` + Vite + Playwright Edge, `HARNESS_ENABLE_AGY_ACCOUNTS=0`):**
  - **2 task song song trên 2 worktree (`repo-1` / `feat/task-1`, `repo-2` / `feat/task-2`):** Không lẫn verdict (`repo-1` lỗi -> `QA_FAIL` `AC-1`, `repo-2` sạch -> `QA_PASS` `Ready`), bấm trùng nút `"Chạy Harness"` bị khóa trên UI (`Disabled right after click: true`) và trả `409 Conflict` ở API.
  - **Vòng thật `finding -> Executor tự sửa -> QA_PASS` trên revision mới (`task-724`):**
    - Vòng 1 (`snap:98dca7305745df1f`): `LINT_TEST` PASS → `codex` (`gpt-6-luna`) QA trả `QA_FAIL` (`AC-1: "Hardcoded secret added"`).
    - `AutoFixFn` (`codex` `gpt-6.2-sol`) tự sửa `app.txt`, tạo revision mới `snap:11dbf9c207dfba00`.
    - Vòng 2 (`snap:11dbf9c207dfba00`): `LINT_TEST` PASS → `codex` (`gpt-6-luna`) QA trả `QA_PASS`, finding cũ chuyển vào `History` (`visible after QA_PASS: true`).
  - **Sửa file sau `QA_PASS` → Board hạ `Ready`:** Từ `Ready` (`true`), sửa `app.txt` → `reviewStatus: "STALE"` (`worktree modified after QA_PASS`), Board cập nhật trực tiếp qua SSE sang **`Cần kiểm lại`** (`true`).
- **Tài liệu UAT:** Đã cập nhật [`docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md`](../owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md). Chưa `git commit` / `git push`.

## Đợt xác minh 7 lỗi P1 (`verifier-p1`)
- **Test cô lập (tách riêng khỏi `REAL_RUNTIME`):**
  - `GOTOOLCHAIN=auto go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (exit 0)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/storage/sqlite/store -run TestHarness`: **PASS** (`2.565s`)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/harnessloop/...`: **PASS** (`28.138s`)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/httpd -run TestEvents`: **PASS** (`4.589s`)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/httpd/controllers -run TestHarness`: **PASS** (`22.091s`)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/adapters/reviewer ...`: **PASS**
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/review`: fail 1 ca Windows-env (`TestLauncherSpawnPrependsNodeRuntimeForNodeShimReviewer`, `launcher_test.go:305`), các ca khác PASS.
  - Frontend: `npx tsgo --noEmit` (**PASS**), `SessionsBoardSharedStatus.test.tsx` (**PASS**, `7/7`), `npx vite build --config vite.renderer.config.ts` (**PASS**, 9615 modules, `2m 28s`).
- **`REAL_RUNTIME` từ Board (`project_id = repo`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`, `ao-serve.log` & `task-297.log`):**
  - **Task 2 (`session_id = repo-2`, `feat/task-2`, `.../ao-data/worktrees/repo/repo-2`):** Duplicate trigger trả `409 HARNESS_RUN_BUSY` giữ `run_id = eca50a16-aeaa-4345-ba00-977169123599`; hoàn tất `QA_PASS` trên `snap:d53778de0cb10c74`.
  - **Task 1 (`session_id = repo-1`, `feat/task-1`, `.../ao-data/worktrees/repo/repo-1`):** Một `run_id = 4dbb039d-d0f5-490a-8ca0-0cb3adeddaf0`: `snap:7d6557e14131eb1b` → `LINT_TEST` PASS → `QA_FAIL` → `EXECUTOR_FIX` (`codex`) → `snap:1d263cc80ad55b5c` → `LINT_TEST` PASS → `QA_PASS` (`rounds = 5`, `[UI HISTORY] visible after QA_PASS: true`).
  - **Sửa file sau `QA_PASS` & chạy lại `STALE` (`repo-1`):** Sửa `app.txt` → Board hạ `repo-1` khỏi `Ready` sang **`Cần kiểm lại`** qua SSE (`repo-2` vẫn `Ready=1`); bấm chạy lại `STALE` thành công sang `run_id = dba44bca-e809-4b7c-bddc-1633b31d333f` (`snap:24bde151e089a485`) → `QA_PASS`.

## Đợt chốt 3 lỗi P1 cuối (`race-lock`, `restart-recovery`, `revision-gate` + `verifier-p1b`)
- **Test cô lập (tách riêng khỏi `REAL_RUNTIME`):**
  - `GOTOOLCHAIN=auto go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (exit 0)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/storage/sqlite -run TestMigrationVersionLedger`: **PASS** (`0.272s`)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/storage/sqlite/store -run TestHarness`: **PASS** (`3.070s`)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/harnessloop/...`: **PASS** (`38.439s`, gồm `TestCoordinator_QAFailToExecutorFix_NoLockGapAndCDCSeq`, `TestCoordinator_SubmitQA_PassVerifiesWorktreeRevision`, `TestVerifyWorktreeRevision_{MissingWorktree,GitError,DriftedAndMatch}`)
  - `GOTOOLCHAIN=auto go test -v -count=1 ./internal/daemon/... -run TestHarness`: **PASS** (`8.376s`, `5/5`, gồm `TestHarnessRestartRecovery_ChecksPersistedReviewerHandleAndBlocksUntilStopped`, `TestHarnessAutoQA_PersistsReviewerRuntimeHandles`)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/httpd -run TestEvents`: **PASS** (`3.362s`)
  - `GOTOOLCHAIN=auto go test -v -count=1 ./internal/httpd/controllers -run TestHarness`: **PASS** (`15.529s`, `6/6`, gồm `QASubmit_{MissingWorktree,GitError,RevisionChanged}BlocksReady`)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/adapters/reviewer ...`: **PASS**
  - Frontend: `npx tsgo --noEmit` (**PASS**), `npx vite build --config vite.renderer.config.ts` (**PASS**, 9615 modules, `2m 39s`).
- **`REAL_RUNTIME` từ Board (`project_id = repo`, `AO_DATA_DIR = C:\Users\DTVS\AppData\Local\Temp\ao-p1b-e2e-GU3Zaw\ao-data`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`):**
  - **Task 1 (`session_id = repo-1`, `feat/task-1`, `.../worktrees/repo/repo-1`):** `run_id = 5c1f3add-8fbf-403e-b602-88ffe4683df6`, `before_rev = snap:a26e1d0c763041b3` → `LINT_TEST` PASS → `QA_FAIL` (`AC-1`) → `EXECUTOR_FIX` (`codex`) → `after_rev = 401ab8132bd8dd7a0317af2db6df3884652807a6` → `LINT_TEST` PASS → `QA_PASS` (`rounds = 4`, `historyBtnVisible = true`). CDC `change_log`: `seq=275` (`QA_REVIEW`) → `seq=458` (`activeStage=FIX`, `reviewStatus=EXECUTOR_FIX`, `qaFailCount=1`, `runId=5c1f3add-8fbf-403e-b602-88ffe4683df6` không rỗng) → `seq=737..743` (`LINT_TEST`/`QA_REVIEW`) → `seq=780` (`QA_PASS`).
  - **Task 2 (`session_id = repo-2`, `feat/task-2`, `.../worktrees/repo/repo-2`):** `run_id = 3a8f9900-22fb-4b82-8a9d-dfcec59dada9` (`snap:a655e9b0d6cfcb2c` → `QA_PASS`); sau khi `STALE`, chạy lại `run_id = d47dab3f-cb51-46de-b1af-a0a57339f3b4` (`1d44f77df47aa7faceb6de1de822fd805d49042f` → `QA_PASS`).
  - **Sửa file sau `QA_PASS` (`repo-1`):** Sửa `app.txt` → `seq=828` (`STALE`, `snap:98fe706c265d5446`); Board hạ `repo-1` khỏi `Ready` (`staleBadgeVisible = true`), `repo-2` vẫn `Ready=1`. Log lưu tại `ao-serve.log`, `vite.log`, `task-165.log` trong `C:\Users\DTVS\AppData\Local\Temp\ao-p1b-e2e-GU3Zaw\`.
- **Phần còn vướng môi trường Windows có sẵn:** `internal/review` `TestLauncherSpawnPrependsNodeRuntimeForNodeShimReviewer` (`launcher_test.go:305`) và một số test ngoài Harness (`sh` missing, `chmod 0600`, symlink privilege, `search.db` lock) phụ thuộc môi trường Windows. Chưa `git commit` / `git push`.

## Đợt chốt cuối M2-Slice-1 (`verdict-race`, `restart-recovery-r2`, `revision-cleanup` + `verifier-r3`)
- **Test cô lập & Build (tách riêng khỏi `REAL_RUNTIME`, toàn bộ PASS):**
  - `GOTOOLCHAIN=auto go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (exit 0)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/storage/sqlite/store -run TestHarness`: **PASS** (`2.840s`, gồm `TestHarnessReviewQARoundIdempotencyConflictAndLateRejection`, `TestHarnessReviewKeepLockAndReleaseHarnessRunLock`)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/harnessloop/...`: **PASS** (`71.788s`, gồm `TestCoordinator_RapidConcurrentQASubmit_FailBoundaryIdempotentAndFixesOnce`, `TestCoordinator_DelayedReviewerCleanup_KeepsLockBusyUntilCleanupFinishes`)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/daemon/... -run TestHarness`: **PASS** (`13.889s`, gồm `TestHarnessRestartRecovery_RealQACLIProcessBlocksUntilStopped`)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/httpd/controllers -run TestHarness`: **PASS** (`32.064s`, gồm `TestHarnessReviewController_QASubmit_DelayedCleanupReturnsRunBusyThenSucceeds`)
  - `GOTOOLCHAIN=auto go test -count=1 ./internal/httpd -run TestEvents`: **PASS** (`5.368s`)
  - Frontend (`D:\Harness-Orchestrator-Lab\frontend`): `npx tsgo --noEmit` (**PASS**), `npx vite build --config vite.renderer.config.ts` (**PASS**, 9615 modules, `2m 57s`).
- **Smoke test Board `REAL_RUNTIME` CLI (`ao-spike.exe serve --port 3111` + Vite `:5179` + Playwright Edge, `AO_DATA_DIR=%TEMP%\ao-r3-smoke\ao-data`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`, 2 task cùng `project_id=repo` trên 2 worktree):**
  - `repo-1` (`feat/task-1`): `LINT_TEST PASS` (`snap:5a9c3835a7a04a49`) → `QA_REVIEW QA_FAIL` (`codex / gpt-6-luna`) → `EXECUTOR_FIX` (`codex / gpt-6.2-sol`) → `snap:1ab23bd21001c050` → `LINT_TEST PASS` → `QA_PASS` (`rounds=4`, `History (1)` hiển thị).
  - `repo-2` (`feat/task-2`): `QA_PASS` (`rounds=2`, `6b103b682ce5dc799490b6f260387eecd184a00a`), Board `Ready`.
  - Sửa `app.txt` sau `QA_PASS` trên `repo-1` và `repo-2` (không F5): Board cập nhật trực tiếp qua SSE chuyển cả 2 sang `Needs you: 2` (`Cần kiểm lại`) và `Ready: 0`.
- **Tài liệu UAT:** Đã cập nhật [`docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md`](../owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md) phân tách rõ test cô lập và `REAL_RUNTIME`. Chưa `git commit` / `git push`.

## Bản vá fence vòng QA (`codex/m2-slice-1-qa-round-fence` từ `ca485ef`)
- **Lỗi đã sửa:** Verdict muộn của vòng QA 1 trả `ErrHarnessStaleRun` nhưng trước đó vẫn kích hoạt `VerifyWorktreeRevision` + `MarkStaleKeepLock` + `cleanupAndRelease`, làm vòng QA 2 (cùng `run_id`, revision mới) chuyển `STALE` và mất khóa.
- **Thay đổi chính:**
  - [`harness_review_store.go`](file:///D:/Harness-Orchestrator-Lab/backend/internal/storage/sqlite/store/harness_review_store.go): thêm `MarkStaleKeepLockForRound`, `MarkNeedsYouKeepLockForRound`, `ReleaseHarnessRunLockForRound` kiểm tra lại `(session_id, run_id, active_qa_round_id, current_revision)` ngay trong transaction SQLite trước khi đổi trạng thái hoặc nhả khóa.
  - [`coordinator.go`](file:///D:/Harness-Orchestrator-Lab/backend/internal/harnessloop/coordinator.go): `Coordinator.SubmitQA` đối chiếu `(session_id, run_id, qa_round_id, expected_revision)` và `active_stage` trước khi chạy `VerifyWorktreeRevision` / `Mark*KeepLockForRound` / `cleanupAndReleaseForRound`; verdict cũ bị từ chối bằng `ErrHarnessStaleRun` mà không dọn Reviewer, không nhả khóa, không đổi bộ đếm và không đánh `STALE` vòng QA 2.
  - [`harness_review.go`](file:///D:/Harness-Orchestrator-Lab/backend/internal/httpd/controllers/harness_review.go): `submitQA` giữ nguyên `in.ExpectedRevision` gửi lên thay vì ghi đè bằng `curSnap.State.CurrentRevision` trước khi vào `Coordinator.SubmitQA`.
  - [`coordinator_test.go`](file:///D:/Harness-Orchestrator-Lab/backend/internal/harnessloop/coordinator_test.go): thêm `TestCoordinator_LateQARound1VerdictDuringQARound2_DoesNotStaleOrUnlock` (QA 1 fail -> Executor sửa tạo revision mới -> mở QA 2 -> gửi lại verdict QA 1 lúc QA 2 đang chạy -> `ErrHarnessStaleRun`, QA 2 giữ khóa và đạt `QA_PASS`).
- **Kết quả chạy lại (`GOTOOLCHAIN=auto`, `POL-02` giữ nguyên, chưa push):**
  - `go test -count=1 ./internal/storage/sqlite/store -run TestHarness`: **PASS** (`2.481s`)
  - `go test -count=1 ./internal/harnessloop/...`: **PASS** (`32.378s`)
  - `go test -count=1 ./internal/httpd/controllers -run TestHarness`: **PASS** (`11.149s`)
  - `go test -count=1 ./internal/daemon/... -run TestHarness`: **PASS** (`7.834s`)
  - `go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (exit 0)
- **Phần còn vướng:** Đã hoàn tất chạy lại cả test cô lập và Board `REAL_RUNTIME` bên dưới; giữ phạm vi `M2-Slice-1` và `POL-02`, chưa `git commit` / `git push`, chờ Owner review.

## Đợt xác minh sau vá `NEEDS_YOU` lock & Restart reconcile (`verifier-pt`)
- **Build & Test cô lập (`GOTOOLCHAIN=auto`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`):**
  - `go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (exit 0)
  - `go test -count=1 ./internal/storage/sqlite/store -run TestHarness`: **PASS** (`3.803s`) — gồm `TestHarnessReviewBlocksVerdictResubmissionWhenNeedsYou` và `TestHarnessReviewReconcileDoesNotBlockConcurrentQAPass`
  - `go test -count=1 ./internal/harnessloop/...`: **PASS** (`36.467s`) — gồm late verdict (`TestCoordinator_LateQARound1VerdictDuringQARound2_DoesNotStaleOrUnlock`), duplicate verdict, delayed `Needs you` cleanup (`TestCoordinator_DelayedNeedsYouCleanup_RejectsSameRoundQAPassAndKeepsLock`), restart A-waiting/B-Ready (`TestCoordinator_ReconcileOnStartup_AllowsOtherWorktreeWhileOneWaitsCleanup`)
  - `go test -count=1 ./internal/httpd/controllers -run TestHarness`: **PASS** (`12.361s`)
  - `go test -count=1 ./internal/daemon/... -run TestHarness`: **PASS** (`11.419s`)
- **Smoke test Board `REAL_RUNTIME` (`ao-spike.exe serve --port 3121` + Vite `:5181` + Playwright Edge, `AO_DATA_DIR=%TEMP%\ao-pt-smoke\ao-data`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`, 2 task cùng `project_id=repo` trên 2 worktree):**
  - `repo-7` (`feat/task-1-*`, worktree `...\worktrees\repo\repo-7`, có `API_SECRET` hardcoded trong `app.txt`): bấm **Chạy Harness** (`disabledAfterClick1=true`), chạy `codex` CLI thật (`4` rounds): `LINT_TEST PASS` (`snap:ec32d4d`) → `QA_REVIEW QA_FAIL` (`codex` `gpt-6-luna`) → `EXECUTOR_FIX` (`codex` `gpt-6.2-sol`) → `snap:3e5e8bd` → `LINT_TEST PASS` → `QA_PASS`, Inspector hiển thị **`History (1)`**.
  - `repo-8` (`feat/task-2-*`, worktree `...\worktrees\repo\repo-8`): bấm **Chạy Harness** (`disabledAfterClick2=true`), chạy `codex` CLI thật (`2` rounds, `snap:9de90e5`) → **`QA_PASS`**; cả `repo-7` và `repo-8` cùng lên cột **Ready** trên Board.
  - **Sửa tệp sau `QA_PASS` → tụt `Ready` live qua SSE:** Sửa `app.txt` ở `repo-7` → `repo-7` chuyển `STALE` (`worktree modified after QA_PASS`) và rời khỏi **Ready** trên Board (`NeedsReview` hiển thị) trong khi `repo-8` vẫn giữ **Ready**; tiếp tục sửa `app.txt` ở `repo-8` → `repo-8` chuyển `STALE` (`worktree modified after QA_PASS`) và rời khỏi **Ready**. (`SMOKE_PT_PASS`, exit 0).

## Bản vá phục hồi lúc khởi động (`/ponytail`, `codex/m2-slice-1-qa-round-fence`)
- **Lỗi đã sửa:** `daemon.go` gọi `ReconcileOnStartup` sau khi API đã mở nên có thể quét nhầm task B vừa nhận sau restart.
- **Thay đổi:**
  - [`harness_review_store.go`](file:///D:/Harness-Orchestrator-Lab/backend/internal/storage/sqlite/store/harness_review_store.go): tách `SnapshotActiveHarnessRuns` (`readDB`) và `ReconcileHarnessRunsSnapshot` (chờ tiến trình dừng ngoài lock, đối chiếu `ActiveRunID` + `ActiveStage` + `ActiveQARoundID` trong transaction ngắn).
  - [`coordinator.go`](file:///D:/Harness-Orchestrator-Lab/backend/internal/harnessloop/coordinator.go): thêm `CaptureStartupRuns` và `ReconcileCapturedRuns`.
  - [`daemon.go`](file:///D:/Harness-Orchestrator-Lab/backend/internal/daemon/daemon.go): chụp `preBootHarnessRuns` trước khi mở API, chỉ truyền danh sách đó vào `ReconcileCapturedRuns` sau khi host/runtime reconcile xong.
  - [`coordinator_test.go`](file:///D:/Harness-Orchestrator-Lab/backend/internal/harnessloop/coordinator_test.go): thêm `TestCoordinator_ReconcileCapturedRuns_OnlyRecoversPreAPISnapshotAndKeepsNewTaskB` (task A có trước restart, task B nhận sau khi chụp pre-API và trước khi dọn -> chỉ A bị phục hồi, B giữ khóa và đạt `QA_PASS`).
- **Kết quả test (`GOTOOLCHAIN=auto`, giữ `POL-02`, chưa commit/push):**
  - `go test -count=1 ./internal/storage/sqlite/store -run TestHarness`: **PASS** (`2.735s`)
  - `go test -count=1 ./internal/harnessloop/...`: **PASS** (`36.458s` — gồm verdict muộn, verdict trùng, cleanup chậm, restart A chờ/B Ready, và `OnlyRecoversPreAPISnapshotAndKeepsNewTaskB`)
  - `go test -count=1 ./internal/httpd/controllers -run TestHarness`: **PASS** (`13.687s`)
  - `go test -count=1 ./internal/daemon/... -run TestHarness`: **PASS** (`10.306s`)
  - `go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (exit 0)

## Chốt M2-Slice-1 & Đóng gói bộ skill Harness tối thiểu (`codex/m2-slice-1-qa-round-fence`)
- **Build & Smoke test `REAL_RUNTIME` (`ao-spike.exe`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`, `project_id=repo`, 2 worktree):**
  - `go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (exit 0).
  - `repo-1` (`feat/task-1`): bấm **Chạy Harness** qua UI -> `4` vòng (`LINT_TEST PASS -> QA_FAIL -> EXECUTOR_FIX -> LINT_TEST PASS -> QA_PASS`, `snap:b9193ac9ede9efe8` / `snap:687d10334ecb1467`).
  - `repo-2` (`feat/task-2`): bấm **Chạy Harness** qua UI -> `2` vòng (`LINT_TEST PASS -> QA_PASS`, `snap:b9193ac9ede9efe8` / `snap:687d10334ecb1467`).
  - Sửa `repo-1/app.txt` sau `QA_PASS`: API/SQLite ghi `reviewStatus: "STALE"` (`staleReason: "worktree modified after QA_PASS"`); trên Board không F5 (`task-2722`, `SMOKE_M2_FINAL_PASS`), thẻ `feat/task-1` (`repo-1`) rời cột `Ready` (`aInReady: 0`) sang `Needs you` (`aInNeedsYou: 1`) với nhãn **`Cần kiểm lại`** (`hasCanKiemLai: 1`), trong khi `feat/task-2` (`repo-2`) vẫn giữ ở `Ready` (`bStatus: "QA_PASS"`, `bInReady: 1`).
- **Bộ skill Harness tối thiểu đã đóng gói vào `.agents/` (đã thêm ngoại lệ từng tệp vào `.gitignore`, dẫn chiếu bằng đường dẫn tương đối trong `AGENTS.md`, giữ nguyên 3 skill upstream `ao-desktop-dev`, `bug-triage`, `pr-description`):**
  - Skills: `.agents/skills/agent-orchestrate/SKILL.md`, `.agents/skills/agent-plan-executor/SKILL.md`, `.agents/skills/agent-qa-tester/SKILL.md`, `.agents/skills/agent-review-scorecard/SKILL.md`
  - Rules: `.agents/rules/harness-company-workflow.md`, `.agents/rules/harness-execution-contract.md`, `.agents/rules/harness-review-scorecard.md`
  - Kiểm tra trên bản sao sạch không dùng skill cài sẵn trên máy: `CLEAN_CHECKOUT_SKILLS_OK` (exit 0).

## Xác minh Stage A Full Auto (`verifier-fa`, `codex/m2-slice-1-qa-round-fence`)
- **Build & Test đơn vị / Tích hợp (KHÔNG PHẢI `REAL_RUNTIME`, `GOTOOLCHAIN=auto`):**
  - `go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (exit 0).
  - `go test -count=1 ./internal/harnessloop/...`: **PASS** (`69.982s`).
  - `go test -count=1 ./internal/httpd/controllers -run TestHarness`: **PASS** (`13.481s`).
  - `go test -count=1 ./internal/daemon/... -run TestHarness`: **PASS** (`33.272s`).
  - `go test -count=1 ./internal/storage/sqlite/store -run TestHarness`: **FAIL** (`2.679s`) ở 3 ca có sẵn trong `harness_review_store_test.go` (`TestHarnessReviewReconcileInterruptedRuns`, `TestHarnessReviewBlocksVerdictResubmissionWhenNeedsYou`, `TestHarnessReviewReconcileDoesNotBlockConcurrentQAPass` — cùng lỗi `shared worktree has an active or blocked task`); nhóm `TestHarnessFullAuto*` đạt.
- **Kịch bản A `REAL_RUNTIME` (`ao-spike.exe serve --foreground --port 3131` + `codex` CLI thật, `AO_DATA_DIR=%TEMP%\ao-fa-scA\ao-data`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`):** **PASS (tuần tự & stale watcher)**
  - `batch_id`: `d735edd4-f6be-4c2e-bcd1-3ce89d4516f7` (`COMPLETED`, `total_count=3`, `done_count=3`, `blocked_count=0`).
  - 3 session `repo-1`, `repo-2`, `repo-3` dùng chung `workspace_path` (`...\ao-fa-scA\ao-data\worktrees\repo\repo-1`) chạy tuần tự đúng thứ tự `1 -> 2 -> 3` không chồng chéo Executor:
    - `repo-1` (`run_id=9485ab60-938a-47ed-a590-4cbf873273cd`): `INIT` -> `LINT` (`snap:0461692550772ab1`) -> `QA_PASS` -> handoff commit `985bc459450b00b60f69930bcf6ed7d9f435301c` (tạo `a.txt`), giữ nguyên `QA_PASS` (`stale_reason=""`) suốt >6.5 phút trong khi `repo-2` và `repo-3` chạy qua nhiều chu kỳ `startHarnessStaleWatcher` (1s/lần).
    - `repo-2` (`run_id=292c3473-884b-4ace-ad33-c9ac059ec101`): bắt đầu sau khi `repo-1` xong (`18:42:45`), `QA_FAIL` -> `EXECUTOR_FIX` (`18:45:27..18:46:47`) -> `QA_PASS` (`18:47:12`).
    - `repo-3` (`run_id=bb44b52b-baf2-4ee5-ab70-5ce60a853b62`): bắt đầu sau khi `repo-2` xong (`18:47:13`) -> `QA_PASS` (`18:49:21`).
  - Log: `C:\Users\DTVS\AppData\Local\Temp\ao-fa-scA\ao-serve.log`, `C:\Users\DTVS\AppData\Local\Temp\ao-fa-scA\scenarioA-monitor.log`.
- **Kịch bản B `REAL_RUNTIME` (`ao-spike.exe serve --foreground --port 3132` + `codex` CLI thật, `AO_DATA_DIR=%TEMP%\ao-fa-scB\ao-data`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`):** **FAIL**
  - `batch_id`: `f4f9aef8-0c69-4166-b844-8ad3e9151caa`, `session_id`: `repo-1`, `run_id`: `2a9399b1-b89b-4c24-aff5-355b80a16419` (`review_status=INITIAL_EXEC`, `active_stage=INIT`, `active_pid=31312`, `initial_exec_done=0`).
  - Khi kill tiến trình daemon `ao-spike.exe` (`PID 30104`) giữa `INITIAL_EXEC`, tiến trình `persistenthost` (`PID 31312`) cũng thoát theo (`OLD_EXECUTOR_31312_ALIVE=False`).
  - Khi khởi động lại daemon #2 (`ao-serve-2.log`), `FullAutoManager.RecoverOnStartup` gọi `repo-1` lúc `18:50:53.310` nhưng `buildHarnessInitialExecFn` (`sessionSvc.Send`) lỗi ngay lúc `18:50:53.315`: `"Initial Executor turn failed: session send initial exec: the agent controller for this session is not running"`, làm `repo-1` chuyển `NEEDS_YOU` / `BLOCKED` (`done_count=0`, `blocked_count=1`, batch `COMPLETED`) thay vì khôi phục controller và chạy tiếp.
  - Log: `C:\Users\DTVS\AppData\Local\Temp\ao-fa-scB\ao-serve-1.log`, `C:\Users\DTVS\AppData\Local\Temp\ao-fa-scB\ao-serve-2.log`.
- **Chạy lại Kịch bản B sau bản vá `ResumeAgent` & sửa 3 test `store` (`verifier-fa`):** **PASS**
  - `go test -count=1 ./internal/storage/sqlite/store -run TestHarness`: **PASS** (`2.732s`, toàn bộ pass).
  - **Kịch bản B2 `REAL_RUNTIME` (`ao-spike.exe serve --foreground --port 3133` + `codex` CLI thật, `AO_DATA_DIR=%TEMP%\ao-fa-scB2\ao-data`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`):**
    - `batch_id`: `a12c61a2-fc85-4e54-92f7-4d8e936d6d6e`, `session_id`: `repo-1`.
    - Vòng 1 (`run_id=0a216e2f-ff75-4f04-aed2-0bed9894b748`, `active_stage=INIT`, `active_pid=30596`, `initial_exec_done=0`): kill daemon #1 (`PID 29780`) giữa `INITIAL_EXEC` -> `persistenthost` (`PID 30596`) thoát theo trên Windows (`OLD_EXECUTOR_ALIVE=False`); vòng 1 ghi `INTERRUPTED` (`repo-1:INIT:1df5934d6690fdfd898cafcabee925fa2a3fad77:1`). (Khóa giữ khi PID còn sống đã được xác minh thêm ở mức integration qua `TestHarnessFullAuto_RestartRecovery_InitialExecInFlight_KeepsLockUntilExecutorStopped`).
    - Khởi động lại daemon #2 (`ao-serve-2.log`): `FullAutoManager.RecoverOnStartup` nối lại `repo-1` đúng 1 lần qua `sendSessionPromptWithResume` (`ResumeAgent` + `Send`, `run_id=f70d2792-0f6f-4c45-b41c-8ceb4c6a1913`): `INIT` (`PASS`) -> `LINT` (`PASS`, `39c2753acd1a4c53f9af04ee590db1c019768b11`) -> `QA` (`PASS`, `39c2753acd1a4c53f9af04ee590db1c019768b11`), `initial_exec_done=1`, item `DONE`, batch `COMPLETED` (`done_count=1`, `blocked_count=0`).
    - Log: `C:\Users\DTVS\AppData\Local\Temp\ao-fa-scB2\ao-serve-1.log`, `C:\Users\DTVS\AppData\Local\Temp\ao-fa-scB2\ao-serve-2.log`, `C:\Users\DTVS\AppData\Local\Temp\ao-fa-scB2\scenarioB2-monitor.log`.

## Xác minh Stage B UI + Live Board SSE (`verifier-fa`, `codex/m2-slice-1-qa-round-fence`)
- **Frontend Typecheck, Vitest & Build:**
  - `npm run typecheck` (`tsgo --noEmit`): **PASS** (exit 0).
  - `npx vitest run --config vite.renderer.config.ts src/renderer/components/HarnessFullAutoButton.test.tsx src/renderer/components/settings/HarnessRoleRoutingSection.test.tsx`: **PASS** (`2 files, 7/7 tests`: 4 `HarnessFullAutoButton` + 3 `HarnessRoleRoutingSection`, gồm lọc provider read-only cho `QA`).
  - `npx vite build --config vite.renderer.config.ts`: **PASS** (exit 0, 9617 modules, `2m 14s`).
- **Playwright Headless (`ao-spike.exe serve --port 3134` + Vite `:5182`, `AO_DATA_DIR=%TEMP%\ao-fa-stageB\ao-data`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`, `#/projects/repo`):** **PASS** (`exit 0`)
  - `Settings -> Phân vai`: hiển thị đủ 4 vai trò `Orchestrator`, `Executor`, `QA`, `CTO` (`SETTINGS_PHAN_VAI_OK: 4 roles visible`).
  - Board toolbar `Full Auto`: mở menu gồm `Đến khi xong`, `Chạy trong X giờ` (mặc định `8`), và tóm tắt role (`FULL_AUTO_MENU_OK: defaultHours=8`).
  - Bấm `Đến khi xong` -> UI cập nhật live qua SSE (không F5) hiển thị tiến độ `0/2` và nút `Dừng` (`FULL_AUTO_RUNNING_LIVE_SSE_OK`).
  - Bấm `Dừng` -> UI cập nhật live qua SSE (không F5) sang trạng thái dừng (`FULL_AUTO_STOP_LIVE_SSE_OK`).
  - Screenshots & logs: `C:\Users\DTVS\AppData\Local\Temp\ao-fa-stageB\stageB-settings-phan-vai.png`, `stageB-full-auto-menu.png`, `stageB-full-auto-running.png`, `stageB-full-auto-stopped.png`, `ao-serve.log`, `vite-dev.log`.

## Chốt xác minh cuối Full Auto (`verifier-fa-3`, sau tích hợp 3 lane `@merge-handoff`, `@exec-grant-cfg`, `@qa-journey`)
- **Build & Test đơn vị / Tích hợp (KHÔNG PHẢI `REAL_RUNTIME`, chạy với `-count=1`):**
  - `go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (exit 0).
  - `go test -count=1 ./internal/storage/sqlite/... -run "TestMigrationVersionLedger|TestHarness"`: **PASS** (`sqlite` `0.328s`, `store` `3.348s`, exit 0).
  - `go test -count=1 ./internal/harnessloop/...`: **PASS** (`92.660s`, exit 0).
  - `go test -count=1 ./internal/httpd/controllers -run TestHarness`: **PASS** (`16.503s`, exit 0).
  - `go test -count=1 ./internal/daemon/... -run TestHarness`: **PASS** (`47.645s`, exit 0).
- **Kịch bản B3 `REAL_RUNTIME` — CLI sống sót qua lần kill daemon #1 (`ao-spike.exe serve --foreground --port 3135` + `codex` CLI thật, `AO_DATA_DIR=%TEMP%\ao-fa-scB3\ao-data`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`):** **PASS**
  - `batch_id`: `9c072548-2d91-46eb-acc2-319ed6eaaa57`, `session_id`: `repo-1`, `run_1`: `5b918cfc-86fe-4bfa-96cd-70cfe2768fa3`.
  - Giữa `INITIAL_EXEC` (`13:40:47.532Z`), `persistenthost` (`ao-spike.exe`, `PID=28100`, `StartTime=2026-12-09T13:40:41.0619998Z`, tiến trình con `codex.exe` `PID=25328`) đang chạy.
  - Kill chỉ daemon #1 (`PID=9296`, `SIGKILL` lúc `13:40:49.038Z`) -> kiểm tra lại lúc `13:40:51.066Z` xác nhận `PID=28100` (`StartTime=2026-12-09T13:40:41.0619998Z`) **vẫn sống**.
  - Khởi động daemon #2 (`PID=25816` lúc `13:40:51.078Z`, listening `13:40:51.423Z`) trong lúc `PID=28100` còn sống: `ReconcileCapturedRuns` -> `buildHarnessConfirmRunStoppedFn` nhận diện `repo-1` (`20:40:51.430+07:00`), giữ khóa đến khi dừng sạch `PID=28100` qua `StopForOwner` và ghi `INTERRUPTED` cho `run_1`, không chạy song song turn thứ hai.
  - Sau khi cleanup hoàn tất (`20:40:52.425+07:00`), `FullAutoManager.RecoverOnStartup` nối lại đúng **1** lần (`run_2=082ab315-919e-4463-b2ee-ce140c6e6b06`): `INIT (PASS)` -> `LINT (PASS)` -> `QA (QA_FAIL)` -> `FIX (snap:441a69ae695e1a9c)` -> `LINT (PASS)` -> `QA (PASS)`, `handoff_revision=19ff440e2cfd2f97fe925adb170c43d191a2e611`, item `DONE`, batch `COMPLETED` (`total_count=1`, `done_count=1`, `blocked_count=0`).
  - Log: `C:\Users\DTVS\AppData\Local\Temp\ao-fa-scB3\ao-serve-1.log`, `C:\Users\DTVS\AppData\Local\Temp\ao-fa-scB3\ao-serve-2.log`, `C:\Users\DTVS\AppData\Local\Temp\ao-fa-scB3\scenarioB3-monitor.log`.


## Role Routing khi giao task, Blocker/Dependency trên Board & Xác minh cô lập (`codex/m2-slice-1-qa-round-fence`)
- **Test tự động sau bản vá cuối (`-count=1`):**
  - `go test -count=1 ./internal/service/session -run TestDelegateTaskAppliesHarnessRoleRouting`: **PASS** (`0.400s` — kiểm `agy` giữ provider/model và bỏ qua `effort` không hỗ trợ; `codex` áp dụng đủ provider/model/effort).
  - `go test -count=1 ./internal/harnessloop/...`: **PASS** (`80.887s` — gồm `TestFullAuto_NeedsYouDuringInitialExecStopsTurnAndAllowsIndependentWorktree`).
  - `go test -count=1 ./internal/daemon/... -run TestHarness`: **PASS** (`43.235s` — gồm `TestHarnessBlockerFromReport_PersistsSurvivesCheckpointAndDeduplicates`).
  - `npm run typecheck`: **PASS** (exit `0`); `npx vitest run --config vite.renderer.config.ts src/renderer/components/HarnessFullAutoButton.test.tsx src/renderer/components/settings/HarnessRoleRoutingSection.test.tsx`: **PASS** (`2 files, 9/9 tests`).
  - `go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (exit `0`).
- **Xác minh Board thật trên daemon cô lập (`ao-spike.exe serve --foreground --port 3136` + Vite `:5186`, `AO_DATA_DIR=%TEMP%\ao-keywebsite-verify\ao-data`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`, giữ nguyên app chính đang mở):** **PASS (`VERIFY_EXIT=0`)**
  - Giao task thủ công (`POST /api/v1/orchestrators/delegate`, `projectId=keywebsite-test`) không truyền harness -> `keywebsite-test-1` tự nhận `harness="agy"`.
  - Worker `keywebsite-test-2` báo `needs_input` (`"missing connector github-pat"`): Board tự cập nhật **không F5** sang **`Needs you · missing connector github-pat`** (`BOARD_NEEDS_YOU_LIVE_NO_F5_OK`) và giữ nguyên sau `checkpoint` preflight (`PREFLIGHT_PRESERVES_BLOCKER_OK`).
  - Worker độc lập `keywebsite-test-3` (`harness="agy"`, Grant `PHASE_2` trên worktree riêng) chạy qua Full Auto (`batch_id=77c56a24-ba79-4b57-86d1-6c7188206dfe`): `INIT (PASS, exec=agy/gemini-4-neon)` -> `LINT_TEST (PASS)` -> `QA_REVIEW (PASS, rev=codex/gpt-6-luna)` -> **`QA_PASS`** (`totalCount=1, doneCount=1, blockedCount=0`), trên Board không F5 hiện đồng thời cả blocker `Needs you` lẫn `Ready` (`BOARD_FINAL_NO_F5: {"hasBlocker":true,"hasReady":true}`).
  - Log & ảnh chụp: `C:\Users\DTVS\AppData\Local\Temp\ao-keywebsite-verify\ao-serve.log`, `ao-serve.err.log`, `vite-dev.log`, `isolated-board-needs-you.png`.

## Sửa lỗi phân vai `ao spawn` & Nghiệm thu từ chat Orchestrator thật (`codex/m2-slice-1-qa-round-fence`)
- **Nguyên nhân & Bản vá:**
  - `backend/internal/cli/spawn.go` (`resolveSpawnHarness`): bỏ tự điền `project.Config.Worker.Agent` khi gọi `ao spawn` không truyền `--agent`, trả về chuỗi rỗng để daemon áp dụng thứ tự phân vai (`Grant -> Task -> Project -> App -> legacy Worker/Orchestrator fallback`).
  - `backend/internal/service/session/service.go` (`applyHarnessRoleDefaults`): giữ nguyên `Effort` từ cấu hình vai thay vì âm thầm bỏ qua khi adapter không hỗ trợ, để `session_manager`/`spawn()` báo lỗi rõ `UNSUPPORTED_EFFORT`.
- **Unit tests sau bản vá cuối (`-count=1`):**
  - `go test -count=1 ./internal/cli -run "TestSpawnResolves|TestResolveSpawnHarness"`: **PASS** (`0.550s`).
  - `go test -count=1 ./internal/service/session -run "TestDelegateTaskAppliesHarnessRoleRouting|TestSpawn"`: **PASS** (`0.484s`).
  - `go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (`exit 0`).
- **Nghiệm thu `REAL_RUNTIME` từ chat Orchestrator thật trên daemon cô lập (`ao.exe serve --foreground --port 3137` + Vite `:5187`, `AO_DATA_DIR=%TEMP%\ao-orch-role-verify\ao-data`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`, giữ nguyên app chính đang mở):** **PASS (`VERIFY_EXIT=0`)**
  - Cấu hình: `project.config.worker.agent = "codex"` (cấu hình cũ); Role Configs: `ORCHESTRATOR = codex / gpt-6-luna / medium`, `EXECUTOR = agy / gemini-4-hydrogen`, `TESTER (QA) = codex / gpt-6-luna / medium`.
  - **Orchestrator (`orch-role-test-1`):** `codex / gpt-6-luna / medium` nhận tin nhắn chat, tự chạy `ao spawn` **không truyền `--agent`** và tạo worker **`orch-role-test-2`** (`Agy KeyWebsite Task`).
  - **Executor (`orch-role-test-2`):** `agy / gemini-4-hydrogen` (`effort=""`), thẻ tự hiện trên Kanban **không cần F5** (`BOARD_SHOWS_NEW_CARD_NO_F5_OK`) và ghi `hello.txt` (`hello-from-agy`).
  - **Grant & QA độc lập (`run_id=683e2eac-fd4e-4c8e-b44b-0cdece83b71a`, `revision=snap:1c4abdfeafc6c72a`, `owner_ol_id=OL-ORCH-AGY-QA`, `phase=PHASE_2`):**
    - `LINT`: **PASS** (`executor=agy/gemini-4-hydrogen`, `reviewer=codex/gpt-6-luna`).
    - `QA`: **PASS** (`executor=agy/gemini-4-hydrogen`, `reviewer=codex/gpt-6-luna` — kiểm tra file `hello.txt` có nội dung `hello-from-agy`, không có lỗi).
    - Board tự chuyển **`Ready`** **không cần F5** (`BOARD_READY_NO_F5_OK`).
  - Log & ảnh chụp: `C:\Users\DTVS\AppData\Local\Temp\ao-orch-role-verify\ao-serve.log`, `ao-serve.err.log`, `vite-dev.log`, `orch-agy-codex-ready.png`, `ao-data\ao.db`.

## Sửa lỗi đổi provider vẫn giữ model/effort cũ & Nghiệm thu đổi `Agy` -> `Codex` trong cùng phiên (`codex/m2-slice-1-qa-round-fence`)
- **Bản vá gọn:**
  - `backend/internal/storage/sqlite/store/harness_review_store.go` (`resolveRoleConfigQuery`): khi scope con đổi sang `Provider` khác với `resolved.Provider`, xóa `Model`, `Effort` và `Fallbacks` kế thừa từ provider cũ, chỉ dùng lựa chọn mới hoặc rỗng (mặc định của provider mới).
  - `backend/internal/service/session/service.go` (`applyHarnessRoleDefaults`): khi Owner chọn `cfg.Harness` tường minh khác với provider của role config, không lấy `Model`/`Effort` từ role config cũ.
  - `backend/internal/daemon/daemon.go` (`resolveExecutorRoleTarget`) & `backend/internal/harnessloop/coordinator.go` (`TriggerReview`): giữ nguyên cấu hình đã khóa trong Grant (`lockedExec`/`lockedTester`), chỉ fallback sang `ResolveRoleConfig` khi chưa khóa và cùng provider.
- **Unit tests & Build (`-count=1`):**
  - `go test -count=1 ./internal/storage/sqlite/store -run "TestHarnessRoleConfig"`: **PASS** (`1.638s` — gồm `TestHarnessRoleConfigProviderChangeClearsModelAndEffort`).
  - `go test -count=1 ./internal/service/session -run "TestDelegateTaskAppliesHarnessRoleRouting"`: **PASS** (`0.417s` — gồm ca chọn `RequestedAgent: codex` không kế thừa model/effort của `agy`).
  - `go test -count=1 ./internal/harnessloop -run "TestCoordinator|TestRole"`: **PASS** (`28.783s`).
  - `go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (`exit 0`).
- **Nghiệm thu `REAL_RUNTIME` trên cùng daemon cô lập (`:3138` / `:5188`, `AO_DATA_DIR=%TEMP%\ao-provider-switch-verify\ao-data`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`) và cùng chat Codex Orchestrator (`provider-switch-test-1`, không build lại hay restart giữa 2 lượt):** **PASS (`VERIFY_EXIT=0`)**
  - **Task A (`provider-switch-test-2`):** `harness="agy"`, `model="gemini-4-hydrogen"`, `effort=""`, thẻ tự hiện trên Kanban không F5 (`BOARD_SHOWS_TASK_A_NO_F5_OK`), đã ghi `a.txt` (`task-a-agy`), Grant khóa `EXECUTOR = agy / gemini-4-hydrogen`.
  - **Đổi Settings (`EXECUTOR`: `agy` -> `codex` / `gpt-6-luna` / `high`) rồi giao tiếp trong cùng chat `provider-switch-test-1` (không `--agent`):**
  - **Task B (`provider-switch-test-3`):** `harness="codex"`, `model="gpt-6-luna"`, `effort="high"`, thẻ tự hiện trên Kanban không F5 (`BOARD_SHOWS_TASK_B_NO_F5_OK`), worker CLI chạy xong và ghi `b.txt` (`task-b-codex`). Task A vẫn giữ nguyên `agy / gemini-4-hydrogen` (`TASK_A_KEEPS_OLD_CONFIG_OK`).
  - Log & ảnh chụp: `C:\Users\DTVS\AppData\Local\Temp\ao-provider-switch-verify\ao-serve.log`, `ao-serve.err.log`, `vite-dev.log`, `provider-switch-board.png`, `ao-data\ao.db`.

## Tối ưu phản hồi UI & Full Access mặc định (`codex/m2-slice-1-qa-round-fence`)
- **Nguyên nhân & Bản vá gọn:**
  - `frontend/src/renderer/components/Sidebar.tsx`: bỏ `warmUpAgent` (`resumeAgentOnOpen`) và `prefetchWhenResting` trên `onMouseEnter`/`onMouseMove` để hover sidebar chỉ hiện preview từ dữ liệu đã có (`0` lượt resume khi rê chuột), chỉ resume đúng `1` lần khi mở chat hoặc gửi.
  - `frontend/src/renderer/hooks/useAgentAccounts.ts` & `useAgentReadinessQuery.ts`: thêm `staleTime: 60_000` cho `useAgentAccounts`, `useAgentAccountUsage`, `useSessionAgentAccounts` và gộp request trùng (`ensureReadinessInFlight`) trong `ensureAgentReadiness`.
  - `frontend/src/renderer/components/chat/ChatComposer.tsx`: hiển thị ngay nhãn `"Đang gửi…"` (`data-sending="true"`) khi `submitting || sendPending` mà không khóa chuyển view, giữ nội dung lỗi ở dải unsent để gửi lại.
  - `backend/internal/storage/sqlite/migrations/20261210100000000_default_permission_mode.sql`, `app_settings_store.go`, `service/settings/service.go`, `controllers/settings.go`, `service/session/service.go`, `daemon/daemon.go`, `session_manager/manager.go`, `GeneralSettingsSection.tsx`: thêm cấu hình `defaultPermissionMode` (`PATCH /api/v1/settings/default-permission-mode`, mặc định `Full Access` = `bypass-permissions` khi Owner chọn) áp dụng cho agent mới ở chế độ thường và Full Auto; QA/CTO giữ nguyên chế độ chỉ đọc (`--sandbox read-only` / `--sandbox --mode auto`).
- **Kiểm chứng tự động (`-count=1` & Vitest):**
  - `go test -count=1 ./internal/storage/sqlite/... -run "TestMigrationVersionLedger|TestSetDefaultSessionMode|TestAppSettings"`: **PASS**.
  - `go test -count=1 ./internal/service/settings/... ./internal/httpd/controllers -run "TestSettings|TestHarness"`: **PASS** (`1.207s` / `11.614s`).
  - `go test -count=1 ./internal/service/session -run "TestDelegateTaskAppliesHarnessRoleRouting|TestSpawn"`: **PASS** (`0.571s`).
  - `go test -count=1 ./internal/session_manager -run "TestChatSpawn|TestSpawnPermission"` & `./internal/adapters/chatdriver/agyacp -run TestPermissionPolicy`: **PASS** (`1.271s` / `0.188s`).
  - `go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (`exit 0`).
  - `npm run typecheck`: **PASS** (`0` lỗi).
  - `npx vitest run --config vite.renderer.config.ts src/renderer/components/settings/GeneralSettingsSection.test.tsx src/renderer/components/Sidebar.test.tsx src/renderer/components/chat/ChatComposer.optimistic.test.tsx`: **PASS** (`260/260` + `22/22`).
- **Đo trước/sau & Nghiệm thu `REAL_RUNTIME` trên daemon cô lập (`:3139` / `:5189`, `AO_DATA_DIR=%TEMP%\ao-perf-after\ao-data`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`):** **PASS (`AFTER_VERIFY_EXIT=0`)**
  - Hover 2 phiên đã dừng: **Trước** `48` requests, **`2` resume** -> **Sau** `38` requests, **`0` resume**; bấm mở phiên đã dừng -> **`1` resume** (`openMs=258ms`).
  - Chuyển Chat ↔ Board: `boardReqCount` giảm **`12 -> 6`**; gửi tin khi `/send` chậm `1200ms` -> `"Đang gửi…"` hiện sau **`207ms`**, chuyển Board trong lúc gửi mất **`284ms`**.
  - Full Access (`bypass-permissions`): `perf-after-test-4` (**Codex**) và `perf-after-test-5` (**Agy**) đều nhận `session_permissions="bypass-permissions"` và chạy xong không cần Accept lặp; Codex QA (`--sandbox read-only`) trả **`200 QA_PASS`** và Board tự lên `Ready` qua SSE.

## Sửa luồng mở lại chat khi mất worktree & Nghiệm thu resume với Codex CLI thật (`codex/m2-slice-1-qa-round-fence`)
- **Xác định nguyên nhân:**
  1. Trong smoke test trước (`ao-perf-after`), gọi `POST /api/v1/sessions/{id}/kill` đã xóa worktree của `perf-after-test-2` trên đĩa rồi giữ row bằng SQLite `UPDATE`, nên `cfg.Workdir` không còn tồn tại.
  2. Ở phía app, `persistenthost/host.go` không kiểm tra sự tồn tại của `cfg.Workdir` trước `spawnDetached`, dẫn tới `cmd.Start()` trên Windows trả lỗi OS thô `"The directory name is invalid"` (409 `CHAT_DRIVER_UNAVAILABLE`) thay vì báo rõ mất worktree.
- **Bản vá gọn:**
  - `backend/internal/ports/chat.go`: thêm `ErrChatWorkspaceMissing`.
  - `backend/internal/adapters/chatdriver/persistenthost/host.go`: kiểm tra `os.Stat(cfg.Workdir)` là thư mục tồn tại trước khi `spawnDetached`, trả `ports.ErrChatWorkspaceMissing` nếu thiếu.
  - `backend/internal/service/session/service.go` (`mapSessionError`): map `ErrChatWorkspaceMissing` -> `409 SESSION_WORKSPACE_MISSING` (`"Không tìm thấy thư mục worktree của phiên này (có thể đã bị xóa)."`).
  - `frontend/src/renderer/hooks/useCanResumeAgent.ts`: map `SESSION_WORKSPACE_MISSING` sang thông báo rõ trên UI.
- **Unit tests & Build (`-count=1`):**
  - `go test -count=1 ./internal/adapters/chatdriver/persistenthost/... ./internal/service/session -run "TestResume|TestHost|TestSession"`: **PASS** (`3.664s` / `2.330s`).
  - `go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (`exit 0`).
- **Nghiệm thu `REAL_RUNTIME` trên daemon cô lập với Codex CLI thật (`ao-resume-verify`, `:3139` / `:5189`, `AO_DATA_DIR=%TEMP%\ao-resume-verify\ao-data`):** **PASS (`RESUME_VERIFY_EXIT=0`)**
  - Hover 3 phiên đã dừng (`resume-test-1`, `resume-test-2`, `resume-test-3`): **`HOVER_RESUME_COUNT: 0`**.
  - Bấm mở `resume-test-1` (worktree còn nguyên): **`1` lượt `POST /api/v1/sessions/resume-test-1/resume-agent` (`200`)**, gửi tin `"Reply with the exact token RESUME_CHAT_OK"` -> Codex CLI thật trả lời (`RESUMED_AGENT_REPLIED: true`).
  - Bấm mở `resume-test-3` (đã xóa thư mục worktree): **`POST /api/v1/sessions/resume-test-3/resume-agent` (`409`)**, UI hiện thông báo `"Không tìm thấy thư mục worktree của phiên này (có thể đã bị xóa)."` (`MISSING_WORKTREE_UI_ERROR_SHOWN_OK`).
  - Log & ảnh chụp: `C:\Users\DTVS\AppData\Local\Temp\ao-resume-verify\ao-serve-2.err.log`, `resume-missing-wt.png`.

## Sửa trạng thái Kanban & Nghiệm thu luồng audit Orchestrator trên FastRestore (`codex/m2-slice-1-qa-round-fence`)
- **Bản vá gọn:**
  - `frontend/src/renderer/lib/harness-grant-api.ts` (`applyHarnessGrantToSession`):
    - Tách `hasPendingAccept` (`activity.state === "waiting_input"` -> cột `Needs you` `"Chờ duyệt (Accept)"`; khi duyệt/từ chối SSE xóa trạng thái chờ và tính lại cột theo trạng thái thực tế).
    - Tách `applyReviewStageToSession` áp dụng thống nhất cả khi có và chưa có Grant: `LINT_TEST`/`QA_REVIEW` -> `Validating`, `QA_PASS` -> `Ready`, `QA_FAIL`/`CTO_ARBITRATION` -> `Needs you` kèm lý do (`qaFailReason`), `STALE` -> `Needs you` `"Cần kiểm lại"`. Thẻ mới có `report --done` nhưng chưa có verdict QA chính thức không tự lên `Ready`.
  - `frontend/src/renderer/components/SessionsBoardAdapters.tsx` (`harnessCardStatusPresentation`): đồng bộ badge/màu/nhãn với các trạng thái trên.
  - `backend/internal/storage/sqlite/store/harness_review_store.go`: cập nhật `needs_you_reason` khi `QA_FAIL`/`CTO_ARBITRATION` và xóa khi `QA_PASS`.
  - `backend/internal/cli/harness_review.go` & `root.go`: thêm lệnh `ao harness-review run <sessionId>` và `ao harness-review status <sessionId>` nối luồng audit từ chat Orchestrator vào endpoint cấu trúc của daemon (giữ nguyên kiểm tra Grant, QA chỉ đọc và không tự bấm Accept).
- **Kiểm chứng:**
  - `go build -o ..\ao-spike.exe ./cmd/ao`: **PASS** (`exit 0`); `go test -count=1 ./internal/storage/sqlite/store -run "TestHarness"`: **PASS** (`2.900s`).
  - `npm run typecheck`: **PASS** (`0` lỗi); `HarnessFullAutoButton.test.tsx`: **PASS** (`6/6`).
  - **Nghiệm thu `REAL_RUNTIME` trên dự án `FastRestore` (`ao-fastrestore-kanban`, `:3139` / `:5189`, không sửa code FastRestore):** **PASS (`FASTRESTORE_VERIFY_EXIT=0`)**
    - Orchestrator (`fastrestore-1`, `codex / gpt-6-luna`) tự chia 2 thẻ lên Board không F5: `fastrestore-2` (`FR Tech Check`, `agy / gemini-4-hydrogen`) và `fastrestore-3` (`FR AppData Audit`, `agy / gemini-4-hydrogen`).
    - Sau `ao report --done` chưa có QA verdict: `fastrestore-2` ở `Working sessions` (không lên `Ready`).
    - Pending approval -> `Needs you sessions` (`Chờ duyệt Harness`), duyệt xong rời trạng thái chờ (`Đã duyệt · Chờ chạy`).
    - Orchestrator chạy `ao harness-review run fastrestore-2`: `Validating` (`sawValidating: true`) -> Codex QA (`--sandbox read-only`) trả `QA_PASS` -> `Ready sessions` (`sawReady: true`) không F5.
    - Gửi verdict sai revision (`wrong-revision-000`): trả **`409`**, `fastrestore-2` giữ nguyên `Ready sessions`.
    - `fastrestore-3` qua QA độc lập: **`200 QA_PASS`**.
    - Ảnh chụp & log: `C:\Users\DTVS\AppData\Local\Temp\ao-fastrestore-kanban\fastrestore-kanban-verified.png`, `ao-serve.err.log`.

## Bàn giao 11/12/2026 — Full Auto và QA sau restart

- **Đã kiểm chứng trên daemon cô lập:** Giao audit từ chat, phân vai theo Settings, Grant `READ_ONLY` trên thẻ gốc và Executor Codex bị chặn ghi ngay cả khi app mặc định Full Access. Quyền chỉ đọc còn hiệu lực sau restart và mở lại phiên. Adapter Agy chưa hỗ trợ ép chỉ đọc cho Executor audit, nên thẻ chuyển `Needs you` trước khi chạy.
- **QA sau duyệt Grant:** Hai ca kiểm thực tế gồm duyệt khi chat giao việc đã `exited` và restart ngay sau khi lưu Grant kèm duyệt lặp. Đúng chat cha được mở lại. Mỗi thẻ có đúng một vòng QA. Board cập nhật `Validating → Needs you` hoặc `Ready` qua SSE, không F5. Bằng chứng cục bộ nằm trong `%TEMP%/ao-yt-qa-resume`.
- **Model Agy:** Lượt test cấu hình Neon Medium nhưng runtime chạy Hydrogen High. Chat hiển thị model thực tế và báo dùng model dự phòng. Khi runtime chưa xác nhận, UI hiện `Chưa xác nhận`.
- **Việc cần làm tiếp:** Sửa kiểm tra trùng và phục hồi ở đoạn **sau khi ghi vòng `LINT` nhưng trước khi tạo vòng `QA`**. `harness_grant_store.go` đang đếm mọi vòng sau khi duyệt, kể cả `LINT`, và `harness_review_store.go` có thể đánh dấu dispatch `REVIEW_STARTED` khi giữ khóa cho lượt lint. Test restart đúng điểm này. Yêu cầu Grant giữ nguyên, QA chạy đúng một lần trên thẻ và revision đã duyệt, Board cập nhật không F5.
- **Nghiệm thu Full Loop còn lại:** Chạy một task sửa lỗi nhỏ trên dự án thật qua Full Auto để xác minh `Executor → QA_FAIL → tự sửa → QA_PASS` và người dùng chỉ cần kiểm kết quả cuối. Giữ giới hạn một Orchestrator đang hoạt động mỗi dự án. Quản lý tài khoản Agy giữ tắt theo `POL-02`. Xoay tài khoản thuộc lát riêng.
- **OpenAPI:** `TestRouteSpecParity` vẫn fail ở 15 route Harness, gồm Grant, Review, role config, lệnh kiểm thử dự án và quyền mặc định. Bổ sung spec và sinh lại client TypeScript trước khi chốt phát hành.

## Xác minh độc lập Full Loop, Restart sau LINT & Sẵn sàng Owner UAT (`verifier-fl`, 11/12/2026)

- **Phạm vi & môi trường cô lập (`POL-02`):**
  - Không sửa mã nguồn Go/TS sản phẩm; không đụng repo ngoài (`AppDowloadYoutube` giữ nguyên).
  - Dự án thử nghiệm cô lập: `C:\Users\DTVS\AppData\Local\Temp\ao-fl-verify\sample-app` (`project_id=sample-app`, bare remote `sample-origin.git`, commit nền `6351308e090938e250e54f5f505d73421c496065`, `lintCmd="npm run lint"`, `testCmd="npm test"`, `realAppTestCmd="npm run test:realapp"`).
  - Dữ liệu daemon cô lập: `AO_DATA_DIR=C:\Users\DTVS\AppData\Local\Temp\ao-fl-verify\ao-data`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`, `defaultPermissionMode=bypass-permissions`.
  - Binary & UI: `D:\Harness-Orchestrator-Lab\ao-spike.exe` (`serve --foreground --port 3141`, `AO_ALLOWED_ORIGINS=app://renderer,http://127.0.0.1:5191,http://localhost:5191`) + Vite renderer (`127.0.0.1:5191`, `VITE_AO_API_BASE_URL=http://127.0.0.1:3141`), Playwright headless (`boardReloadCount=1`, không F5 trong suốt luồng SSE).

- **ID & cấu hình vai thực tế (`sample-app`):**
  - **Phân vai (`harness_role_configs` & `locked_role_configs_json`):**
    - `ORCHESTRATOR`: `agy` / `gemini-4-hydrogen-medium` / effort `""` *(ghi chú: `agy models` live trên máy chỉ cung cấp `gemini-4-hydrogen-{low,medium,high,xhigh}`, không có model `neon` trong catalog)*.
    - `EXECUTOR`: `codex` / `gpt-6.2-sol` / effort `low`.
    - `TESTER (QA)`: `codex` / `gpt-6-luna` / effort `""` (read-only `--sandbox read-only`, mặc định `Medium`).
  - **Phiên & Grant:** `session_id` Orchestrator = `sample-app-1`, Worker/Executor = `sample-app-2` (`Fix SAVE10 promo UI and discount`, `owner_ol_id=OL-FL-VERIFY-01`, `phase=PHASE_2`, `scope=frontend/app.js,service/pricing.mjs,test/unit.test.mjs`, `qa_dispatch_token=afb56580-43d8-40eb-b3ed-d399da1cd83b`).
  - **Revisions:** commit nền `6351308e090938e250e54f5f505d73421c496065` -> bản sửa đầu `snap:3b6ea4800f6b3cd8` -> bản tự sửa sau `QA_FAIL` `snap:df9ab19b76df209d`.

- **Kết quả 4 kịch bản kiểm định (`REAL_RUNTIME`):**
  1. **Kịch bản 1 (Phân vai + Chat Orchestrator tự nhiên -> Executor -> Grant card live):** **PASS**
     - Mở Board `#/projects/sample-app` trước (`boardReloadCount=1`), gửi prompt tự nhiên qua UI chat `sample-app-1` (`agy`), Orchestrator tự spawn `sample-app-2` (`codex / gpt-6.2-sol / low`) qua Role Routing (không truyền `--agent`). Worker sửa `#promo-input` và mức giảm `10%` (`snap:3b6ea4800f6b3cd8`), thẻ `Harness · EXECUTOR` (`Chờ duyệt Harness`) tự hiện ở cột `Needs you` qua SSE không F5. *(Ghi chú: lượt gọi `harness-review/run` ban đầu từ Orchestrator không kèm `scope`/`ownerOlId` nên UI báo thiếu trường Phase 2 và khóa nút `Duyệt` cho tới khi điền đủ qua nút `Sửa` trên `HarnessGrantPanel`.)*
  2. **Kịch bản 2 (Duyệt Grant 1 lần -> ghi vòng `LINT` trước khi mở `QA` -> kill & restart `ao-spike.exe`):** **PASS**
     - Duyệt Grant 1 lần qua UI -> `LINT` round 1 (`run_id=0603b9c7-115d-4959-9378-eace214cdc3d`, `qa_round_id=sample-app-2:LINT:snap:3b6ea4800f6b3cd8:1`, `status=RUNNING`) được ghi khi chưa có vòng `QA`, `qa_dispatch_status=WAKING`.
     - Kill daemon #1 (`PID=30476`) trước khi `QA` mở, khởi động lại `ao-spike.exe` #2 (`ao-serve-2.log`) trên cùng `AO_DATA_DIR`:
       - Grant giữ nguyên đã duyệt (`RUNNING`, không cần duyệt lại).
       - `sample-app-2` & revision `snap:3b6ea4800f6b3cd8` tự khôi phục đúng 1 lần (`run_id=b73d2054-1399-409b-9188-2ccbf104ec19`), `LINT` round 2 `PASS` -> `QA` (`sample-app-2:QA:snap:3b6ea4800f6b3cd8:1`, `codex / gpt-6-luna`) mở đúng **1** lần.
       - Kiểm tra từ chối trùng/cũ trong lúc `QA` chạy: gọi trùng `/harness-review/run` -> **`409 HARNESS_RUN_BUSY`**; nộp `/qa-submit` với `runId` cũ, `qaRoundId` cũ (`LINT`), và `expectedRevision=deadbeef0000` -> cả 3 trả **`409 HARNESS_STALE_RUN`**.
  3. **Kịch bản 3 (`QA_FAIL` -> Executor tự sửa -> Lint/Test lại -> QA app thật `QA_PASS` -> Ready live SSE & kiểm tra `STALE`):** **PASS**
     - `QA` vòng 1 (`sample-app-2:QA:snap:3b6ea4800f6b3cd8:1`) trả **`QA_FAIL`** với 2 finding `TIER_B` trong `service/pricing.mjs` (bỏ qua khoảng trắng/chữ hoa-thường `" save10 "` và chấp nhận `price`/`qty` âm).
     - `DefaultAutoFixFn` đánh thức `sample-app-2`, Executor tự sửa `service/pricing.mjs` và bổ sung 5 unit test trong `test/unit.test.mjs` (`snap:df9ab19b76df209d`).
     - `LINT` (`sample-app-2:LINT:snap:df9ab19b76df209d:1`) **PASS** (`7/7` unit test đạt); `QA` (`sample-app-2:QA:snap:df9ab19b76df209d:1`) trả **`PASS` (`QA_PASS`)** và daemon chạy `realAppTestCmd` (`npm run test:realapp` trên server thật + dữ liệu tạm cô lập, `qa-submit` `200`, `1.89s`) trước khi chốt **`Ready`** qua SSE không F5 (`boardReloadCount=1`).
     - Kiểm tra sửa ngoài lượt: sửa `README.md` trong worktree `sample-app-2` -> Board tự chuyển `Ready 1 -> Needs you 1 (Cần kiểm lại)` qua SSE không F5; hoàn tác `README.md` và chạy lại (`run_id=5be97dea-3313-4599-962f-0ab22a66b219`, `qa_round_id=sample-app-2:QA:snap:df9ab19b76df209d:2`, `QA_PASS`) -> Board trở lại trạng thái cuối **`Ready 1`**, `Needs you 0` không F5.
  4. **Kịch bản 4 (Sẵn sàng Owner UAT):**
     - **Tài sản chạy đã kiểm chứng:** `D:\Harness-Orchestrator-Lab\ao-spike.exe` (85,689,856 bytes), `D:\Harness-Orchestrator-Lab\frontend\dist\index.html`, `D:\Harness-Orchestrator-Lab\frontend\.vite\build\main.js`.
     - **Lệnh khởi chạy UAT cô lập cho Owner (PowerShell, giữ `HARNESS_ENABLE_AGY_ACCOUNTS=0`):**
       1. Terminal 1 (Daemon):
          `$env:AO_DATA_DIR="$env:TEMP\ao-uat\ao-data"; $env:AO_RUN_FILE="$env:TEMP\ao-uat\ao-data\running.json"; $env:HARNESS_ENABLE_AGY_ACCOUNTS="0"; $env:AO_ALLOWED_ORIGINS="app://renderer,http://127.0.0.1:5191,http://localhost:5191"; D:\Harness-Orchestrator-Lab\ao-spike.exe serve --foreground --port 3141`
       2. Terminal 2 (Frontend Web UI):
          `Set-Location D:\Harness-Orchestrator-Lab\frontend; $env:VITE_AO_API_BASE_URL="http://127.0.0.1:3141"; node .\node_modules\vite\bin\vite.js --config vite.renderer.config.ts --host 127.0.0.1 --port 5191 --strictPort`
          *(Hoặc chạy desktop app từ `D:\Harness-Orchestrator-Lab\frontend`: `$env:AO_DATA_DIR="$env:TEMP\ao-uat\ao-data"; $env:HARNESS_ENABLE_AGY_ACCOUNTS="0"; $env:AO_DEV_DAEMON_REUSE="D:\Harness-Orchestrator-Lab\ao-spike.exe"; npm run dev`)*
     - **Các bước Owner UAT khuyến nghị:**
       1. Mở `http://127.0.0.1:5191/` -> vào `Settings -> Phân vai` chọn phạm vi dự án, gán `Orchestrator = Agy`, `Executor = Codex (GPT-6.2-Sol)`, `QA = Codex (GPT-6-Luna)` chỉ đọc.
       2. Mở Board dự án -> mở chat Orchestrator, gửi yêu cầu sửa một lỗi nhỏ và đợi thẻ worker + Grant xuất hiện ở `Needs you`.
       3. Điền đủ `Phạm vi` + `Mã OL` (nếu thiếu) và bấm `Duyệt` 1 lần -> theo dõi thẻ chuyển `Validating` -> `Ready` trực tiếp qua SSE không cần F5; thử bấm `Chạy Harness` khi đang chạy hoặc sửa ngoài lượt để xác nhận chống chạy trùng và tự hạ `Cần kiểm lại`.
     - **Đường dẫn log & ảnh chụp:**
       - Logs & DB: `C:\Users\DTVS\AppData\Local\Temp\ao-fl-verify\ao-serve-1.log`, `ao-serve-2.log`, `vite-dev.log`, `pw-harness.log`, `ao-data\ao.db`.
       - Screenshots (`C:\Users\DTVS\.gemini\antigravity\brain\1ad7e2e6-2654-4f9c-a72d-e6b65c992cb6\`): `01-settings-role-routing.png`, `02-board-initial.png`, `03-orchestrator-chat-sent.png`, `04-board-grant-card-live-no-f5.png`, `05-grant-panel-pending.png`, `06-grant-approved.png`, `08-qa-active-validating.png`, `09-inspector-qa-pass.png`, `10-board-ready.png`, `11-board-stale-no-f5.png`, `12-board-final-ready-no-f5.png`.


## Codex kiểm lại Full Auto trên Board (11/12/2026)

- Test Go tập trung cho handoff, hậu kiểm vòng QA và merge conflict đạt. `HarnessFullAutoButton.test.tsx` đạt 7/7.
- Bấm `Đến khi xong` trên Board headless với task tích hợp được chọn cho cả hai batch. Dữ liệu, CLI và worktree thử đặt trong `%TEMP%/ao-hm-verify`. Grant thử được chuẩn bị trước trong DB cô lập. Script theo dõi kết nối lại sau khi tạo batch rồi giữ Board mở đến trạng thái cuối, không F5.
- Merge sạch (`a98780c9-cedb-4ad8-b0dd-40f03c13f66e`): hai SHA bàn giao `fd354e1` và `fa9569c` được gộp vào `2f1b441`. Test sau merge thất bại như dự kiến. Codex sửa `cap.txt` từ 1 thành 2. Test chạy lại đạt, QA duyệt `snap:b023650926f95261`, Board lên `Ready`.
- Merge conflict (`adc9fee4-961f-4b1b-89f4-c2fec815c808`): nhánh đầu gộp được, `source-b` conflict ở `a.txt`. Board sang `Needs you`; worktree tích hợp sạch và HEAD trở lại `3658e1077fde6e8d4d78179758d6d297526448e2`.
- **Lỗi còn mở khi chạy lại (P1):** Bấm lại Full Auto với cùng task tích hợp tạo batch `22e3a8e5-022b-4421-adf3-80a2821d1a96`. `FullAutoManager.Start` bỏ qua hai thẻ nguồn đã `QA_PASS`, khiến batch chỉ có task tích hợp và chạy test trên SHA nền, chưa gộp hai nhánh. Lần thử lại phải giữ danh sách SHA bàn giao của batch trước hoặc dừng nếu thiếu nguồn.
- Bằng chứng: `logs/codex-board-live.log`, `logs/codex-board-monitor.log`, `logs/codex-board-retry.log` và `shots/` dưới `%TEMP%/ao-hm-verify`.
- Lượt thử lại hoàn tất với `QA_PASS` và lên `Ready` trên chính SHA nền `3658e1077fde6e8d4d78179758d6d297526448e2`, dù cả hai nhánh nguồn bị bỏ qua. Đây là lỗi nghiệm thu; chưa chốt Full Auto.

### Sửa P1 chạy lại tích hợp

- Khi chạy lại cùng task tích hợp, Harness giữ danh sách nguồn của batch trước trong SQLite. Nguồn vẫn có Grant hợp lệ và đúng SHA đã qua QA được dùng lại. Nguồn đã đổi được kiểm lại. Nguồn bị thiếu hoặc không còn Grant hợp lệ chặn cả batch. Batch cũ đang dở mà chỉ có task tích hợp cũng bị chặn khi khởi động lại.
- Nút Full Auto trên Board headless đã chạy lại conflict thật, giữ đúng hai SHA nguồn, trả worktree về SHA ban đầu và hiện `Needs you` không F5. Trạng thái QA của các nhánh nguồn được chuẩn bị sẵn trong dữ liệu thử cô lập. Log: `%TEMP%/ao-hm-retry-fixed/board-fixture.log`.
- Test Go dùng Git thật kiểm cả retry còn conflict và retry đã giải quyết conflict. Kiểm được cả hai SHA nguồn là tổ tiên của HEAD cuối. Test hồi quy về thiếu nguồn và Grant bị từ chối đạt. Hai HTTP E2E qua khi chạy riêng sau một lần timeout trong lượt chạy đồng thời.
- Chưa qua lại toàn bộ luồng Board với CLI QA thật sau bản vá. Trên máy này, cả QA trong daemon lẫn `codex exec --sandbox read-only` độc lập đều gặp `app runtime provisioning service is unavailable`. Giữ sandbox QA chỉ đọc. Bằng chứng về merge sau giải conflict nằm ở test Go chạy Git thật; verdict QA trong test đó là dữ liệu kiểm thử.

### Tự gỡ conflict khi tích hợp và sửa đường chạy Codex trên Windows

- Full Auto giữ khóa worktree tích hợp trong lúc merge. Executor dùng cấu hình trong Grant để gỡ tối đa hai lượt conflict văn bản cùng sửa một tệp. Harness kiểm phạm vi sửa, trạng thái index và hai SHA cha trước khi chuyển sang test tích hợp và QA độc lập. Conflict ngoài Grant hoặc còn sau hai lượt chuyển `Needs you`. Khi có thay đổi ngoài dự kiến, Harness giữ lại worktree để kiểm tra.
- Codex app-server độc lập bỏ các biến điều phối runtime riêng của Codex Desktop khỏi môi trường tiến trình con trên Windows. Ca `codex exec --sandbox read-only` đọc được tệp thử và bị từ chối khi ghi. Hai phiên QA Codex trong daemon thật cũng có lệnh PowerShell đọc tệp thành công, xác nhận lỗi provisioning ở lượt trước đã được xử lý cho đường chạy này.
- Lượt Board thật `a14378d9-19c0-4bcf-97dd-54a70e3b0a34`: hai nguồn qua QA lần lượt bàn giao `0cbd83878fb9d6600ece5502cf11a372a33c430b` và `8dda4ab82dd6e7bd6c2af2e89df787d87b5ec62e`. Executor gỡ conflict `a.txt`, giữ cả `alpha` và `beta`; merge commit `491794b77417969c67e43b232aef6e50199f68d2` có đúng hai SHA cha. Test sau merge thất bại, Executor sửa `cap.txt` từ 1 thành 2, lượt test lại đạt và Codex QA ký `PASS` trên `snap:52ba14e4bd939382`. Ảnh trong cùng trang Board cho thấy cả ba thẻ `Ready` khi batch hoàn thành. Script lượt đầu dừng ở assert kỳ vọng nhầm `FAIL` thay vì `LINT_FAIL` sau khi đã chụp bằng chứng. Log và ảnh nằm trong `%TEMP%/ao-hm-auto-resolve/board.log` và `shots/final.png`.
- Lượt xác minh sau sửa assert trên build cuối `e9ed167b-dbf2-42a9-955f-ba7dc0015a38` đạt `REAL_RUNTIME_PASS_BOTH_PARENTS_LINT_AUTOFIX_QA_READY_NO_F5`. Ba thẻ `DONE`, hai SHA nguồn là cha của merge commit `0d92293ab133422748c62ccdba818d212d427215`, lint thất bại rồi đạt, QA Codex độc lập ký `PASS` trên `snap:3e74ffb4f6964268`. Script xác nhận thẻ tích hợp ở `Ready` và không phát sinh điều hướng trang sau khi bấm Full Auto. Bằng chứng tại `%TEMP%/ao-hm-auto-resolve/board-verified.log` và `shots/verified.png`.
- Sáu ca Git kiểm gỡ conflict, giới hạn lượt, Grant, giữ chỉnh sửa ngoài phạm vi và Stop đều đạt. Hai ca Go/HTTP chờ handoff bị timeout khi chạy đồng thời với các gói khác và đạt khi chạy riêng. Bản build xác minh dùng dữ liệu thử cô lập. Binary dev đang được app chính sử dụng giữ phiên bản trước.

### Hồi quy sau merge sạch (12/12/2026)

- Full Auto tích hợp lại SHA đã qua QA của nguồn `Ready` có Grant ghi hợp lệ. Với snapshot chưa commit, nguồn chạy lại cổng test/QA để có SHA bàn giao trước merge, không gọi lượt Executor ban đầu. Tiếp tục chạy các lệnh lint/test do Owner cấu hình trên revision tích hợp. Lỗi test hết lượt giữ `LINT_FAIL` trong hồ sơ và hiển thị `Needs you` kèm dòng lỗi trên Board.
- Cả hai ca đều có A qua Codex QA thật và lên `Ready` trước khi tạo B. Code A và B nằm ở hai tệp riêng, Git xác nhận merge sạch và hai SHA cha, nhưng bộ test có sẵn từ commit nền phát hiện B làm hỏng hành vi A. Suite giữ nguyên nội dung qua kiểm thử. Grant cho môi trường thử được chuẩn bị trong SQLite cô lập; cả hai batch tích hợp kích hoạt từ nút Full Auto.
- Ca hết lượt `6d1a5c40-e463-4f90-9a25-c6fa11d735c8` trên bản build cuối: lần test đầu thất bại, Executor hoàn tất một lượt sửa trong phạm vi có thể, lần test thứ hai vẫn thất bại. Thẻ tích hợp tự hiện `Needs you` với lý do `A regression: B broke legacy behavior; compat.txt must be 1`, không điều hướng trang. Harness không gọi QA khi cổng test còn lỗi. Bằng chứng tại `%TEMP%/ao-ready-regression/board-proof.log` và `shots/proof-blocked-final.png`.
- Ca tự sửa `04640a14-34a0-4b85-871f-4968c6fb941b` trên cùng build: reuse hai SHA độc lập đã qua QA, merge sạch ở `a6cb79535a81fe1a8c106bf1174bfe1790a05fcb`, test phát hiện lỗi A. Executor chỉnh `compat.txt`, test lại đạt và Codex QA độc lập ký `PASS` trên `snap:1dd33f6cb8493397`. Ba thẻ hoàn tất, Board tự chuyển thẻ tích hợp sang `Ready` không F5. Cả hai ca đạt `REAL_RUNTIME_A_READY_CLEAN_MERGE_NO_F5_PASS` trong `board-proof.log`, ảnh ca tự sửa tại `shots/proof-recover-final.png`.
- Test Go cho reuse nguồn Ready, retry, thiếu nguồn, lưu lý do lint fail và HTTP Full Auto đạt. Frontend typecheck đạt. Đã thử đường chạy đến khi xong; chưa chạy soak qua đêm. App chính vẫn dùng binary dev trước bản sửa.

### Nghiệm thu Full Auto trên AppDowloadYoutube (12/12/2026)

- Batch trên Board hoàn tất 2/2, không có mục bị chặn. Thẻ tích hợp `appdowloadyoutube-9` đạt `QA_PASS` trên `aa4d354ed772864e73c31937b0bd95d5175d4dd5`. EXE thử nghiệm được đóng gói từ revision này và Owner phản hồi chạy ổn.
- Kiểm tra bằng mã trích từ EXE với máy chủ loopback trả HTTP 403 mô phỏng lỗi thiếu cookie. Nút Dừng hủy lượt retry đang chờ, chặn lượt kế tiếp khi một request retry đang chạy và vẫn cho tải một tệp mới sau khi dừng.
- Trước push, `npm run typecheck` và `npm test -- src/renderer/components/HarnessFullAutoButton.test.tsx` đều đạt (exit 0, 7/7 ca Board). Lượt quét đúng 27 tệp staged bằng `scan_secrets.mjs` trả 0 phát hiện, exit 0.
- Kiểm tra Go với `-count=1 -p 1` và bộ lọc Harness/FullAuto/Coordinator đạt ở `storage/sqlite/store` (3.721s) và `harnessloop` (229.818s).
- Còn lại kiểm thử chạy qua đêm. Xoay tài khoản thuộc M2-Slice-2.

### Full Auto chọn task trên Board (15/12/2026)

- Board cho chọn các task nguồn của lượt Full Auto. SQLite lưu đúng danh sách đã chọn. Lượt theo dự án bỏ qua task khóa CTO. Lượt có task tích hợp vẫn giữ danh sách nguồn đã pin và kiểm mọi điều kiện tích hợp.
- Lượt có lựa chọn dùng đường `/start-selected`. Daemon cũ trả 404 cho đường này nên giao diện mới không vô tình kích hoạt toàn dự án. Đã cập nhật OpenAPI và kiểu TypeScript.
- Đã chạy ca Board trên daemon riêng với hai Grant đã duyệt. Chọn A, Codex CLI chạy Executor và QA độc lập, A lên Ready qua SSE, B không có vòng Harness. Test Go kiểm phạm vi được chọn, khóa CTO, lượt chờ duyệt và retry tích hợp. Frontend kiểm payload chọn task và tiến độ.
- Hồ sơ preflight KeyForce nằm ở artifact `keywebsite-p3-a-preflight-automation-2026-12-15.md` trên thẻ A. Deployment staging vẫn phục vụ version `b896e11c`. Chưa chạy các luồng xác thực và chưa mở lại app chính bằng bản sửa này.

### Bàn giao Full Auto và Firebase MCP (15/12/2026)

- Đã mở lại app Electron bằng `./scripts/dev-harness.ps1` với dữ liệu dev hiện có. Full Auto của KeyWebsite tự tiếp tục bốn thẻ có Grant `READ_ONLY`. Các thẻ dừng trước QA vì thiếu đầu vào nghiệm thu và bộ đếm QA giữ nguyên. Thẻ D tiếp tục chờ CTO xử lý kết quả cũ.
- Kết quả `QA_BLOCKED` và lỗi khởi chạy reviewer không tiêu hao lượt QA. Board hiện lý do và Inspector hiện bước gần nhất. Hồi quy xác nhận hai lượt bị chặn giữ bộ đếm ở 0 và lượt kế tiếp có thể lên `Ready` khi đã đủ điều kiện.
- Connector Firebase là cấu hình cục bộ trong app. Trên máy tiếp quản, thêm Firebase MCP tại **Settings → Connectors**, chọn riêng dự án và dùng Firebase CLI đã đăng nhập bằng tài khoản được cấp quyền. Bản đã kiểm dùng `firebase-tools@15.40.0` với đúng thư mục cấu hình dự án và `--tools firebase_get_environment,firebase_get_project,firebase_list_apps,auth_get_users`. Phiên agent mới hoặc khởi chạy lại sẽ nhận connector.
- Orchestrator đã đọc được metadata Firebase qua MCP và đối chiếu deployment Cloudflare hiện tại. Thẻ A vẫn chờ xác minh bản cần nghiệm thu, quyền smoke staging và dữ liệu thử. B chờ số đo trên bản đó, C chờ bộ portable đã ký, QA chờ bằng chứng từ A/B/C.


### Kiểm định REAL_RUNTIME Overnight Full Auto (16/12/2026)

- **Môi trường cô lập:** `D:\Harness-Orchestrator-Lab\ao-spike.exe` (build `12/16/2026 9:10:24 PM`) + Vite renderer (`127.0.0.1:5198`, không đặt `VITE_NO_ELECTRON=1`), `AO_DATA_DIR=%TEMP%\ao-overnight-verify\data`, `AO_PORT=3168`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`, role routing dự án `EXECUTOR=agy/gemini-4-hydrogen-medium (effort="")`, `TESTER=codex/gpt-6-luna (medium, read-only)`, `ORCHESTRATOR=codex/gpt-6.2-sol (low)`. Đây là kiểm chứng **REAL_RUNTIME** độc lập (không tính là Go unit/integration test).
- **Scenario A (Agy Hydrogen Medium Full Loop qua SSE không F5):**
  - Session `repo-2` (`orchestrator/double-function-2/root`, Grant `PHASE_2` scope `src/feature_a.js`): `agy/gemini-4-hydrogen-medium` sửa và commit `2fe3ae8c59651f730ba0d965ef75dabfad340fe3`, `LINT_TEST` (`node --check src/feature_a.js` & `node --test`) `PASS`, `codex/gpt-6-luna` read-only QA ký `QA_PASS` trên đúng revision `2fe3ae8c59651f730ba0d965ef75dabfad340fe3`.
  - Playwright quan sát trực tiếp thẻ `repo-2` chuyển cột sang `Ready` qua SSE không F5 (`[t=0s] VISIBLE_NOT_READY` → `[t=49s] READY`).
  - Ảnh: `C:\Users\DTVS\.gemini\antigravity\brain\f1ca2a32-12c0-44b8-923d-119eebc91c9d\scenario_a_board_ready.png`.
- **Scenario B (Full Auto Batch qua Board UI + Cô lập Blocker + Tích hợp cuối):**
  - Batch `c9124caf-6e3d-48a2-9288-345c291d4e83` trên dự án `repo-c` kích hoạt từ popover `Full Auto` trên Board (`until_done`, `integrationSessionId=repo-c-4`, chọn `repo-c-1` & `repo-c-2`), kết quả SQLite `harness_full_auto_runs.status=COMPLETED` (`total_count=3, done_count=3, blocked_count=0`).
  - `repo-c-1` (`Task A: Feature A`) đạt `QA_PASS` / `Ready` với `handoff_revision=cda87e01c27bdd58b48573a8bb751847e79b87b6`; `repo-c-2` (`Task B: Feature B`) đạt `QA_PASS` / `Ready` với `handoff_revision=c4b06a0e2fad5b5eaf074914885720ef805da0bc`.
  - `repo-c-3` (`Task C: Failing Gate`, worktree riêng) dừng tại `Needs you` với lý do thất bại gate test (`35c6502435234bc14241aa5a48cb33a0da44580c`) mà không chặn A/B/tích hợp; ghi nhận thêm ở batch tiền kiểm `repo-b` (`9827c694-e873-41a7-bb32-c10e55da4d83`), mục `repo-b-4` hiển thị blocker chuẩn `[INIT] ... · Xử lý: Owner`.
  - `repo-c-4` (`Integration: Merge A+B`, `is_integration=1`) merge sạch hai commit `cda87e0` và `c4b06a0` thành `ae057bea2d641e51960df7bad7e0a36f13df16e9`, đạt `QA_PASS` và chuyển sang `Ready` qua SSE không F5 (`[t=247s]`).
  - Ảnh: `C:\Users\DTVS\.gemini\antigravity\brain\f1ca2a32-12c0-44b8-923d-119eebc91c9d\scenario_b_board_full_auto.png`.
- **Scenario C (Live Daemon Restart Recovery & Concurrent Busy Lock):**
  - Session `repo-d-2` đang chạy `LINT_TEST` (`runId=1fdd79bc-9a8c-4e69-9f83-431e8f377282`, `activePid=38432`, `startTime=2026-12-16T21:44:51.6251247+07:00`). Đã kill `ao-spike.exe` cũ (`pid=36716`) và khởi chạy daemon mới (`pid=42308`) khi tiến trình `38432` còn sống; ngay sau `/healthz`, `38432` vẫn sống và `harness_review_state` còn giữ khóa `1fdd79bc-9a8c-4e69-9f83-431e8f377282`.
  - Theo thiết kế `ReconcileCapturedRuns` (`coordinator.go:227`), daemon mới gọi `KillProcessTree(38432)`, đánh dấu `LINT_TEST #1` là `INTERRUPTED`, nhả khóa và chạy lại một lượt sạch `LINT_TEST #2` (`dbee7b9b-8d62-4674-a000-d5055731f613`, `PASS`) không bị chạy đúp. Gửi trigger trùng trong lúc `repo-d-2` đang chạy trả HTTP `409` (`HARNESS_RUN_BUSY`, `daemon.log` lúc `21:49:03.210+07:00`).
- **Log & Cleanup:** Log tại `%TEMP%\ao-overnight-verify\data\daemon.log` và `%TEMP%\ao-overnight-verify\logs\daemon_restarts.log`. Đã dừng toàn bộ tiến trình daemon/Vite cô lập (cổng 3168, 5198 đã giải phóng).

## Bàn giao cuối ngày 16/12/2026 (00:22 17/12/2026) — Trạng thái & lỗi QA `agy` còn lại

### 1. Đã hoàn thành và kiểm chứng
- **Full Auto qua đêm & Agy Hydrogen Medium (`3693df4`):**
  - Retry có giới hạn (tối đa 2 lần) cho lỗi tạm thời, chuẩn hóa thông báo chặn `[Bước] Lý do; Điều kiện · Xử lý: <Owner/Executor>`, cô lập worktree bị chặn, kiểm chứng REAL_RUNTIME qua Board (`Scenario A` Agy -> Codex QA -> Ready 49s, `Scenario B` batch `c9124caf` 247s, `Scenario C` restart giữ khóa khi CLI còn sống).
  - Vá 5 nguyên nhân treo UI (Not Responding): `editor-handoff.ts` async + cache TTL 60s, `tray.ts` diff trước khi dựng lại Win32 menu, dùng chung SSE `/api/v1/events`, gộp `useHarnessReviews` thành batch `GET /api/v1/harness/reviews`, giảm polling `checking` từ `300ms` xuống `2000ms`.
  - Chuyển nút `Full Auto` trên Board thành switch ON/OFF 1 chạm (`HarnessFullAutoButton.tsx`), tự sinh `OL-AUTO-...` và tự duyệt Grant khi Full Auto ON, đồng bộ model `EXECUTOR` trong Settings cho Grant chưa duyệt (`HarnessGrantPanel.tsx`, `harness_grant_store.go`, `full_auto.go`).
  - Bổ sung chế độ QA chỉ đọc cho `agy` (`agy acp --sandbox`, `--mode plan`, `reviewerPermissionPolicy`, `GuaranteesReadOnly() = true`, `ReviewChatHarness() = agy`).
- **Vá bổ sung sau `3693df4` (đã test Go + build `ao-spike.exe`):**
  - `backend/internal/adapters/chatdriver/agyacp/driver.go`: giữ chặn `&|><\n\r` và `$(`, đồng thời cho phép lệnh đọc nối `;` (như `git status --short; git diff --stat HEAD`) khi **từng vế** đều qua `isReadOnlySingleReviewerCommand`.
  - `backend/internal/review/prompt.go`: nhắc QA chạy từng lệnh đọc riêng lẻ và đọc thẳng file/diff nếu bị từ chối lệnh.
  - `backend/internal/daemon/daemon.go` + `harness_qa_fallback_test.go`: nối `locked.Fallbacks` vào `buildHarnessAutoQAFn` (lọc qua `CheckReadOnly` và `CheckRoleIndependence`).

### 2. Lỗi còn lại cần sửa tiếp ngày mai
- **Triệu chứng (`keywebsite-8`, round `keywebsite-8:QA:snap:63371b40695c6ab9:3`, `agy / gemini-4-neon-medium`):**
  - QA dừng sau ~2.7 giây với `QA reviewer could not complete: QA reviewer turn ended in state failed`.
  - Bằng chứng `ao.db` (`conversation_id = 6d116c99-9c92-48bf-a859-804025b5e483`, `review_id = harness-qa-keywebsite-8-c12c0364`):
    - `conversation_turns.state = 'failed'`, `error_message = 'controller ended before the turn completed'`, `started_at = 17:01:33.157Z`, `completed_at = 17:01:35.865Z`.
    - `conversation_provider_events`: `17:01:33.167Z turn.started` -> `17:01:35.077Z thread.renamed` -> `17:01:36.171Z turn.completed (turnState=interrupted)` -> `17:01:36.177Z controller.state=ready` -> `17:01:36.190Z controller.state=stopped`.
  - Bằng chứng `acp-server-20261217_000128-26844.log`: `agy` đã gửi `streamGenerateContent` (`00:01:34.406`), không tự crash; tới `00:01:36.175` nhận `ACP Request received: session/close`, `session/cancel`, `$/cancel_request` từ `ao.exe`.
- **Điểm nghi vấn cần rà đầu tiên:**
  - Truy nguồn đã gọi dừng/đóng controller của `review-harness-qa-*` ngay sau `session/prompt` (đặc biệt khi `keywebsite-8` hoặc `keywebsite-1` vừa `session_load` cùng lúc): kiểm tra `backend/internal/daemon/lifecycle_wiring.go` (`StartReviewChat`), `backend/internal/service/chat/service.go` (`StopForOwner`, `StartChat`), `backend/internal/service/chat/controller.go` (`CleanupOwnedReviewControllerWork`), và `backend/internal/daemon/daemon.go` (`runHarnessQACandidate`).
  - Lưu ý phụ: `TESTER` trong `ao.db` đang đặt `agy / gemini-4-neon-medium` với `fallbacks: []` nên khi gặp lỗi trên chưa có fallback dự phòng.


## Bàn giao 17/12/2026 — CTO Arbitration, Liveness Watchdog, QA/Real-App & Lỗi còn tồn

- **Đã sửa và kiểm chứng:**
  - Nối **CTO Arbitration chỉ đọc** tự động khi chạm `Escalation Cap = 2` (kể cả trong Full Auto), thêm trạng thái `CTO_RUNNING` (`Verifying`) và theo dõi tiến triển vs lặp lỗi (`CTOStagnationStats`, `HarnessMaxCTORetries = 3`, `[REPEATED_SAME_ERROR]`).
  - Thêm **Liveness Watchdog** (`backend/internal/harnessloop/watchdog.go`, `120s` ping cục bộ / `5m` cảnh báo / `10m` stall / `90m` trần cứng) + chặn `retryTransient` gửi đè khi lượt trước vẫn chạy.
  - Sửa **QA `agy` trả rỗng (`QA reviewer returned empty response`)**: cập nhật prompt QA chỉ đọc cấm gọi shell (`run_command`), thêm `returned empty response` vào danh sách transient retry, và đính kèm `Latest Executor Chat Update` bên cạnh `ao report`.
  - Sửa **`qa-submit` bị cắt ngang ở 15 giây**: tăng timeout `submitHarnessQAVerdictHTTP` từ `15s` lên `6 phút` + dùng `ctx` gốc, và tự mượn tạm `.dev.vars` (gitignored) khi chạy `real_app_test_cmd`.
  - Sửa UI: đơn giản hóa nhãn thẻ Board (`Working` / `Verifying`), sửa lỗi `APPROVED_WAITING_RUN` vẫn hiện `"Đã duyệt · Chờ chạy"` khi `activityState === "active"`, và thêm nút về **Board** bên trái nút **Open orchestrator** trong màn hình chat worker (`SessionTopbarActions.tsx`).
- **Lỗi hiện đang mắc phải (cần xử lý lượt tới):**
  1. **Va chạm song song khi chạy `real_app_test_cmd` cùng dự án (P1):** Cả `keywebsite-7` và `keywebsite-9` đều đã đạt `QA_PASS` từ `agy`, nhưng khi `Full Auto` chạy `buildHarnessVerifyQARealAppFn` song song trên 2 worktree, cả hai cùng gọi `node tests/portal_acceptance_test.mjs` tranh chấp port cố định `8792` và thư mục `TEMP_PERSIST_PORTAL` dùng chung (`keywebsite-7` qua bước 1–3 rồi fail; `keywebsite-9` gặp `500 !== 200` tại dòng 155). Hướng sửa: thêm mutex khóa tuần tự theo `projectID` trong `buildHarnessVerifyQARealAppFn` (`daemon.go`) để 2 task cùng dự án không chạy `real_app_test_cmd` đè nhau (và tùy chọn tách port/persist dir trong test của KeyWebsite).
  2. **`M2-Slice-2` (chưa làm):** Xoay tài khoản tự động khi quota ≤5%.
  3. **Cải tiến UI tùy chọn:** Bấm vào dòng lệnh nền đang chạy trong chat để preview tiến trình con / 20–30 dòng cuối log task `agy`.

---

## Kiểm định REAL_RUNTIME GUI E2E toàn diện & Vá 8 lỗi thực tế (18/12/2026)

### 1. Hoàn tất các chặng nền & khép lỗi P1 tồn đọng ngày 17/12
- **Chặng B (`a9f7ff3` — đã xử lý dứt điểm lỗi P1 #1 ngày 17/12):** Đã thêm mutex khóa tuần tự theo `projectID` trong `buildHarnessVerifyQARealAppFn` (`backend/internal/daemon/daemon.go`) để ngăn 2 worktree cùng dự án đụng port/dữ liệu khi chạy `real_app_test_cmd` song song. Đã chứng minh trực tiếp trong đợt E2E hôm nay bằng test `node tests/realapp.mjs` dùng port cố định `18792` + khóa độc quyền `wx` lockfile (3 lượt chạy song song trên `sample-fullauto` được tuần tự hóa hoàn toàn, zero `CONCURRENT_REALAPP_LOCK_COLLISION`).
- **Chặng A (`f3c578e`..`49d6971`):** Hoàn tất 2 đợt dọn & tinh gọn CodeBase + Tài liệu (xóa AO Cloud, `packages/mobile`, `packages/ao*`, GitLab, giả lập điện thoại, PostHog, Sentry và 41 AI adapter thừa; giữ đúng **3 AI adapter** `claude-code`, `codex`, `agy` + GitHub + Connect Mobile + Cua + Harness).

### 2. Kết quả kiểm chứng tách bạch hai lớp

#### Lớp A — Test cô lập (Go / TypeScript / Vitest)
- `go vet ./internal/{review,harnessloop,session_manager,daemon}/...`: **PASS**
- `go test -count=1 ./internal/review/... ./internal/daemon/... -run TestHarness`: **PASS** (gồm +2 ca `prompt_test.go` cho Codex vs Agy/Claude read-only prompt)
- `go test -count=1 ./internal/session_manager -run TestSeedRecordReadOnlyClampsBypassPermissions`: **PASS** (+1 ca kẹp quyền phiên `READ_ONLY`)
- `go test -count=1 ./internal/harnessloop -run "TestCoordinator_(AllowedFilesSelfCleanupBeforeNeedsYou|CTOArbitration_RetryFixAndApprove)"`: **PASS** (+2 ca giữ `violating_files` và nối CTO Arbitration sau external `/qa-submit`)
- `frontend`: `npm run typecheck` (`tsgo --noEmit`): **PASS**; `vitest`: **5 files / 36 tests PASS** (`HarnessFullAutoButton.test.tsx` 12/12, `HarnessGrantPanel.test.tsx` 4/4, `useSettings.test.tsx`, `bridge.test.ts` 12/12, `dev-web.test.mjs` 2/2).
- Rebuild daemon binary: `d:\Multi-Agents-Harness\ao-spike.exe` (**75,916,800 bytes**, exit 0).

#### Lớp B — `REAL_RUNTIME` GUI E2E toàn diện (**13/13 PASS**)
Tất cả chạy với `POL-02` giữ nguyên (`HARNESS_ENABLE_AGY_ACCOUNTS=0`, 0 lượt đọc OAuth / `ProviderAgy`), thao tác click/nhập thực tế trên UI (không F5 trong toàn bộ luồng SSE), CLI AI thật (`codex` `gpt-6.2-sol`/`gpt-6-luna` và `agy` `gemini-4-carbon-medium`/`high`; ghi nhận `claude-code` hiện hết hạn subscription HTTP 403 nên không chọn):
1. **Khởi động Desktop Electron cô lập (port `3183`):** Xác nhận preload bridge `window.ao` (`33` keys), `daemon.getStatus().state === "ready"`, `data-state="ready"`, `GET /api/v1/projects` & `/api/v1/sessions` `200`, `pageErrors: []`, `consoleErrors: []`.
2. **Lane 1 (`sample-core`, 5/5 kịch bản PASS):**
   - Settings → General → `Full Access` lưu `bypass-permissions` vào SQLite và giữ nguyên hiển thị sau hard reload.
   - Settings → `Phân vai` (4 vai trò, menu QA chỉ hiển thị 3 adapter chỉ đọc `Agy`/`Claude Code`/`Codex`) và 3 lệnh dự án (`lintCmd`/`testCmd`/`realAppTestCmd`) lưu & persist sau reload.
   - Gửi prompt tiếng Việt thật trên chat Orchestrator → thẻ worker `sample-core-2` xuất hiện live trên Kanban Board qua SSE (không F5); nút **`Board`** nằm cạnh **`Orchestrator`** trên topbar worker và quay lại Board mượt mà.
   - Duyệt Assignment Grant `PHASE_2` → **`Chạy Harness`** (khóa nút `Đang chạy Harness…`, gọi trùng trả `409 HARNESS_RUN_BUSY`) → vòng tự kiểm thật `LINT_TEST PASS → QA_FAIL (Agy, 3 findings AC-1..3) → EXECUTOR_FIX (Codex) → LINT_TEST PASS (6/6) → QA_PASS + realAppTestCmd → Ready` live qua SSE; finding vòng 1 chuyển vào **`History (3)`**.
   - Sửa tệp sau `QA_PASS` → thẻ hạ live sang **`Needs you`** (`Cần kiểm lại · mã thay đổi`, `STALE`); sửa tệp ngoài scope `src/out_of_scope.js` → hiện hộp cảnh báo **`Tệp vi phạm AllowedFiles: src/out_of_scope.js`** rõ nét ở Light theme; revert và bấm **`Chạy Harness`** → hồi phục live về **`Ready`** (`change_log`: 5 `harness_grant_updated`, 33 `harness_review_updated`).
3. **Lane 2 (`sample-fullauto`, toàn bộ kịch bản PASS):**
   - Full Auto Popover (`Task trong lượt này`, `Task tích hợp cuối`, `Đến khi xong`, `Chạy trong [8] giờ`, tóm tắt 4 vai) + chạy batch `581f0644` (`COMPLETED`, `3/3`, live SSE `0/3 → 1/3 → 2/3 → Ready`).
   - Song song 2 worktree (`Task A` + `Task B`), cả hai qua `LINT_TEST` + Codex read-only `QA_PASS` + `realAppTestCmd` khóa tuần tự port `18792` (3 lượt không chồng lấn, zero collision) → `Task INT` tự merge 2 commit handoff (`4abf4de2a3`, 2 parents `1555843192` + `762a1b1002`) trong integration worktree riêng, repo gốc `sample-fullauto` sạch nguyên ở `3659a1c`.
   - Công tắc `Full Auto` 1 chạm ON/OFF + hẹn giờ 8h (đếm ngược `07:59:59`, chuyển `Đang dừng → STOPPED` live) + tự reset vùng chọn sau batch chọn lọc để bật lại 1 chạm thành công (không lỗi `412`).
   - Phân xử CTO chỉ đọc tự động (`Escalation Cap = 2`): sau 2 vòng `QA_FAIL` liên tiếp trên `sample-fullauto-9`, hệ thống tự chuyển **`CTO đang phân xử`** (`CTO_RUNNING`) live trên Inspector, truyền `CTOStagnationStats`, lưu các vòng `stage='CTO'` (`CTO_RETRY`) và điều phối Executor sửa có mục tiêu.
   - Phiên kiểm tra chỉ đọc `READ_ONLY` audit (`sample-fullauto-8`) dưới `Full Access`: SQLite lưu `session_permissions = 'default'`, composer hiện nhãn xanh không cho sửa **`Read-only`** (không hiện `Bypass permissions`), thao tác ghi tệp thử bị sandbox chặn `EPERM` (`git status` sạch).

### 3. Danh sách 8 lỗi thực tế đã vá (chi tiết tại [findings.md](../../findings.md))
1. **`Full Access` persistence** (`frontend/src/renderer/hooks/useSettings.ts`, `GeneralSettingsSection.tsx`, `useSettings.test.tsx`).
2. **Codex read-only QA/CTO prompt** (`backend/internal/review/prompt.go`, `prompt_test.go`).
3. **CTO Arbitration sau external `/qa-submit`** (`backend/internal/harnessloop/coordinator.go`, `coordinator_test.go`).
4. **Giữ `violating_files` khi Executor báo blocked lúc tự dọn `AllowedFiles`** (`backend/internal/harnessloop/coordinator.go`, `backend/internal/daemon/daemon.go`, `coordinator_test.go`).
5. **Full Auto 1-touch Switch stale selection & hiển thị lỗi `412`** (`frontend/src/renderer/components/HarnessFullAutoButton.tsx`, `harness-grant-api.ts`, `HarnessFullAutoButton.test.tsx`).
6. **`READ_ONLY` audit permission clamp & nhãn `Read-only` trên composer** (`backend/internal/session_manager/manager.go`, `chat_spawn.go`, `manager_test.go`, `SessionChatSurface.tsx`, `ChatWorkspace.tsx`, `TurnSettingsBar.tsx`, `harness-grant-api.ts`).
7. **Tương phản khung cảnh báo Light theme trong Inspector** (`frontend/src/renderer/components/HarnessGrantPanel.tsx`).
8. **Chế độ Web dev nối daemon thật qua `VITE_AO_API_BASE_URL`** (`frontend/src/renderer/lib/preview-mode.ts`, `bridge.test.ts`).

### 4. Vệ sinh môi trường, trạng thái Git & Backlog còn lại
- **Môi trường sạch:** Đã dừng toàn bộ tiến trình test tạm; 0 tiến trình/port rò rỉ trên `3181, 3182, 3183, 5191, 5192, 18791, 18792`; không đụng tiến trình live của Owner; `POL-02` giữ nguyên (`HARNESS_ENABLE_AGY_ACCOUNTS=0`).
- **Trạng thái Git:** Toàn bộ 20 file code/test đã vá + tài liệu đồng bộ đang để uncommitted trên working tree **chờ Owner duyệt trước khi `git commit` / `git push`**.
- **Backlog còn lại:** `Chặng C / M2-Slice-2` (xoay tài khoản tự động khi quota ≤ 5%, giữ `ProviderAgy` tắt mặc định theo `POL-02`), cùng các hạng mục tùy chọn `Chặng A-opt` (quy tắc nghiệp vụ bổ sung) và `Chặng D` (preview log lệnh nền `agy` trong chat).

---

## Kiểm định độc lập Studio 6-Phase DAG, Bảo mật & GUI UX + `REAL_RUNTIME` E2E trọn 6 Phase (21/12/2026, Wave 1–2.6)

- **Phạm vi & Khóa an toàn (`POL-02`, cô lập 100%):**
  - Toàn bộ xác minh chạy với `$env:GOTOOLCHAIN = "auto"` và `$env:HARNESS_ENABLE_AGY_ACCOUNTS = "0"` (`POL-02`).
  - Binary kiểm định tạm build riêng tại `scratch\ao-verify.exe`; **`d:\Multi-Agents-Harness\ao-spike.exe` giữ nguyên tuyệt đối** (`78,255,104` bytes, `20-Dec-26 7:35:50 PM`); không chạm tiến trình Electron/Harness đang chạy của Owner; chưa `git commit`/`git push`.

### 1. Lớp A — Test cô lập, 6 Real-Bridge Integration Tests & Build (KHÔNG PHẢI `REAL_RUNTIME`)
- **6 bài kiểm thử real-bridge mới bổ sung (dùng SQLite, prompt, parser, lease & bridge thật — toàn bộ PASS):**
  1. `TestSpecQA_PromptToParserRoundTrip` (`backend/internal/daemon/harness_studio_real_prompts_test.go`, `0.00s`): **PASS** (cả rubric object lẫn array, `acceptanceCriteria` & `criteria`).
  2. `TestRedTeam_PromptToParserAndPersistPoC` (`backend/internal/daemon/harness_studio_real_prompts_test.go`, `1.60s`) + `TestRedTeam_ParseVerdictHandlesBlockedStatusWithSummary` (`0.00s`): **PASS** (chứng minh file PoC vẫn tồn tại khớp `sha256` sau `sandbox.Cleanup()` và giữ nguyên `summary` khi `REDTEAM_BLOCKED`).
  3. `TestStudioDAG_InPlaceBranchLease_RealBridgesAndReviewAnchors` (`backend/internal/daemon/harness_studio_real_bridges_test.go`, `3.21s`): **PASS** (`buildHarnessSpecQAFn`, `buildEnsureNodeSessionFn`, `buildHarnessGuildQAFn`, `buildHarnessIntegratedUATFnWithReviewer` với `CreateReviewConversation` trên SQLite thật, 0 lỗi FK, Phase 4 fail-closed khi thiếu `realAppTestCmd`/evidence).
  4. `TestCoordinator_CTORetryFix_NoSelfDeadlockAndUpdatesLockedProvider` (`backend/internal/daemon/harness_studio_cto_real_test.go`, `12.89s`): **PASS** (0 self-deadlock `C6` và cập nhật `grant.LockedRoleConfigs["EXECUTOR"]` trong SQLite `C7`).
  5. `TestEvidenceRegister_RejectsMissingFilePathTraversalAndReadOnlyToken` (`backend/internal/httpd/controllers/harness_security_audit_test.go`, `2.50s`) + `TestEvidenceRegister_StampsLivePostEditRevisionOverStaleReviewState` (`2.25s`): **PASS**.
  6. `TestFullAutoController_BlocksAgentAndLAN` (`backend/internal/httpd/controllers/harness_security_audit_test.go`, `1.13s`): **PASS** (`403` với agent token và LAN, cho phép loopback Owner).
- **Hồi quy toàn dự án & Build (`-count=1`):**
  - Backend: `go build ./...` (**exit 0**), `go vet ./...` (**exit 0**), `internal/storage/sqlite/store -run TestHarness` (**PASS** `7.71s`), `internal/mcpserver/...` (**PASS** `12.19s`), `internal/httpd -run "TestEvents|TestAccessGate|TestLAN"` (**PASS** `3.59s`), `internal/httpd/controllers` (**PASS** `37.16s` + post-fix `6.35s`), `internal/session_manager -run "TestTaskNaming|TestInPlace"` (**PASS** `42.25s`), `internal/daemon/...` (**PASS** `208.94s` + post-fix `18.14s`), `internal/harnessloop` (**PASS** `406.91s` + post-fix `37.99s`), `internal/review` (`TestBuildHarness|TestFormatStructured|TestLauncherSpawnPropagatesReviewerRoleAndFiltersVerificationMCPServers`, **PASS** `0.40s`), và các ca bảo mật adapter `claudecode -run TestReviewer` (`0.29s`) / `agyacp -run "TestPermission|TestReviewer|TestReadOnly"` (`0.37s`) đều **PASS**.
  - Frontend & Shared UI: `packages/product-ui` `npm test` (**PASS**, `12/12` files / `199/199` tests), `frontend` `npm run typecheck` (`tsgo --noEmit`, **exit 0**), `frontend` `npx vite build --config vite.renderer.config.ts` (**PASS**, `9215` modules, `2m 15s`), `frontend` Vitest trên toàn bộ suite sửa đổi Wave 1 + 1.5 (**PASS**, `19/19` files / `1089/1089` tests).
  - *Ghi nhận lỗi nền Windows có sẵn (ngoài Harness):* `internal/review/launcher_test.go:304` (`TestLauncherSpawnPrependsNodeRuntimeForNodeShimReviewer`), 3 test path/env trong `claudecode_test.go`, 3 test symlink/`/etc/passwd` trong `agyacp`, và test `filepath.IsAbs("/tmp/ws")` trong `codexappserver`.

### 2. Lớp B — `REAL_RUNTIME` 6-Phase Studio DAG E2E với AI CLI thật (Wave 2.6 — **PASS 6/6 Phases**)
- **Môi trường cô lập:** `scratch\ao-verify.exe serve --foreground --port 64932`, `AO_DATA_DIR=%TEMP%\ao-studio-audit-e2e`, repo Go thật cô lập `%TEMP%\ao-studio-e2e-repo` trên nhánh `dev-e2e-test`, chính sách `ZERO_TOUCH_DEV_LEASE` + `IN_PLACE_BRANCH_LEASE` + `go-daemon`, 4 cực độc lập dùng AI CLI thật đã xác thực trên máy (`ORCHESTRATOR=codex/gpt-6-luna`, `EXECUTOR` & `guild.netcode_backend=codex/gpt-6.2-sol`, `TESTER/SPEC_QA/GuildQA/UAT=agy/gemini-4-hydrogen-high`, `RED_TEAM=codex/gpt-6-luna`, `CTO=agy/gemini-4-carbon-medium`; `claude-code` đang `token_renewal_pending`).
- **Hợp đồng HTTP live (`ao-verify.exe`):**
  - `GET /api/v1/agents/accounts`: `supportedProviders: ["claude","codex"]` (`agy` bị loại theo `POL-02`).
  - `PUT/GET /api/v1/harness/role-configs`: fallback `{provider:"agy", model:""}` giữ nguyên không bị dịch cột.
  - `POST .../harness-full-auto/start-selected` bằng agent bearer token (`operate`): trả **`403`**.
  - `GET .../harness-commands`: tự phát hiện & điền đủ `lintCmd="go vet ./..."`, `testCmd="go test -count=1 ./..."`, `realAppTestCmd="powershell -NoProfile -ExecutionPolicy Bypass -File scripts/uat-verify.ps1"` (`detectedProfile="go-daemon"`, `autoFilled={true,true,true}`).
- **Kết quả chạy batch 6-Phase DAG thật (`batchId=batch-real-e2e-1`, tổng thời gian `4m 52s`, `status=COMPLETED`, `completedPhase=6`, `doneNodes=6/6`, `blockedNodes=0`, `finalRevision=snap:fce70bb0e909a7c0`):**
  1. **Phase 1 (`p1-intake`, `INTAKE_DAG`):** `DONE` (xác nhận vá Bug #3).
  2. **Phase 2 (`p2-specqa`, `QUALITY_CONTRACT`):** `DONE` — `agy/gemini-4-hydrogen-high` đọc trực tiếp mã nguồn và khóa contract `863feb1c-7c86-4571-988b-89626910830b` (`2` ACs).
  3. **Phase 3 (`p3-backend`, `SPECIALIST_EXEC`):** `DONE` — `buildEnsureNodeSessionFn` tạo worker in-place `ao-studio-e2e-repo-2` (`codex/gpt-6.2-sol`, `effort=low`) trên chính nhánh `dev-e2e-test` (không đổi tên nhánh — xác nhận vá Bug #1); worker cài `GET /status` + `TestStatusEndpoint` + cập nhật `scripts/uat-verify.ps1`, đăng ký `QA_Artifacts/acid_race_report.json` (bỏ trống `verifiedRevision` -> daemon tự đóng dấu `snap:fce70bb0e909a7c0` — xác nhận vá Bug #2); Round 1 `LINT_TEST` + `AntimockGate` **PASS** -> `GuildQA` (`agy/gemini-4-hydrogen-high`) trả **`QA_PASS`** (`3` rounds: `INIT -> LINT_TEST -> QA_REVIEW`).
  4. **Phase 4 (`p4-uat`, `INTEGRATED_UAT`):** `DONE` — chạy thật `scripts/uat-verify.ps1` trên binary Go biên dịch mới + kiểm định độc lập `ReviewerRoleIntegratedUAT` (`agy/gemini-4-hydrogen-high`) `QA_PASS`.
  5. **Phase 5 (`p5-redteam`, `BLACKBOX_REDTEAM`):** `DONE` — `codex/gpt-6-luna` trong sandbox tạm cô lập chỉ có `SurfaceManifest.json` (`ao` MCP bị lọc sạch) thực thi probe HTTP bất lợi thật (nhiều HTTP method, payload lỗi/quá cỡ, đường dẫn traversal/lạ, `Accept` header, 16 request `/status` song song) vào binary Go loopback `127.0.0.1:64933` -> **`REDTEAM_PASS`** (xác nhận vá Bug #5).
  6. **Phase 6 (`p6-release`, `RELEASE_DISTILL`):** `DONE` trên `snap:fce70bb0e909a7c0`.
- **Xác minh bổ sung & Vệ sinh:**
  - `GET /api/v1/projects/ao-studio-e2e-repo/harness-evidence/9e322f44-1d1d-4c4d-83b7-dcd5e8aed7ea/raw`: **`200 OK`**, `278` bytes, `sha256=9706e684b2765f97da203c90c7b79c92471a3a0cc8ced2b3489afed1f4125176` khớp tuyệt đối.
  - `GIT_BRANCH_AFTER_RUN=dev-e2e-test` (`MATCH=True`).
  - Đã dừng sạch `ao-verify.exe` (`PID=25156`) và target binary (`PID=24700`), xóa sạch `%TEMP%\ao-studio-*`, `AO_VERIFY_PROCS=none`, `ao-spike.exe` giữ nguyên (`78,255,104` bytes). Chờ Owner duyệt trước khi `git commit` / `git push`.

---

## Triển khai & Kiểm định Độc lập Kiến trúc Multi-Agents-Harness V2 (21–22/12/2026, Wave 1–5 — 100% PASS)

- **Phạm vi & Khóa an toàn (`POL-02`, cô lập 100%):**
  - Thực thi theo 5 đợt cuốn chiếu (`/swarm`: 6 worker `Gemini Neon (XHigh)` + 1 verifier độc lập chỉ đọc `Gemini Carbon (Medium)`), giữ nguyên `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`), `GOTOOLCHAIN=auto`, không chạm Electron đang chạy của Owner và không ghi đè `d:\Multi-Agents-Harness\ao-spike.exe` (`78,255,104` bytes).
  - Toàn bộ **85/85 file mới & file tách nhỏ đều `<= 499` dòng** (trần mục tiêu `<= 500` dòng): tách `coordinator.go` (`2,428` -> 10 file `174–480` dòng), rút ~2,394 dòng Harness khỏi `daemon.go` (`4,675 -> 2,355` + 10 file `harness_wiring_*.go`), xóa `full_auto.go` (`1,432` dòng), tách `harness-grant-api.ts` (`1,900 -> 12` + 5 module), tách `harness_review.go` & `harness_studio_evidence.go`, và thay 2 nút Board cũ (`HarnessFullAutoButton.tsx`, `HarnessStudioDagRunControls.tsx`) bằng `HarnessUnifiedRunBar.tsx` + `HarnessUnifiedRunPopover.tsx` + `HarnessBatchTracePanel.tsx`.

### 1. Lớp A — Kiểm định Độc lập Mã nguồn (`Smart L1..EOF`) & Bộ Test Hồi quy (Verifier `v2-verifier`)
- **Static & Security Audit (`L1..EOF`, `0` lỗi):** Xác minh Decision #6 (0 guild-level `allowProtectedVerificationWrite` trên SQLite, YAML, OpenAPI/TS, UI; `loader.go` AST-rejects; per-session Grant buộc `0` ở Auto-Approve/Zero-Touch & chặn LAN/agent `403`; system globs `.agents/packs/**`, `.harness/policy/**` bất biến), `POL-02`, cả 5 bản lề chống lách luật, không tạo `web-fullstack.yaml` (Decision #2), và gỡ `full_auto.go` (Decision #3).
- **Backend (`GOTOOLCHAIN=auto`, `HARNESS_ENABLE_AGY_ACCOUNTS=0`):**
  - `go build ./...` (`exit 0`), `go vet ./...` (`exit 0`), `npm run api` đồng bộ `openapi.yaml` & `frontend/src/api/schema.ts` (`exit 0`).
  - `sqlite -run TestMigrationVersionLedger` (`0.345s`), `packs/...` (`1.541s`), `store -run TestHarness` (`12.803s`), `harnessloop -run "TestHinge|TestDomainPackWiring|TestUnifiedRunner|TestFullAuto"` (`33.159s`), `httpd + apispec + specgen + envelope` (`19.262s / 0.500s / 3.694s / 1.788s`), `controllers -run "TestHarness|TestFullAuto"` (`55.503s`), `review -run "TestBuildHarness|TestFormatStructured|TestPackPrompt|TestLauncherSpawnPropagates"` (`0.407s`), `daemon -run "TestHarnessVerifyQARealApp|TestHarnessStudioReal|TestHarnessFullAuto|TestHarnessStudioDAGWiring"` (`104.980s`), `e2e -run TestE2E_FullAuto` (`50.4s`) — **100% PASS**.
- **Frontend & Shared UI:**
  - `frontend`: `npm run typecheck` (`tsgo --noEmit`, `0` lỗi), `12/12` Vitest suites Harness/Board/Inspector/Settings/Localization (**`213/213` PASS**), `npx vite build --config vite.renderer.config.ts` (**PASS**), `npm run build` (`electron-forge package`, **PASS**).
  - `packages/product-ui`: `npm test` (`12/12` files, **`199/199` PASS**).

### 2. Lớp B — `REAL_RUNTIME` Cô lập trên Binary Tạm (`scratch\ao-verify.exe`, port `41937`, `PID=19664`)
- **Domain Packs & Decision #6 AST Guard:** `GET /api/v1/harness/packs` trả `generic, go-daemon, unity-3d-studio` (`0` `web-fullstack`); tự nhận diện `go-daemon`; nạp override `.agents/packs/custom.yaml` -> `custom-v2-live (source=project)`; chèn `allowProtectedVerificationWrite: true` -> **`HTTP 400 HARNESS_PACK_INVALID`**.
- **Unified Run (`quick`/`step`) + Live SSE `/api/v1/events` + Trace + `continue`/`stop`:** Chạy live `POST /harness-runs` (`preset="quick", runMode="step"`) -> `GET /trace` đủ `BATCH_START -> PHASE_START -> PHASE_COMPLETE -> BATCH_END`; ca dừng pha `AWAITING_STEP_APPROVAL` (`pausedAtPhase=1`) -> `POST /continue` (`pausedAtPhase=2`) -> `POST /stop` (`STOPPED`). Luồng SSE `/api/v1/events` nhận live **`harness_unified_run_updated=13`** và **`harness_trace_appended=13`**.
- **Chứng minh chống lách luật trên HTTP live:**
  - `POST .../harness-evidence` giả mạo `"producer":"harness_runner"` -> **`HTTP 403 EVIDENCE_PRODUCER_SPOOF_FORBIDDEN`**.
  - `POST .../harness-review/report-blocked` (`"code":"ENV_BLOCKED"`) -> **`HTTP 200`**, `reviewStatus="BLOCKED_WITH_EVIDENCE"`, `qaFailCount=0`, `lintAttempts=0`.
  - `PUT .../harness-policy` đặt `holdoutVerificationDir` trong repo -> **`HTTP 400 HARNESS_HOLDOUT_DIR_INSIDE_PROJECT`**.
- **`full-studio`/`unattended` + `Replay` + `/harness-full-auto/*` Alias:** `POST .../replay` (`fromNodeId="fs-node-p3-fail", resetDownstream=true`) -> **`HTTP 202`** (`NODE_REPLAY`: reset đúng `fs-node-p3-fail`, giữ nguyên `fs-node-p3-done`); `/harness-full-auto/start-selected` + `GET /harness-full-auto` ánh xạ trực tiếp sang `GET /harness-runs/{batchId}` (`preset=quick, runMode=unattended`).
- **Vệ sinh hoàn tất:** Dừng sạch `ao-verify.exe` (`PID=19664`), port `41937` đóng, `0` tiến trình sót, `0` tệp scratch thừa, `ao-spike.exe` nguyên vẹn. Chờ Owner duyệt trước khi `git commit` / `git push`.
