---
name: agent-plan-executor
description: Thực thi Plan và vá lỗi Go/SQLite/Board trong Allowed Files, chạy kiểm chứng và cập nhật progress.md trên Multi-Agents-Harness.
---

# Agent Plan Executor (Multi-Agents-Harness)

- **Luật tham chiếu:** [harness-execution-contract.md](../../rules/harness-execution-contract.md), [harness-company-workflow.md](../../rules/harness-company-workflow.md).

## 1. Chuẩn bị

1. Đọc `AGENTS.md`, `task_plan.md`, `findings.md`, `progress.md`.
2. Đọc trọn các hàm/khối liên quan trong phạm vi tệp được giao (`C80`) trước khi sửa.
3. Chỉ sửa các tệp trong `Allowed Files` của lane; nếu thiếu quyền tệp phải dừng báo `BLOCKED` cho Orchestrator/Owner.

## 2. Thực thi & Kiểm chứng

1. Với Backend Go / SQLite (`store`, `harnessloop`, `daemon`, `controllers`, `review`):
   - Giữ khóa đơn-lượt (`active_run_id`) và đối chiếu `(session_id, run_id, qa_round_id, revision)` trong transaction SQLite ngắn; ghi CDC bằng `InsertHarnessChangeLog` trong cùng transaction.
   - Không giữ `writeMu`/transaction SQLite khi chờ tiến trình, lượt agent (`watchdog.go`), hay dọn Reviewer.
   - Chặn `QA_PASS` và giữ khóa cho tới khi Reviewer dừng nếu worktree lỗi, lệch revision, `STALE` hoặc `NEEDS_YOU`; trong `Full Auto`, tôn trọng khóa hàng theo `worktree_path` và không bao giờ sửa repo chính của Owner khi merge.
2. Chạy kiểm thử bằng `GOTOOLCHAIN=auto go test -count=1 ...` trên gói liên quan, `go build ./...` / `ao-spike.exe` khi chạm backend, và `npx tsgo --noEmit` / `vitest` khi chạm frontend.
3. Cập nhật `progress.md` (hoặc báo cáo lại cho Lead); không tự `git commit` hay `git push`.
