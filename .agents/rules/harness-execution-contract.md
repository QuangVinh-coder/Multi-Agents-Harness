# Harness Execution Contract (Go / SQLite / Board)

Hợp đồng thực thi tối thiểu cho agent làm việc trên Harness-Orchestrator-Lab.

## 1. Khởi động & Đọc mã (`C80`)

1. Đọc `AGENTS.md`, `task_plan.md`, `findings.md`, và `progress.md` trước khi sửa mã.
2. Đọc đủ ngữ cảnh của tệp cần sửa và caller/callee liên quan (`C80`) bằng dải dòng xác định.
3. Chỉ sửa trong `Allowed Files` được duyệt; thiếu quyền hoặc cần mở rộng phạm vi phải dừng báo `BLOCKED` cho Orchestrator/Owner.

## 2. Chuẩn thực thi & Kiểm chứng

- **Backend Go:** Dùng `GOTOOLCHAIN=auto`. Không giữ lock SQLite (`writeMu`/transaction) trong lúc chờ tiến trình ngoài hoặc dọn Reviewer; luôn đọc/kiểm tra điều kiện trong transaction ngắn khi ghi trạng thái.
- **Tách bạch lớp kiểm chứng (`REAL_RUNTIME` vs test cô lập):**
  - Test cô lập: `go test -count=1 ./internal/storage/sqlite/store -run TestHarness`, `./internal/harnessloop/...`, `./internal/httpd/controllers -run TestHarness`, `./internal/daemon/... -run TestHarness`, `./internal/httpd -run TestEvents`.
  - Frontend: `npx tsgo --noEmit`, `npx vitest run`, `npx vite build --config vite.renderer.config.ts`.
  - `REAL_RUNTIME`: build `ao-spike.exe`, chạy Board thật với `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`), 2 task cùng `project_id` trên 2 worktree, kiểm luồng `finding -> Executor tự sửa -> QA_PASS` và hạ `Ready -> Cần kiểm lại` khi sửa tệp sau `QA_PASS`.
- **Git:** Tuyệt đối không `git commit` hoặc `git push` khi chưa có yêu cầu rõ ràng từ Owner. Cập nhật `progress.md` với lệnh chạy, exit code và log thực tế.
