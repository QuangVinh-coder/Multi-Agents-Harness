# Harness Company Workflow (Go / SQLite / Board)

Quy trình điều phối chuẩn cho Harness-Orchestrator-Lab (daemon Go + SQLite CDC + React Board).

## 1. Phân vai & Độc lập

- **OWNER:** Quyết định phạm vi, duyệt Assignment Grant (`PHASE_2`), cấu hình lệnh `lint_cmd`/`test_cmd` của dự án, và duyệt `git commit` / `git push`.
- **ORCHESTRATOR / LEAD:** Giữ khóa điều phối, đọc `task_plan.md`, `findings.md`, `progress.md`, chia lane theo module/tệp tách biệt (`disjoint Allowed Files`) và chốt giao diện trước khi sửa mã.
- **EXECUTOR:** Chạy trên worktree riêng đã cấp Grant `PHASE_2`, chỉ sửa trong `Allowed Files`, bám phiên làm việc qua `SessionService.Send` và tự sửa khi QA trả finding.
- **QA (`TESTER`):** Mở phiên CLI sạch, **chỉ đọc** (`--sandbox read-only` hoặc fail-closed sang `NEEDS_YOU`), kiểm tra đúng `(session_id, run_id, qa_round_id, revision)` và nộp verdict qua token `Grant.Harness`.
- **CTO / REVIEWER:** Chấm 10 cổng `G1–G10` theo [harness-review-scorecard.md](harness-review-scorecard.md) và phân xử khi chạm `Escalation Cap = 2`.

## 2. Khóa lượt chạy, Scope & Revision

- **Hai pha Assignment Grant:** `PHASE_1` (chỉ đọc / lập plan) -> Owner duyệt `PHASE_2` (khóa `roleConfigs`, `base_revision`, `Allowed Files`) -> mới được chạy `TriggerReview`.
- **Đơn-lượt theo task:** Giữ một `active_run_id` xuyên suốt `LINT_TEST -> QA_REVIEW -> EXECUTOR_FIX -> LINT_TEST -> QA_REVIEW` qua `TransitionHarnessStage`; trigger trùng trả `409 HARNESS_RUN_BUSY`.
- **Kiểm phạm vi (`worktree_diff.go`):** So worktree với `base_revision` (staged, unstaged, untracked, xóa, cả 2 đường dẫn rename) trước `lint/test` và trước `QA`. Vượt phạm vi -> giữ diff, chuyển `NEEDS_YOU`, không tăng `qa_fail_count`.
- **Cổng revision & Cleanup:** Trước khi ghi `QA_PASS`, đọc lại revision thật (`VerifyWorktreeRevision`); mất worktree/lỗi Git -> `NEEDS_YOU`; lệch revision -> `STALE`; giữ khóa & handle cho tới khi Reviewer dừng hẳn mới `ReleaseHarnessRunLockForRound`.
- **Escalation Cap = 2 & POL-02:** Sau `2` lần `QA_FAIL` liên tiếp chuyển `CTO_ARBITRATION`. Giữ `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`).
