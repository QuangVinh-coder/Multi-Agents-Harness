# Progress — Nhật ký tiến độ Mốc 1 & M2-Slice-1 (`D:\Harness-Orchestrator-Lab`)

## Bàn giao 09/12/2026

- **Nền dự án.** Dùng Agent Orchestrator cho Board Kanban, Go daemon, SQLite và worktree riêng. Multi-Agents-Harness bổ sung Owner Grant, phân vai và các cổng kiểm chứng.
- **Đã chạy.** Mốc 1 có Grant và trạng thái Board. M2-Slice-1 đã chạy CLI thật với hai task cùng dự án trên hai worktree. SQLite của verifier-r3 xác nhận một task đi từ QA_FAIL qua Executor tự sửa tới QA_PASS trên revision mới. Sau khi sửa file, cả hai task chuyển STALE. Review độc lập đọc lại dữ liệu đã lưu. Test Harness, daemon, SQLite, HTTP/SSE và frontend typecheck chạy lại đều đạt. Chưa chạy lại Board hoặc restart CLI thật.
- **P1 còn mở.** Verdict cũ của vòng QA 1 có thể làm vòng QA 2 cùng run_id chuyển STALE và mất khóa. SubmitQA kiểm worktree và gọi cập nhật STALE trước khi transaction kiểm định danh vòng QA. Ca hồi quy bổ sung bằng Go overlay trên TestCoordinator_FullWorktreeLoop_QAFindingFixAndPassOnNewSHA tái hiện active_run_id rỗng ở vòng QA 2 dù yêu cầu cũ trả ErrHarnessStaleRun. Cần đối chiếu đúng vòng trước mọi thay đổi trạng thái, cleanup hoặc nhả khóa, rồi chạy lại ca này qua coordinator. [Đường nhận verdict](backend/internal/harnessloop/coordinator.go#L724).
- **Windows.** TestLauncherSpawnPrependsNodeRuntimeForNodeShimReviewer đã tái hiện trên mốc nền ffd19ef. Báo cáo trước còn ghi nhận các lỗi suite rộng liên quan đến sh, chmod, quyền symlink và lock search.db. Chưa xác nhận toàn suite xanh.
- **Mốc sau.** M2-Slice-2 dành cho xoay tài khoản Codex ở ngưỡng ≤5% và kiểm mỗi 5 phút. Quản lý tài khoản Antigravity vẫn tắt theo POL-02 trong lúc xác minh đường CLI chính thức.

## Đã hoàn tất trước điểm dừng hiện tại
- **Mốc 1 (Assignment Grant & Board cơ bản):** Đã triển khai `harness_session_grants`, API `/api/v1/harness/grants`, chặn `409 HARNESS_GRANT_REQUIRED` trên `/send`, tắt `ProviderAgy` mặc định (`POL-02`), React Board + Inspector Grant Panel, `scripts/dev-harness.ps1` (`-Web` và Desktop Electron với `better_sqlite3.node` build cho VS 18).
- **Khảo sát & `/grill-me` Mốc 2:** Hoàn tất bản khảo sát 4 repo ([`docs/research/2026-12-08-khao-sat-review-loop-va-xoay-acc.md`](docs/research/2026-12-08-khao-sat-review-loop-va-xoay-acc.md)) và 2 vòng `/grill-me`, khóa bản Plan sửa `M2-Slice-1` tại [`docs/plans/2026-12-08-plan-moc-2-review-loop-va-xoay-acc.md`](docs/plans/2026-12-08-plan-moc-2-review-loop-va-xoay-acc.md).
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
- **Tài liệu UAT:** Đã cập nhật [`docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md`](docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md). Chưa `git commit` / `git push`.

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
- **Tài liệu UAT:** Đã cập nhật [`docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md`](docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md) phân tách rõ test cô lập và `REAL_RUNTIME`. Chưa `git commit` / `git push`.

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
