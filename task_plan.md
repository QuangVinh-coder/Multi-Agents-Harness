# Task Plan — Sửa M2-Slice-1 (Multi-Agents-Harness trên Orchestrator Lab)

- **Repo & Nhánh:** `D:\Harness-Orchestrator-Lab` (`spike/orchestrator-lab-2026-12-08`)
- **Trạng thái cổng:** Smoke test Board đã đạt. Nghiệm thu cuối chờ sửa lỗi verdict cũ làm mất khóa vòng QA hiện hành. Xem [bàn giao 09/12](progress.md#bàn-giao-09122026).
- **Plan nguồn:** [`docs/plans/2026-12-08-plan-moc-2-review-loop-va-xoay-acc.md`](docs/plans/2026-12-08-plan-moc-2-review-loop-va-xoay-acc.md)
- **Mục tiêu:** Một dự án chạy nhiều task song song trên worktree và khóa riêng. Owner bấm **"Chạy Harness"** 1 lần sau khi duyệt Grant → `Executor → lint/test → QA CLI độc lập → tự sửa nếu có finding → kiểm lại revision mới → Ready` để Owner nghiệm thu nghiệp vụ.
- **Bảo toàn phạm vi:** Giữ Antigravity tắt theo `POL-02` (`HARNESS_ENABLE_AGY_ACCOUNTS=0`); xoay acc `<= 5%` và watchdog 5 phút thuộc `M2-Slice-2`. Bàn giao trên nhánh Lab riêng theo yêu cầu Owner.

---

## Allowed Files (Chờ Owner duyệt)

- **Tài liệu:** `task_plan.md`, `findings.md`, `progress.md`, `docs/plans/2026-12-08-plan-moc-2-review-loop-va-xoay-acc.md`, `docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md`
- **Backend Go (`backend/`):**
  - `internal/storage/sqlite/migrations/20261208200000000_harness_m2_changelog_and_locks.sql`
  - `internal/storage/sqlite/store/harness_grant_store.go`, `harness_review_store.go`, `harness_review_store_test.go`, `changelog_store.go`
  - `internal/harnessloop/runner.go`, `runner_test.go`, `coordinator.go`, `coordinator_test.go`, `worktree_diff.go`
  - `internal/adapters/reviewer/*`, `internal/review/*` (chỉ phần truyền cờ read-only / capture PID nếu cần)
  - `internal/httpd/controllers/harness_review.go`, `harness_review_test.go`, `harness_grants.go`, `projects.go`, `internal/httpd/api.go`, `internal/daemon/daemon.go`
- **Frontend React (`frontend/`):**
  - `src/renderer/lib/harness-grant-api.ts`
  - `src/renderer/components/HarnessGrantPanel.tsx`
  - `src/renderer/components/SessionsBoard.tsx`, `SessionsBoardAdapters.tsx`

---

## 4 Chặng triển khai

### Chặng 1 — Quyền và phạm vi (`done` · Không phụ thuộc)
- **Nội dung:**
  - Dùng cấu hình vai (`provider`, `model`, `effort`, dự phòng) đã khóa trong Grant lúc duyệt `PHASE_2`.
  - Kiểm `AllowedFiles` (`worktree_diff.go`) so với `base_revision` của Grant **trước `lint/test` và trước `QA`** (tính staged, unstaged, file mới, file xóa, và cả 2 đường dẫn khi rename). Vượt phạm vi → giữ nguyên diff, liệt kê tệp trên Board, chuyển `Needs you` (không tính vào `qa_fail_count`).
  - Lệnh `lint/test` chỉ lấy từ cấu hình dự án do Owner kiểm soát; thiếu cấu hình → chặn chạy và hiện rõ trên Board.
  - Ép cờ chỉ đọc ở adapter cho QA/CTO (không ép được → fail-closed sang `Needs you`).
- **Tiêu chí đạt:** Unit test `AllowedFiles` (M/A/D/R rename), thiếu `lint/test`, và fail-closed read-only PASS.

### Chặng 2 — Nối vòng chạy thật (`done` · Phụ thuộc Chặng 1)
- **Nội dung:**
  - Nút **"Chạy Harness"** 1-click trên Board/Inspector (kết hợp auto-trigger khi Executor kết thúc lượt).
  - `AutoFixFn` gọi `SessionService.Send` trên phiên Executor hiện tại (chỉ khi lượt trước đã dừng, đúng worktree và Grant đã duyệt).
  - `AutoQAFn` dùng `adapters/reviewer` + `review/launcher` mở phiên CLI sạch chỉ đọc; cấp token `access.Registry` chỉ cho nộp `qa-submit` đúng `session_id + run_id + revision` (`403` nếu sai caller/token).
  - Giữ tối đa `2` lượt sửa lint nội bộ (tách biệt) và chuyển `CTO_ARBITRATION` sau `2` QA fail liên tiếp (`Escalation Cap = 2`).
- **Tiêu chí đạt:** Integration test luồng `Send` + token QA + `Escalation Cap = 2` PASS.

### Chặng 3 — Chống race và cập nhật Board (`done` · Phụ thuộc Chặng 2)
- **Nội dung:**
  - Giữ khóa đơn-lượt xuyên suốt `lint -> QA -> fix`, gộp trigger trùng; ghi `active_pid` vào SQLite ngay khi `Start()`.
  - Khi restart thấy `active_pid` còn sống → `KillProcessTree` và **chỉ mở khóa** sang `INTERRUPTED` (`Needs you`) sau khi xác nhận cây tiến trình cũ đã dừng; giữ nguyên `lint_attempts` và `qa_fail_count`.
  - Worktree đổi giữa lúc QA → đánh dấu `STALE`, bỏ qua verdict về muộn; đổi sau `QA_PASS` → tự hạ `Ready` → `Cần kiểm lại` (giữ verdict cũ trong lịch sử, `STALE` không tính `qa_fail_count`).
  - Ghi sự kiện `harness.*` vào `change_log` SQLite để SSE `/api/v1/events` replay đúng `seq` khi reconnect (xen lẫn sự kiện Board gốc); finding cũ sau `QA_PASS` chỉ nằm ở lịch sử.
- **Tiêu chí đạt:** 4 ca biên Q2 + `STALE` + SSE `change_log` replay PASS.

### Chặng 4 — Nghiệm thu (`done` · Phụ thuộc Chặng 3)
- **Nội dung:**
  - Tách bạch test cô lập (`go test`) khỏi `REAL_RUNTIME`.
  - Từ Board, chạy **2 task cùng dự án trên 2 worktree song song**, bấm **"Chạy Harness"** với CLI thật: chứng minh vòng `finding -> tự sửa -> QA_PASS` bằng CLI thật, verdict không lẫn giữa 2 task, và sửa 1 file thật sau `QA_PASS` làm Board tự hạ khỏi `Ready`.
  - Cập nhật `docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md`.
- **Tiêu chí đạt:** Toàn bộ test cô lập + E2E CLI thật trên Board đạt, `tsgo --noEmit` & `vite build` exit `0`.
