---
name: agent-plan-executor
description: Thực thi Plan và vá lỗi Go/SQLite/Board trong Allowed Files, chạy kiểm chứng và cập nhật progress.md trên Harness-Orchestrator-Lab.
---

# Agent Plan Executor (Harness-Orchestrator-Lab)

- **Luật tham chiếu:** [harness-execution-contract.md](../../rules/harness-execution-contract.md), [harness-company-workflow.md](../../rules/harness-company-workflow.md).

## 1. Chuẩn bị

1. Đọc `AGENTS.md`, `task_plan.md`, `findings.md`, `progress.md`.
2. Đọc trọn các hàm/khối liên quan trong phạm vi tệp được giao (`C80`) trước khi sửa.
3. Chỉ sửa các tệp trong `Allowed Files` của lane; nếu thiếu quyền tệp phải dừng báo `BLOCKED` cho Orchestrator.

## 2. Thực thi & Kiểm chứng

1. Với SQLite/Go (`store`, `harnessloop`, `daemon`, `controllers`):
   - Giữ khóa đơn-lượt (`active_run_id`) theo `(session_id, run_id, qa_round_id, revision)` trong transaction ngắn.
   - Không giữ `writeMu`/transaction SQLite khi chờ tiến trình hoặc dọn Reviewer.
   - Chặn `QA_PASS` và giữ khóa cho tới khi Reviewer dừng nếu worktree lỗi, lệch revision, `STALE` hoặc `NEEDS_YOU`.
2. Chạy kiểm thử bằng `GOTOOLCHAIN=auto go test -count=1 ...` trên gói liên quan và build `ao-spike.exe` khi chạm backend.
3. Cập nhật `progress.md` (hoặc báo cáo lại cho Lead); không tự `git commit` hay `git push`.
