# Harness Review Scorecard (G1–G10 cho Go / SQLite / Board)

Bảng chấm độc lập ứng viên trước khi bàn giao trên Harness-Orchestrator-Lab.

| Cổng | Nội dung tự kiểm | Ngưỡng `PASS` |
| --- | --- | --- |
| **G1 Quy trình** | Đọc đủ `AGENTS.md`, `task_plan.md`, `findings.md`, `progress.md`, giữ `POL-02` | Đúng vai, không tự commit/push |
| **G2 Compile** | `GOTOOLCHAIN=auto go build -o ..\ao-spike.exe ./cmd/ao` và `npx tsgo --noEmit` | Exit `0` |
| **G3 Test cô lập** | `store -run TestHarness`, `harnessloop/...`, `controllers -run TestHarness`, `daemon -run TestHarness`, `httpd -run TestEvents` | Tất cả ca mục tiêu `PASS` |
| **G4 Hồi quy** | Có ca chứng minh lỗi trước khi vá và pass sau khi vá (race, STALE, restart, revision gate) | Đủ ca biên theo Plan |
| **G5 Truy vết AC** | Đối chiếu từng AC trong `task_plan.md` và `progress.md` | Mọi AC bắt buộc đạt |
| **G6 Phạm vi** | `git status -s` và diff nằm đúng trong `Allowed Files` | 0 tệp ngoài phạm vi |
| **G7 Rủi ro tĩnh** | Không giữ `writeMu`/tx SQLite khi chờ I/O, không bypass sandbox read-only, không lộ secret | 0 lỗi chặn |
| **G8 Hồ sơ** | Cập nhật `progress.md`, `findings.md` và hướng dẫn UAT `docs/owner_review/` | Đồng bộ với kết quả chạy |
| **G9 Finding nặng** | Không còn lỗi P1 ở luồng chính (`QA_FAIL -> FIX`, `STALE`, `NEEDS_YOU`, restart lock) | `0` finding mở |
| **G10 Runtime** | Smoke test Board (`REAL_RUNTIME`) với CLI thật, 2 task cùng `project_id` trên 2 worktree | Đạt `finding -> tự sửa -> QA_PASS` & hạ `Ready` |
