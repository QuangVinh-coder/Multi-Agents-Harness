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
