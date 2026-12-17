# Harness Execution Contract (Go / SQLite / Board)

Hợp đồng thực thi tối thiểu cho agent làm việc trên **Multi-Agents-Harness**.

## 1. Khởi động & Đọc mã (`C80`)

1. Đọc `AGENTS.md`, `task_plan.md`, `findings.md`, và `progress.md` trước khi sửa mã.
2. Đọc đủ ngữ cảnh của tệp cần sửa và caller/callee liên quan (`C80`) bằng dải dòng xác định.
3. Chỉ sửa trong `Allowed Files` được duyệt; thiếu quyền hoặc cần mở rộng phạm vi phải dừng báo `BLOCKED` cho Orchestrator/Owner.

## 2. Chuẩn thực thi & Kiểm chứng

- **Backend Go:** Dùng `GOTOOLCHAIN=auto`. Không giữ lock SQLite (`writeMu` / transaction) trong lúc chờ tiến trình ngoài, lượt agent hoặc dọn Reviewer; luôn đọc và kiểm tra điều kiện `(session_id, run_id, qa_round_id, revision)` trong transaction ngắn khi ghi trạng thái và ghi CDC qua `InsertHarnessChangeLog` trong cùng transaction.
- **Hợp đồng API / SQLite:** Nếu sửa DTO/routes, chạy `npm run api` để đồng bộ `openapi.yaml` và `frontend/src/api/schema.ts`. Nếu thêm migration, không sửa migration cũ và đăng ký vào `shippedMigrations` (`migrate_burned_versions_test.go`); chạy `npm run sqlc` khi sửa queries.
- **Tách bạch hai lớp kiểm chứng (`REAL_RUNTIME` vs test cô lập):**
  - **Test cô lập Backend:** `go build ./...`, `go test -count=1 ./internal/storage/sqlite/store -run TestHarness`, `./internal/harnessloop/...`, `./internal/httpd/controllers -run TestHarness`, `./internal/daemon/... -run TestHarness`, `./internal/httpd -run TestEvents`, `./internal/skillassets/...`.
  - **Test cô lập Frontend:** `npx tsgo --noEmit`, `npx vitest run --config vite.renderer.config.ts`, `npx vite build --config vite.renderer.config.ts`.
  - **`REAL_RUNTIME`:** build `ao-spike.exe`, chạy Board thật trên `AO_DATA_DIR` cô lập với `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`), kiểm chứng trực tiếp luồng `finding → Executor tự sửa → QA_PASS` (và `CTO_RUNNING` / `Full Auto` merge trên integration worktree khi chạm phạm vi), hạ `Ready → Cần kiểm lại` qua SSE khi sửa tệp sau `QA_PASS`.
- **Git & Hồ sơ:** Tuyệt đối không `git commit` hoặc `git push` khi chưa có yêu cầu rõ ràng từ Owner. Cập nhật `progress.md` với lệnh chạy, exit code và kết quả thực tế.
