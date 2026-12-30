> **[LƯU TRỮ LỊCH SỬ — V1/V2 (08/12–22/12/2026)]** Bản ghi chi tiết 36 finding lịch sử giai đoạn nền V1–V2. Bản rút gọn các bất biến & bẫy cấm tái phạm hiện hành nằm tại [findings.md](../../findings.md).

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

## Đợt tổng kiểm toán Studio 6-Phase DAG, Bảo mật & GUI UX + Vá 5 lỗi thực tế (2026-12-21, Wave 1–2.6)

29. **[FIXED] Nhánh làm việc của Owner bị đổi tên ngầm dưới chế độ `IN_PLACE_BRANCH_LEASE` (`backend/internal/session_manager/task_naming.go`, `task_naming_test.go`):**
   - `taskNamingApplies` và `renameTaskBranch` vẫn kích hoạt đổi tên nhánh cho worker `InPlaceWorkspace: true`, âm thầm đổi nhánh `dev-e2e-test` của Owner sang `orchestrator/.../root`. Đã loại trừ `!cfg.InPlaceWorkspace` trong `taskNamingApplies` và chặn `isPrimaryProjectWorkspace` trong `renameTaskBranch`; xác minh live `GIT_BRANCH_AFTER_RUN=dev-e2e-test`.
30. **[FIXED] Đăng ký bằng chứng (`registerSessionEvidence`) đóng dấu revision cũ trước khi sửa code gây lỗi `ANTIMOCK_EVIDENCE_HASH_MISMATCH` (`backend/internal/httpd/controllers/harness_studio_evidence.go`, `harness_security_audit_test.go`):**
   - Khi worker không truyền `verifiedRevision`, endpoint ưu tiên `snap.State.CurrentRevision` (revision cũ trước chỉnh sửa) thay vì đọc revision live sau chỉnh sửa. Đã đổi sang ưu tiên `ComputeWorktreeRevisionWithOptions` trên workspace hiệu lực kèm `ignoreGlobs` (fallback về `snapRevision` chỉ khi git live lỗi); xác minh live Round 1 `LINT_TEST` + `AntimockGate` PASS ngay lần đầu và `GET .../harness-evidence/{id}/raw` trả `200 OK` khớp `sha256`.
31. **[FIXED] `RunPhase1IntakeDAG` bỏ qua đánh dấu `DONE` cho node Phase 1 khi batch được upsert sẵn (`backend/internal/harnessloop/studio_dag_orchestrator.go`, `studio_dag_test.go`):**
   - Khi `len(rawNodes) == 0`, nhánh thoát sớm bỏ qua vòng cập nhật `PhaseNo == 1 -> DONE`, làm `p1-intake` kẹt `PENDING`. Đã chạy vòng chuyển `PhaseNo == 1 -> DONE` trên `existing` snapshot; xác minh live `p1-intake: DONE` và `completedPhase: 6`.
32. **[FIXED] Test `RED_TEAM` MCP filter (`backend/internal/review/launcher_test.go:2075`) còn kỳ vọng `"ao"` sau khi `C10` loại bỏ server `"ao"` khỏi `RED_TEAM`:**
   - Đã đồng bộ kỳ vọng về `[]string{"unity-antigravity-v2", "playtest-probe"}` khớp `reviewer_policy.go` và xác minh live `ao` MCP bị lọc sạch khỏi Phase 5 `RED_TEAM`.
33. **[FIXED] Prompt Phase 5 `RED_TEAM` ép công cụ Unity MCP cho cả dự án non-Unity & `parseHarnessRedTeamVerdict` nuốt trạng thái `REDTEAM_BLOCKED` (`backend/internal/review/launcher.go`, `prompt_studio_adversarial.go`, `prompt_test.go`, `backend/internal/daemon/harness_studio_review_bridge.go`, `harness_studio_real_prompts_test.go`):**
   - `HarnessRedTeamSpec` thiếu `VerificationProfile`, `BuildHarnessRedTeamPrompt` cấm dò HTTP loopback trên `go-daemon`/`web-app`/`generic`, và `parseHarnessRedTeamVerdict` bỏ qua `REDTEAM_BLOCKED` làm mất `raw.Summary`. Đã nối `pol.VerificationProfile`, tách quy tắc prompt theo profile (giữ cứng Unity MCP cho `unity-3d-studio` và no-shell cho `agy`/`claude-code`; cho phép Codex `--sandbox read-only` dò HTTP loopback chỉ đọc tới đúng URL/port khai báo trong `SurfaceManifest.json` cho non-Unity), và trả lỗi giữ nguyên `raw.Summary` khi `REDTEAM_BLOCKED`. Xác minh live Phase 5 `codex/gpt-6-luna` thực thi probe HTTP thật vào binary Go loopback -> `REDTEAM_PASS` -> Phase 6 `RELEASE_DISTILL` `DONE`.
34. **[VERIFIED] Toàn bộ cụm kiểm toán mã nguồn (`C1`–`C10`), bảo mật (`POL-02`, RBAC Full Auto / Evidence path confinement) & GUI/UX (`G-01`..`G-09`, `C-02`):**
   - Đã bổ sung 6 bài kiểm thử real-bridge (`TestSpecQA_PromptToParserRoundTrip`, `TestRedTeam_PromptToParserAndPersistPoC`, `TestEvidenceRegister_RejectsMissingFilePathTraversalAndReadOnlyToken`, `TestFullAutoController_BlocksAgentAndLAN`, `TestStudioDAG_InPlaceBranchLease_RealBridgesAndReviewAnchors`, `TestCoordinator_CTORetryFix_NoSelfDeadlockAndUpdatesLockedProvider`) đều PASS không dùng stub che bridge thật.
   - Ghi nhận trung thực lỗi nền có sẵn chỉ trên môi trường Windows (ngoài phạm vi Harness): `internal/review/launcher_test.go:304` (`TestLauncherSpawnPrependsNodeRuntimeForNodeShimReviewer`), 3 ca path/USERPROFILE trong `claudecode_test.go`, 3 ca symlink/`/etc/passwd` trong `agyacp`, và ca `filepath.IsAbs("/tmp/ws")` trong `codexappserver` (toàn bộ các ca bảo mật `TestReviewer*`/`TestPermission*`/`TestReadOnly*` đều PASS).

## Kiến trúc Multi-Agents-Harness V2 — 5 Bản lề chống lách luật, Domain Packs, Unified DAG & Quyết định bảo mật #6 (2026-12-21..22)

35. **[VERIFIED / LOCKED] Quyết định bảo mật #6 — Khóa chết 100% `ProtectedVerificationGlobs` ở cấp phòng ban (`20261221134146746_harness_v2_packs_unified_trace.sql`, `packs/loader.go`, `harness_grant_store.go`, `coordinator_gate_diff.go`, `harness_grants.go`, `HarnessGrantV2Controls.tsx`, `HarnessStudioPolicySection.tsx`):**
   - Đã loại bỏ hoàn toàn cờ mở cố định `allowProtectedVerificationWrite` khỏi SQLite `harness_studio_guilds`, `packs.GuildSpec`, các Pack YAML tích hợp, OpenAPI/TS schema và UI Settings. `packs/loader.go` từ chối ở mức AST (`HTTP 400 HARNESS_PACK_INVALID`) nếu file `.agents/packs/*.yaml` chèn trường này.
   - Ngoại lệ duy nhất là cờ `allow_protected_verification_write` trên từng `harness_session_grants` (mặc định `0`, ép cứng `0` trong `autoApproveSessionGrantWithOverridesTx` khi Auto-Approve/Zero-Touch, từ chối mọi caller agent/LAN bằng `403 HARNESS_PROTECTED_WRITE_OWNER_LOOPBACK_ONLY`), và không bao giờ mở khóa system globs `[".agents/packs/**", ".harness/policy/**"]`.
36. **[VERIFIED] Đủ 5 Bản lề chống lách luật & Động cơ Unified DAG + Batch Trace/Replay (`backend/internal/harnessloop/*`, `backend/internal/daemon/harness_wiring_*.go`, `backend/internal/httpd/controllers/harness_*.go`, `frontend/src/renderer/components/HarnessUnifiedRun*.tsx`, `HarnessBatchTracePanel.tsx`):**
   - **Bản lề 1:** `ProtectedVerificationGlobs` (`DENY > ALLOW`) chạy trước `LINT_TEST` & `QA`; Holdout dir bắt buộc ngoài `projectRoot` (`400 HARNESS_HOLDOUT_DIR_INSIDE_PROJECT`).
   - **Bản lề 2:** Giữ nguyên read-only reviewer sandboxes, Red-Team isolation, `POL-02` (`HARNESS_ENABLE_AGY_ACCOUNTS=0`), và chặn LAN/agent (`403`/`404`) trên toàn bộ route V2 mới.
   - **Bản lề 3:** `POST .../harness-evidence` từ chối `producer` giả mạo (`403 EVIDENCE_PRODUCER_SPOOF_FORBIDDEN`); daemon tự chụp và đóng dấu `producer=harness_runner` theo `sha256` thật trên đĩa; cổng Lớp 2 (`SubmitQA` & Phase 4 `INTEGRATED_UAT`) chặn bằng chứng chỉ do `executor` tự khai (`ANTIMOCK_UNTRUSTED_EVIDENCE_PRODUCER`).
   - **Bản lề 4:** `POST .../harness-review/report-blocked` và `BLOCKED_WITH_EVIDENCE` (`ENV_BLOCKED` | `SPEC_AMBIGUOUS` | `NEEDS_CLARIFICATION`) không cộng phạt `lint_attempts`/`qa_fail_count`/`redteam_fail_count`.
   - **Bản lề 5:** `EvaluateWorktreeSliceLimits` (`maxFilesPerNode`, `maxDiffLines`, `warn`|`enforce`) ghi nhận trên `harness_batch_traces`.
   - **Gỡ trùng lặp & Tách monolith:** Đã xóa `backend/internal/harnessloop/full_auto.go`, `HarnessFullAutoButton.tsx`, `HarnessStudioDagRunControls.tsx`; giữ alias tương thích `/harness-full-auto/*` trỏ vào Unified Quick; 85/85 file mới và tách nhỏ đều `<= 499` dòng.
