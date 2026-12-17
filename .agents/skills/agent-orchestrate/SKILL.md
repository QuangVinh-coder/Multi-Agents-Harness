---
name: agent-orchestrate
description: Điều phối các lane Go/SQLite/Board, khóa giao diện, phân công Executor/QA/Verifier và nghiệm thu theo phạm vi trên Multi-Agents-Harness.
---

# Agent Orchestrate (Multi-Agents-Harness)

- **Luật tham chiếu:** [harness-company-workflow.md](../../rules/harness-company-workflow.md), [harness-execution-contract.md](../../rules/harness-execution-contract.md), [harness-review-scorecard.md](../../rules/harness-review-scorecard.md).
- **Skill phối hợp:** [agent-plan-executor](../agent-plan-executor/SKILL.md), [agent-qa-tester](../agent-qa-tester/SKILL.md), [agent-review-scorecard](../agent-review-scorecard/SKILL.md).

## 1. Khởi động & Khóa phạm vi

1. Đọc `AGENTS.md`, `task_plan.md`, `findings.md` và `progress.md`.
2. Chia lane theo module/tệp tách biệt (mỗi tệp tối đa một lane ghi) và chốt hợp đồng Store / Runtime / API / Board UI trước khi các lane sửa mã.
3. Giữ `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`), chỉ chạy thực thi khi Grant đã duyệt `PHASE_2` (hoặc công tắc `Full Auto` ON theo phạm vi Owner cho phép).

## 2. Điều phối thực thi, QA & Nghiệm thu

1. Giao `Executor` / lane sửa trong `Allowed Files`, dùng `GOTOOLCHAIN=auto` cho mọi lệnh Go và tái sinh OpenAPI/sqlc khi chạm hợp đồng API hoặc SQLite.
2. Sau khi các lane hoàn tất, giao `Verifier` / [agent-qa-tester](../agent-qa-tester/SKILL.md) kiểm định độc lập hai lớp:
   - Test cô lập (`go build ./...`, `store`, `harnessloop`, `httpd`, `daemon`, `skillassets`, `tsgo`, `vitest`, `vite build`).
   - Build `ao-spike.exe` và kiểm `REAL_RUNTIME` trên Board với `AO_DATA_DIR` cô lập (xác minh vòng thật `finding → tự sửa → QA_PASS`, `CTO_RUNNING` / `Full Auto` nếu chạm phạm vi, và `STALE` qua SSE).
3. Chấm lại theo [agent-review-scorecard](../agent-review-scorecard/SKILL.md), cập nhật `progress.md` và dừng trước `git commit` / `git push` để Owner nghiệm thu.
