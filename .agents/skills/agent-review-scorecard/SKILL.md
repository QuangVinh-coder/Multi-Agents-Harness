---
name: agent-review-scorecard
description: Chấm 10 cổng G1–G10 cho bản vá Go/SQLite/Board và xác nhận bằng chứng đúng revision trước khi chốt milestone trên Multi-Agents-Harness.
---

# Agent Review Scorecard (Multi-Agents-Harness)

- **Luật tham chiếu:** [harness-review-scorecard.md](../../rules/harness-review-scorecard.md), [harness-company-workflow.md](../../rules/harness-company-workflow.md).

## 1. Kiểm tra độc lập

1. Xác nhận người review khác tác giả diff (`TW-02`).
2. Đọc toàn bộ diff và `progress.md` / `task_plan.md` để đối chiếu từng thay đổi với `Allowed Files`, đảm bảo tách bạch bằng chứng test cô lập và `REAL_RUNTIME`.

## 2. Chấm cổng G1–G10

1. Chạy hoặc đối chiếu kết quả thực tế của `go build ./...`, `go build -o ..\ao-spike.exe ./cmd/ao`, các gói `go test -count=1` (`store`, `harnessloop`, `controllers`, `daemon`, `httpd`, `skillassets`), `npx tsgo --noEmit`, `vitest`, `npx vite build`, và kết quả smoke test Board (`REAL_RUNTIME`).
2. Xác nhận `POL-02` (`HARNESS_ENABLE_AGY_ACCOUNTS=0`), sandbox read-only QA/CTO, bảo vệ repo chính khi merge Full Auto, và không có `git commit`/`git push` ngoài lệnh Owner.
3. Ghi rõ `PASS` hoặc `BLOCKED` cho từng cổng G1–G10 và nêu rủi ro hoặc phần chưa kiểm (nếu có).
