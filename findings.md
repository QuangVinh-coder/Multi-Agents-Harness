# Findings — Các khoảng trống đã xác minh trên mã nguồn (`D:\Harness-Orchestrator-Lab`)

1. **`AutoQAFn` và `AutoFixFn` chưa được nối vào luồng HTTP thật (`backend/internal/httpd/controllers/harness_review.go:249-257`):**
   - `runReview` gọi `c.Coordinator.TriggerReview(...)` mà không truyền `AutoQAFn` hay `AutoFixFn`. E2E cũ tự gọi `POST .../qa-submit`, mới chứng minh SSE/Board chứ chưa chứng minh vòng chạy CLI thật.
2. **Codex adapter mặc định bỏ qua sandbox nếu không ép chỉ đọc (`backend/internal/adapters/agent/codex/codex.go:147,192`, `codex_test.go:624-647`):**
   - `PermissionModeDefault` và `""` map sang `--dangerously-bypass-approvals-and-sandbox`. Khi mở QA/CTO phải ép cờ/sandbox chỉ đọc ở adapter hoặc fail-closed sang `Needs you`.
3. **`submitQA` chưa kiểm tra token phiên QA (`backend/internal/httpd/controllers/harness_review.go:265-315`):**
   - Endpoint `POST /api/v1/sessions/{sessionId}/harness-review/qa-submit` chưa đối chiếu token `access.Registry` để giới hạn chỉ phiên Reviewer được gán đúng `session_id + run_id + revision` mới được nộp verdict.
4. **Chưa kiểm `AllowedFiles` và nguồn `lintCmd`/`testCmd` (`backend/internal/httpd/controllers/harness_review.go:251-252`):**
   - `runReview` đang nhận `LintCmd`/`TestCmd` trực tiếp từ JSON request thay vì đọc từ cấu hình dự án do Owner kiểm soát; chưa có kiểm tra diff vượt `scope` (gồm file mới, file xóa, cả 2 đường dẫn rename) trước lint và trước QA.
5. **Chưa phát hiện `STALE` khi worktree đổi giữa QA hoặc sau `QA_PASS` (`backend/internal/harnessloop/coordinator.go`):**
   - `coordinator.go` chỉ tính revision một lần ở đầu lượt; chưa nối watcher/xác minh revision thật để hạ `Ready` → `Cần kiểm lại` khi file thay đổi sau `QA_PASS` hoặc đánh dấu `STALE` giữa QA.
6. **SSE dùng `seqCounter` trong RAM thay vì `change_log` SQLite (`backend/internal/harnessloop/coordinator.go:109`, `backend/internal/storage/sqlite/migrations/0004_scm_observer_schema.sql:43`):**
   - `Coordinator.seqCounter` là `atomic.Int64` trong bộ nhớ nên khi SSE reconnect, `EventsAfter` đọc từ bảng `change_log` không replay được các sự kiện `harness.*`. Cần mở rộng `CHECK(event_type ...)` của `change_log` và ghi đồng bộ trong transaction SQLite.
7. **Finding cũ vẫn hiện ở thẻ chính sau `QA_PASS` (`frontend/src/renderer/components/HarnessGrantPanel.tsx:194-197`):**
   - Khi vòng mới nhất đạt `QA_PASS` (`findings: []`), UI vẫn fallback sang `rounds.find(r => r.findings?.length > 0)`, làm finding của vòng `QA_FAIL` cũ hiện dưới badge `QA_PASS` thay vì chỉ nằm trong lịch sử.
8. **`POL-02` được giữ an toàn (`backend/internal/daemon/daemon.go:2319`):**
   - `ProviderAgy` đang bị tắt mặc định (`HARNESS_ENABLE_AGY_ACCOUNTS != "1"`), giữ nguyên tới `M2-Slice-2`.
