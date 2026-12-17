# Harness Review Scorecard (G1–G10 cho Go / SQLite / Board)

Bảng chấm độc lập ứng viên trước khi bàn giao trên **Multi-Agents-Harness**.

| Cổng | Nội dung tự kiểm | Ngưỡng `PASS` |
| --- | --- | --- |
| **G1 Quy trình** | Đọc đủ `AGENTS.md`, `task_plan.md`, `findings.md`, `progress.md`, giữ `POL-02` (`HARNESS_ENABLE_AGY_ACCOUNTS=0`) | Đúng vai, không tự commit/push |
| **G2 Compile** | `GOTOOLCHAIN=auto go build ./...` + `go build -o ..\ao-spike.exe ./cmd/ao` và `npx tsgo --noEmit` | Exit `0` |
| **G3 Test cô lập** | `store -run TestHarness`, `harnessloop/...`, `controllers -run TestHarness`, `daemon -run TestHarness`, `httpd -run TestEvents`, `skillassets/...`, frontend `vitest` liên quan | Tất cả ca mục tiêu `PASS` |
| **G4 Hồi quy** | Có ca chứng minh lỗi trước khi vá và pass sau khi vá (race `QARoundID`, `STALE`, restart recovery, revision gate, Full Auto worktree lock / merge / CTO / watchdog) | Đủ ca biên theo Plan |
| **G5 Truy vết AC** | Đối chiếu từng AC trong `task_plan.md` và `progress.md` | Mọi AC bắt buộc đạt |
| **G6 Phạm vi** | `git status -s` và diff nằm đúng trong `Allowed Files`; không sửa repo chính của Owner trong merge | 0 tệp ngoài phạm vi |
| **G7 Rủi ro tĩnh** | Không giữ `writeMu`/tx SQLite khi chờ I/O, không bypass sandbox read-only QA/CTO, không lộ secret/token | 0 lỗi chặn |
| **G8 Hồ sơ** | Cập nhật `progress.md`, `findings.md`, tài liệu UAT / OpenAPI (`openapi.yaml` + `schema.ts` nếu đổi API) | Đồng bộ với kết quả chạy |
| **G9 Finding nặng** | Không còn lỗi P1 mở ở luồng chính (`QA_FAIL → FIX`, `CTO_RUNNING`, `STALE`, `NEEDS_YOU`, `Full Auto`, restart lock) | `0` finding mở |
| **G10 Runtime** | Smoke test Board (`REAL_RUNTIME`) với CLI thật trên `AO_DATA_DIR` cô lập (`HARNESS_ENABLE_AGY_ACCOUNTS=0`) | Đạt luồng thật + SSE không F5 |
