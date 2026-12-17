# Harness Company Workflow (Go / SQLite / Board)

Quy trình điều phối chuẩn cho **Multi-Agents-Harness** (Go daemon `ao` + SQLite CDC/SSE + Electron/React Board).

## 1. Phân vai & Độc lập

- **OWNER:** Quyết định phạm vi, cấu hình lệnh `lint_cmd` / `test_cmd` / `real_app_test_cmd` của dự án, duyệt Assignment Grant (`PHASE_2`) hoặc bật công tắc `Full Auto` ON, và duyệt `git commit` / `git push`.
- **ORCHESTRATOR / LEAD:** Giữ khóa điều phối, đọc `AGENTS.md`, `task_plan.md`, `findings.md`, `progress.md`, chia lane theo tệp tách biệt (`disjoint Allowed Files`), tạo worker qua `ao spawn` (áp Role Routing `Grant → Task → Project → App`) và kích hoạt kiểm định qua `ao harness-review run`.
- **EXECUTOR:** Chạy trên worktree riêng theo Grant đã duyệt (`PHASE_2` hoặc `READ_ONLY` audit), chỉ sửa trong `Allowed Files`, nhận phản hồi lỗi qua `SessionService.Send` (`buildHarnessInitialExecFn` / `buildHarnessAutoFixFn`) và được giám sát bằng Liveness Watchdog (`watchdog.go`).
- **QA (`TESTER`):** Mở phiên sạch **chỉ đọc** fail-closed trên adapter đảm bảo read-only (`codex --sandbox read-only`, `agy acp --sandbox --mode plan`, `claude-code`, `opencode`, `opencode-v2`, `aider`; không đảm bảo thì fail-closed sang `NEEDS_YOU`). Trong phiên QA, agent **không sửa tệp, không chạy lệnh shell và không tự gọi HTTP ra ngoài** — chỉ đọc diff/tệp/báo cáo và trả khối JSON verdict (`QA_PASS` / `QA_FAIL` / `QA_BLOCKED`) để daemon tự kiểm revision, chạy `real_app_test_cmd` (nếu có) và nộp qua token `Grant.Harness` (`qa-submit`).
- **CTO / ARBITRATOR:** Chạy **chỉ đọc tự động** (`CTO_RUNNING`, `HarnessCTOSpec`) khi chạm `Escalation Cap = 2`, có theo dõi lặp lỗi (`CTOStagnationStats`, `HarnessMaxCTORetries = 3`, `[REPEATED_SAME_ERROR]`) để ra quyết định `RETRY_FIX`, `CTO_APPROVE` hoặc `ESCALATE_OWNER`; đồng thời chấm 10 cổng `G1–G10` theo [harness-review-scorecard.md](harness-review-scorecard.md) khi rà duyệt milestone.

## 2. Khóa lượt chạy, Scope, Revision & Full Auto

- **Assignment Grant 2 pha & Full Auto:** `PHASE_1` (chỉ đọc / lập plan) → Owner duyệt `PHASE_2` (khóa `LockedRoleConfigs`, `base_revision`, `Allowed Files`, `ownerOlId`) mới chạy `TriggerReview`. Khi bật công tắc `Full Auto` ON, hệ thống có thể tự sinh `OL-AUTO-...` và tự duyệt Grant hợp lệ; hỗ trợ chạy đến khi xong, hẹn giờ, hoặc chọn lọc task.
- **Đơn-lượt theo task & khóa hàng theo worktree:** Giữ một `active_run_id` xuyên suốt `INIT → LINT_TEST → QA_REVIEW → EXECUTOR_FIX → CTO_RUNNING` qua `TransitionHarnessStage`; trigger trùng trả `409 HARNESS_RUN_BUSY`. Trong `FullAutoManager`, khác `worktree_path` chạy song song, cùng `worktree_path` giữ hàng tuần tự nghiêm ngặt; gom nhánh tích hợp và tự gỡ conflict chỉ diễn ra trong integration worktree riêng, không bao giờ sửa repo chính của Owner.
- **Kiểm phạm vi (`worktree_diff.go`):** So worktree với `base_revision` (staged, unstaged, untracked, xóa, cả 2 đường dẫn rename) trước `lint/test` và trước `QA`. Vượt phạm vi → giữ diff, chuyển `NEEDS_YOU`, không tăng `qa_fail_count`.
- **Cổng revision, `QARoundID` & Restart Recovery:** Trước khi ghi `QA_PASS`, đọc lại revision thật (`VerifyWorktreeRevision`); mất worktree/lỗi Git → `NEEDS_YOU`; lệch revision → `STALE` (sau `QA_PASS` cũng tự hạ `Ready → Cần kiểm lại` qua SSE). Đối chiếu `(session_id, run_id, qa_round_id, revision)` trước mọi thay đổi trạng thái; giữ khóa tới khi Reviewer dừng hẳn mới `ReleaseHarnessRunLockForRound`. Khi restart daemon, chụp `CaptureStartupRuns` trước khi mở API rồi mới chạy `ReconcileCapturedRuns` ngoài lock SQLite.
- **Escalation Cap = 2, `QA_BLOCKED` & `POL-02`:** `QA_BLOCKED` và lỗi khởi chạy reviewer không tiêu hao lượt QA. Sau `2` lần `QA_FAIL` liên tiếp chuyển phân xử CTO tự động (`CTO_RUNNING`). Luôn giữ `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`).
