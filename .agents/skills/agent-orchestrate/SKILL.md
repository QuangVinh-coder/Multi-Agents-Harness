---
name: agent-orchestrate
description: Điều phối các lane Go/SQLite/Board, khóa giao diện, phân công Executor/QA/Verifier và nghiệm thu theo phạm vi trên Harness-Orchestrator-Lab.
---

# Agent Orchestrate (Harness-Orchestrator-Lab)

- **Luật tham chiếu:** [harness-company-workflow.md](../../rules/harness-company-workflow.md), [harness-execution-contract.md](../../rules/harness-execution-contract.md), [harness-review-scorecard.md](../../rules/harness-review-scorecard.md).
- **Skill phối hợp:** [agent-plan-executor](../agent-plan-executor/SKILL.md), [agent-qa-tester](../agent-qa-tester/SKILL.md), [agent-review-scorecard](../agent-review-scorecard/SKILL.md).

## 1. Khởi động & Khóa phạm vi

1. Đọc `AGENTS.md`, `task_plan.md`, `findings.md` và `progress.md`.
2. Chia lane theo module/tệp tách biệt (mỗi tệp tối đa một lane ghi) và chốt giao diện Store / Runtime / Board UI trước khi các lane sửa mã.
3. Giữ `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`) và chỉ cho chạy khi Grant đã duyệt `PHASE_2`.

## 2. Điều phối thực thi, QA & Nghiệm thu

1. Giao `Executor` / lane sửa trong `Allowed Files`, dùng `GOTOOLCHAIN=auto` cho mọi lệnh Go.
2. Sau khi các lane hoàn tất, giao `Verifier` / [agent-qa-tester](../agent-qa-tester/SKILL.md) chạy độc lập:
   - Test cô lập (`store`, `harnessloop`, `httpd`, `daemon`, `tsgo`, `vite build`).
   - Build `ao-spike.exe` và smoke test Board (`REAL_RUNTIME`) với 2 task cùng `project_id` trên 2 worktree.
3. Chấm lại theo [agent-review-scorecard](../agent-review-scorecard/SKILL.md), cập nhật `progress.md` và dừng trước `git commit` / `git push` để Owner nghiệm thu.
