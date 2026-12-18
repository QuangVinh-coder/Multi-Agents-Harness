# Findings — Các khoảng trống đã xác minh trên mã nguồn (`D:\Multi-Agents-Harness`)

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

## Đợt kiểm định REAL_RUNTIME GUI E2E & vá 8 lỗi thực tế (2026-12-18)

21. **[FIXED] Cài đặt `Full Access` (`defaultPermissionMode`) không giữ hiển thị sau reload (`frontend/src/renderer/hooks/useSettings.ts`, `frontend/src/renderer/components/settings/GeneralSettingsSection.tsx`, `frontend/src/renderer/hooks/useSettings.test.tsx`):**
   - `settingsQueryOptions` bỏ sót trường `defaultPermissionMode` khi đọc `GET /api/v1/settings` và `useUpdateDefaultPermissionMode` không cập nhật cache ngay sau khi `PATCH` thành công, khiến UI quay về `Auto` sau F5 dù SQLite đã lưu `bypass-permissions`. Đã bổ sung trường vào `Settings` / `settingsQueryOptions`, đồng bộ `setQueryData` + invalidate trong `onSuccess` và chuẩn hóa fallback trong `GeneralSettingsSection.tsx`.
22. **[FIXED] Prompt QA/CTO chỉ đọc cấm lệnh shell trên `codex` khiến mọi lượt Codex QA trả `QA_BLOCKED` (`backend/internal/review/prompt.go`, `backend/internal/review/prompt_test.go`):**
   - `codex` không có công cụ `read_file` tích hợp nên quy tắc cấm toàn bộ lệnh shell làm QA không đọc được tệp. Đã tách Bước 1 theo adapter: giữ cấm shell tuyệt đối (chỉ dùng công cụ đọc/tìm tệp tích hợp) cho `agy` và `claude-code`, còn `domain.ReviewerCodex` được phép chạy lệnh kiểm tra chỉ đọc (`Get-Content`, `cat`, `rg`, `git status`, `git diff`) trong OS `--sandbox read-only` (vẫn cấm sửa tệp, compiler/test runner và gọi HTTP ra ngoài).
23. **[FIXED] Bỏ qua phân xử CTO tự động sau khi verdict đến qua `/qa-submit` từ bên ngoài (`backend/internal/harnessloop/coordinator.go`, `backend/internal/harnessloop/coordinator_test.go`):**
   - Trong `TriggerReview`, nhánh `ActiveRunID != runID` thoát sớm trước khi kiểm tra `ReviewStatus == CTO_ARBITRATION && EscalationLocked`, khiến CTO Arbitration không tự chạy sau lần `QA_FAIL` thứ 2. Đã nối hook `tryCTOArbitration` ngay trong nhánh này và xử lý tiếp chu kỳ `CTODecisionRetryFix`.
24. **[FIXED] Mất danh sách `violating_files` khi Executor báo blocked trong lúc tự dọn vi phạm `AllowedFiles` (`backend/internal/harnessloop/coordinator.go`, `backend/internal/daemon/daemon.go`, `backend/internal/harnessloop/coordinator_test.go`):**
   - `syncHarnessBlockerFromReport` truyền `nil` cho `violatingFiles` vào `MarkNeedsYouKeepLock` làm xóa trắng danh sách tệp vi phạm trước đó, và `enforceScopeWithAutoFix` nhả khóa mà không kiểm lại danh sách tệp vi phạm. Đã giữ nguyên `snap.State.ViolatingFiles` trong `daemon.go` và gọi lại `EnforceWorktreeDiffScope` trong `coordinator.go` để bảo toàn `violating_files` trước khi nhả khóa.
25. **[FIXED] Công tắc `Full Auto` 1 chạm giữ danh sách chọn task cũ và nuốt lỗi `412` (`frontend/src/renderer/components/HarnessFullAutoButton.tsx`, `frontend/src/renderer/lib/harness-grant-api.ts`, `frontend/src/renderer/components/HarnessFullAutoButton.test.tsx`):**
   - Sau khi dừng/hoàn tất batch chọn lọc task, state `selectedSessionIds` cũ vẫn còn nên bật lại công tắc `Full Auto` 1 chạm trả `412` im lặng (đồng thời `parseErrorMessage` chưa giải nén `body.error.message`). Đã lọc `effectiveSelectedSessionIds` theo danh sách task đủ điều kiện, xóa vùng chọn trong `onSuccess`, tự mở popover hiển thị lỗi khi Switch lỗi và giải nén `body.error.message` trong `harness-grant-api.ts`.
26. **[FIXED] Phiên `READ_ONLY` audit kế thừa metadata `bypass-permissions` và hiện nhãn `Bypass permissions` dưới cấu hình `Full Access` (`backend/internal/session_manager/manager.go`, `backend/internal/session_manager/chat_spawn.go`, `backend/internal/session_manager/manager_test.go`, `frontend/src/renderer/components/chat/SessionChatSurface.tsx`, `ChatWorkspace.tsx`, `TurnSettingsBar.tsx`, `frontend/src/renderer/lib/harness-grant-api.ts`):**
   - Khi bật `Full Access` toàn app, phiên `ao spawn --read-only --scope READ_ONLY` vẫn lưu `session_permissions = 'bypass-permissions'` và hiện dropdown quyền thay vì trạng thái chỉ đọc. Đã kẹp cứng quyền về `domain.PermissionModeDefault` khi seed/launch/resume/enforce phiên `ReadOnly` ở backend và hiển thị nhãn xanh không cho sửa **`Read-only`** (`turn-settings-readonly-badge`) trên thanh chat composer khi Grant là `READ_ONLY`.
27. **[FIXED] Tương phản thấp của khung cảnh báo trên nền sáng (Light theme) trong Inspector (`frontend/src/renderer/components/HarnessGrantPanel.tsx`):**
   - Các hộp cảnh báo `Needs you` / `Tệp vi phạm AllowedFiles` / thông báo trạng thái dùng màu chữ sáng của dark mode nên khó đọc ở Light theme. Đã bổ sung cặp màu rose/amber/sky/emerald tương thích rõ nét cho cả Light và Dark theme.
28. **[FIXED] Chế độ Web dev (`dev:web` / `-Web`) vẫn nạp dữ liệu workspace mock khi đã trỏ `VITE_AO_API_BASE_URL` vào daemon thật (`frontend/src/renderer/lib/preview-mode.ts`, `frontend/src/renderer/lib/bridge.test.ts`):**
   - `usesPreviewWorkspaceData` chỉ kiểm tra `VITE_NO_ELECTRON === "1"` nên chặn UI web nối vào daemon Go thật. Đã tắt chế độ dữ liệu mock khi `VITE_AO_API_BASE_URL` được thiết lập.
