# Findings — Các khoảng trống đã xác minh trên mã nguồn (`D:\Harness-Orchestrator-Lab`)

1. **[FIXED] `AutoQAFn` và `AutoFixFn` chưa được nối vào luồng HTTP thật (`harness_review.go`, `daemon.go`):**
   - Đã nối `DefaultAutoFixFn` (`SessionService.Send` sau khi chờ lượt trước dừng) và `DefaultAutoQAFn` (`review/launcher` phiên sạch chỉ đọc) trong `daemon.go` & `Coordinator.TriggerReview`.
2. **[FIXED] Codex adapter mặc định bỏ qua sandbox nếu không ép chỉ đọc (`adapters/agent/codex/codex.go`, `adapters/reviewer/*`, `review/launcher.go`):**
   - Đã thêm `ReviewerReadOnlyGuarantee` + `ReadOnlyChecker.CheckReadOnly`; `codex.go` chặn `--dangerously-bypass-approvals-and-sandbox` và bắt buộc `--sandbox read-only` cho QA/CTO; fail-closed sang `NEEDS_YOU` nếu adapter không đảm bảo read-only.
3. **[FIXED] `submitQA` chưa kiểm tra token phiên QA (`access/grant.go`, `httpd/access_gate.go`, `harness_review.go`):**
   - Đã cấp token `access.Registry` (`Grant.Harness`) gắn chặt `sessionId + runId + revision` cho mỗi lượt QA, cưỡng chế trong `access_gate.go` + `submitQA` và thu hồi khi kết thúc.
4. **[FIXED] Chưa kiểm `AllowedFiles` và nguồn `lintCmd`/`testCmd` (`harnessloop/worktree_diff.go`, `projects.go`, `harness_review.go`):**
   - Đã tạo `worktree_diff.go` so worktree với `base_revision` của Grant (staged, unstaged, untracked, deleted, cả 2 đường dẫn rename) trước `lint/test` và trước `QA`; thêm `PUT/GET /api/v1/projects/{id}/harness-commands` do Owner kiểm soát và chặn sang `NEEDS_YOU` nếu thiếu cấu hình hoặc vượt phạm vi.
5. **[FIXED] Chưa phát hiện `STALE` khi worktree đổi giữa QA hoặc sau `QA_PASS` (`harness_review_store.go`, `coordinator.go`, `daemon.go`):**
   - Đã thêm debounced worktree watcher (`WatchSessionWorktree` trong QA và `startHarnessStaleWatcher` sau `QA_PASS`) gọi `MarkStale` để hạ `Ready` → `Cần kiểm lại` mà không cộng `qa_fail_count`.
6. **[FIXED] SSE dùng `seqCounter` trong RAM thay vì `change_log` SQLite (`20261208200000000_harness_m2_changelog_and_locks.sql`, `changelog_store.go`, `coordinator.go`):**
   - Đã mở rộng `change_log.event_type` thêm `harness_grant_updated` và `harness_review_updated` (giữ nguyên toàn bộ trigger CDC hiện có), ghi đồng bộ trong cùng transaction SQLite và replay theo `lastEventId` / `after`.
7. **[FIXED] Finding cũ vẫn hiện ở thẻ chính sau `QA_PASS` (`frontend/src/renderer/components/HarnessGrantPanel.tsx`):**
   - Đã ẩn finding cũ ở thẻ chính khi `QA_PASS` / `STALE` và chuyển toàn bộ finding lịch sử vào mục `History`.
8. **[PRESERVED] `POL-02` được giữ an toàn (`backend/internal/daemon/daemon.go`):**
   - `ProviderAgy` tiếp tục tắt mặc định (`HARNESS_ENABLE_AGY_ACCOUNTS != "1"`), giữ nguyên tới `M2-Slice-2`.

## Đợt sửa 7 lỗi P1 (`M2-Slice-1`, đối chiếu `ffd19ef`)

9. **[FIXED] Khóa đơn-lượt xuyên suốt chặng qua `TransitionHarnessStage` (`harness_review_store.go`, `coordinator.go`):**
   - Đã nối `TransitionHarnessStage` trong `TriggerReview` để giữ một `active_run_id` xuyên suốt `LINT_TEST -> QA_REVIEW -> EXECUTOR_FIX -> LINT_TEST -> QA_REVIEW`; trigger trùng ở mọi chặng gộp về lượt đang chạy (`409 HARNESS_RUN_BUSY`).
10. **[FIXED] Kẹt `active_run_id` khi `STALE` lúc QA đang chạy (`harness_review_store.go`, `coordinator.go`):**
   - Đã thêm `ReleaseStaleHarnessRun` giải phóng `active_run_id` ngay khi QA dừng sau `STALE` (giữ `review_status = "STALE"`, giữ nguyên `qa_fail_count` và finding cũ trong lịch sử) và chặn verdict về muộn (`ErrHarnessStaleRun`).
11. **[FIXED] Nhả khóa sớm sau restart khi `active_pid <= 0` (`harness_review_store.go`, `coordinator.go`, `daemon.go`):**
   - `ReconcileInterruptedHarnessRunsWithStartTime` truyền đầy đủ `HarnessReviewState` cho `ConfirmRunStoppedFn` để kiểm tra tiến trình/runtime handle của cả `lint`, `QA`, `Executor`; nếu chưa xác nhận đã dừng thì giữ nguyên khóa và ghi lý do lên Board.
12. **[FIXED] Kiểm soát Grant duyệt, role/model khóa, read-only QA và phạm vi token QA (`harness_grant_store.go`, `review/launcher.go`, `access/grant.go`, `httpd/access_gate.go`, `harness_review.go`, `daemon.go`):**
   - Bắt buộc `ValidateApprovedForRun()` (`PHASE_2`, `APPROVED_WAITING_RUN`/`RUNNING`); ép `LockedRoleConfig` (kể cả `Effort`); ép read-only trong `review/launcher.go`; giới hạn token QA chỉ cho `POST /api/v1/sessions/{sessionId}/harness-review/qa-submit` đúng `session_id + run_id + revision`.
13. **[FIXED] Đọc lại revision thật trước khi nhận verdict & sửa lỗi QA vòng 2 (`harness_review.go`, `daemon.go`, `review/prompt.go`):**
   - Buộc lint/QA chạy cùng revision; `submitQA` đọc lại `ComputeWorktreeRevision` trước khi nhận verdict; mỗi vòng QA mở hàng `reviews` + `BatchID` riêng kèm timeout 4 phút, bổ sung `git` PATH và `DiffSummary` dự phòng cho sandbox Windows.
14. **[FIXED] Bỏ phát sự kiện trực tiếp bằng `LatestSeq`, chỉ phát qua SQLite CDC poller (`changelog_store.go`, `events.go`, `events_test.go`, `harness-grant-api.ts`):**
   - Đã gỡ toàn bộ `publishEvent` / `LatestSeq`; `EventsController.stream` chỉ phát sự kiện `change_log` đã commit theo `seq`, kiểm reconnect xen lẫn `session_updated` + `harness_*` và cô lập cập nhật UI theo từng `sessionId`.

## Đợt sửa nốt 3 lỗi P1 (`M2-Slice-1`)

15. **[FIXED] Giữ khóa `active_run_id` liền mạch từ `QA_FAIL` sang `EXECUTOR_FIX` (`harness_review_store.go`, `coordinator.go`, `coordinator_test.go`):**
   - Khi nộp `QA_FAIL` trong vòng auto-fix, `SubmitQA` ghi finding và chuyển `active_stage = FIX`, `review_status = EXECUTOR_FIX` trong cùng transaction SQLite, giữ nguyên `active_run_id`; `TriggerReview` chỉ khởi động `autoFixFn` sau khi `autoQAFn` (Reviewer) đã dừng.
   - Đã chứng minh qua `TestCoordinator_QAFailToExecutorFix_NoLockGapAndCDCSeq` và `REAL_RUNTIME` CDC `seq=275 -> 458 -> 737..743` giữ nguyên `runId = 5c1f3add-8fbf-403e-b602-88ffe4683df6`.
16. **[FIXED] Lưu và xác minh đúng runtime handle / launch ID của Reviewer khi restart (`20261208231500000_harness_m2_reviewer_handles.sql`, `daemon.go`, `harness_restart_recovery_test.go`):**
   - Lưu `active_reviewer_handle`, `active_launch_id`, `active_review_session_id` ngay sau `launcher.Spawn`; `buildHarnessConfirmRunStoppedFn` kiểm tra đúng handle + cây tiến trình trước khi nhả khóa, giữ khóa và báo lý do lên Board nếu lượt cũ chưa dừng.
17. **[FIXED] Chặn `QA_PASS` khi worktree mất, Git lỗi hoặc revision đổi (`worktree_diff.go`, `harness_review.go`, `coordinator.go`, `harness_review_test.go`):**
   - `VerifyWorktreeRevision` và `submitQA`/`SubmitQA` bắt buộc đọc lại revision thật trước khi nhận `QA_PASS`; worktree mất/Git lỗi chuyển `NEEDS_YOU` và chặn `Ready`, revision lệch chuyển `STALE` và giữ verdict cũ trong lịch sử.

## Đợt chốt 3 lỗi cuối (`verdict-race`, `restart-recovery-r2`, `revision-cleanup`)

18. **[FIXED] Định danh vòng QA (`QARoundID`) & chống nộp trùng verdict (`harness_review_store.go`, `coordinator.go`, `daemon.go`):**
   - `CompleteHarnessRun` và `TransitionHarnessStage` kiểm tra `QARoundID` và trạng thái vòng hiện tại trong cùng transaction SQLite (`checkQARoundVerdictTx`); gửi lại verdict giống hệt trả idempotent (giữ nguyên `qa_fail_count` và finding), verdict xung đột hoặc đến muộn trả `ErrHarnessVerdictConflict` / `ErrHarnessStaleRun`.
19. **[FIXED] Boot order `reconcilePersistentChatHosts` trước `ReconcileOnStartup` & kiểm host thật (`daemon.go`, `harness_restart_recovery_test.go`):**
   - `harnessCoord.ReconcileOnStartup` chạy sau `reconcilePersistentChatHosts`, `RecoverChatReviewers` và `ReconcileRuntime`; `buildHarnessConfirmRunStoppedFn` kiểm tra `persistenthost.HostPID` cùng `ActiveReviewerHandle`, `ActiveLaunchID`, `ActiveReviewSessionID` và cây tiến trình, giữ khóa nếu controller chưa có trong bộ nhớ hoặc chưa xác nhận đã dừng.
20. **[FIXED] Giữ khóa & handle trong lúc dọn Reviewer sau drift/lỗi revision (`harness_review_store.go`, `coordinator.go`, `harness_review.go`):**
   - Dùng `MarkStaleKeepLock` / `MarkNeedsYouKeepLock` + `CleanupReviewerFn` và chỉ gọi `ReleaseHarnessRunLock(ctx, sid, runID)` sau khi xác nhận Reviewer đã dừng; trigger chạy lại trong lúc dọn trả `HARNESS_RUN_BUSY`.
