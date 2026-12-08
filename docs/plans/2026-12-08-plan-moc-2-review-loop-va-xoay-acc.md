# Plan Sửa Mốc 2 — Lát cắt `M2-Slice-1` (Nối luồng thật, Quyền theo vai, Revision & SSE Replay)

- **TRẠNG THÁI:** `DRAFT_REVISED · PENDING_OWNER_APPROVAL` (đã đối chiếu 5 nhóm finding trên mã nguồn thực tế và chốt qua `/grill-me`; **dừng ở Plan chờ Owner duyệt trước khi sửa mã sản phẩm**)
- **Repo đích:** `D:\Harness-Orchestrator-Lab` (nhánh `spike/harness-integration`, base upstream `3bb5062fc20b2333f6114b79158c98ac6b9982b0`)
- **Nguồn đối chiếu (chỉ đọc):** `D:\Multi-Agents-Harness` (`AGENTS.md`, `.agents/config/model-policy.json`, `.agents/rules/company-workflow.md`, `OL-2026-12-08-C09..C12`)
- **Giới hạn bảo toàn:** Giữ Antigravity account management tắt theo `POL-02` (`HARNESS_ENABLE_AGY_ACCOUNTS=0`); giữ xoay acc `<= 5%` và watchdog 5 phút cho `M2-Slice-2`. Không `git commit` hay `git push`.

---

## 1. Đối chiếu 5 nhóm Finding với mã nguồn hiện tại (`D:\Harness-Orchestrator-Lab`)

| Finding | Vị trí code hiện tại (`file:line`) | Khoảng trống cần vá |
|---|---|---|
| **1. Luồng thật** | `backend/internal/httpd/controllers/harness_review.go:249-257` | `runReview` chưa nối `AutoFixFn` (`SessionService.Send` khi lượt Executor trước đã kết thúc) và `AutoQAFn` (`adapters/reviewer` + `review/launcher.go` phiên sạch chỉ đọc). E2E cũ tự gọi `qa-submit` nên mới kiểm Board. |
| **2. Quyền theo vai** | `backend/internal/adapters/agent/codex/codex.go:147,192` (`codex_test.go:624-647`); `harness_review.go:251-252,265` | (a) Codex `PermissionModeDefault`/`""` mặc định truyền `--dangerously-bypass-approvals-and-sandbox`; phải ép cờ chỉ đọc cho QA/CTO (fail-closed sang `Needs you` nếu adapter không hỗ trợ chỉ đọc). (b) `submitQA` chưa kiểm token `access.Registry` gắn đúng `session_id + run_id + revision`. (c) Chưa kiểm `AllowedFiles` (staged, unstaged, mới, xóa, 2 đường dẫn rename) so với `base_revision` của Grant trước lint và trước QA. (d) `runReview` đang nhận `in.LintCmd`/`in.TestCmd` từ request thay vì chỉ đọc từ cấu hình dự án do Owner kiểm soát (thiếu cấu hình phải báo rõ trên Board). |
| **3. Đúng revision** | `backend/internal/harnessloop/coordinator.go` & `workspacewatch` | Chưa phát hiện worktree đổi trong lúc QA hoặc sau `QA_PASS`: cần đánh dấu lượt cũ `STALE`, bỏ qua verdict về muộn, hạ `Ready` → `Cần kiểm lại` trên Board (giữ verdict cũ trong lịch sử), debounce thay đổi liên tiếp, không tính `STALE` vào `qa_fail_count`. |
| **4. Chống race & kẹt** | `backend/internal/harnessloop/coordinator.go` & `runner.go` | Phải giữ khóa task xuyên suốt `lint -> QA -> fix -> lint`, ghi `active_pid` (+ start-time nếu có) vào `harness_review_states` ngay khi `Start()`. Khi daemon restart thấy `active_pid` còn sống: gọi `KillProcessTree` và chỉ mở khóa sang `INTERRUPTED` (`Needs you`) sau khi xác nhận tiến trình cũ đã dừng; giữ `lint_attempts <= 2` và `Escalation Cap = 2` riêng, không reset qua restart. |
| **5. SSE & UI** | `backend/internal/harnessloop/coordinator.go:109`; `migrations/0004_scm_observer_schema.sql:43`; `HarnessGrantPanel.tsx:194-197` | `coordinator.go` dùng `seqCounter atomic.Int64` trong RAM thay vì bảng `change_log` SQLite nên mất replay khi reconnect SSE. Cần mở rộng `CHECK(event_type ...)` trên `change_log` và ghi sự kiện `harness.*` trong transaction SQLite trước `Broadcaster.Publish`. Đồng thời sửa `HarnessGrantPanel.tsx` để finding của vòng `QA_FAIL` cũ chỉ hiện trong lịch sử khi vòng mới nhất đã `QA_PASS`. |

---

## 2. Quyết định đã chốt qua `/grill-me` cho bản sửa `M2-Slice-1`

1. **Đường chạy thật:** Bấm 1 lần trên Board/Inspector (hoặc auto-trigger khi Executor dừng lượt) kích hoạt vòng chạy thật trên worktree: dùng `SessionService.Send` cho Executor sửa (chỉ khi lượt trước đã dừng, đúng worktree và Grant đã duyệt) và `adapters/reviewer` / `review/launcher` mở phiên CLI sạch chỉ đọc cho QA.
2. **Quyền theo vai & `AllowedFiles`:**
   - Khóa cấu hình vai (`provider`, `model`, `effort`, dự phòng) theo Grant đã duyệt; QA/CTO bắt buộc chế độ chỉ đọc ở adapter (không ép được → `Needs you`).
   - Nộp verdict qua `qa-submit` bắt buộc token từ `access.Registry` khớp `session_id + run_id + revision`.
   - Kiểm `AllowedFiles` so với `base_revision` trong Grant **trước `lint/test` và trước `QA`** (staged, unstaged, mới, xóa, cả 2 đường dẫn khi rename); vượt phạm vi giữ nguyên diff, liệt kê trên Board và chuyển `Needs you` (không tính vào `qa_fail_count`).
   - `lint/test` chỉ lấy từ cấu hình dự án do Owner kiểm soát; thiếu cấu hình thì chặn và hiện rõ trên Board.
3. **Revision fencing & `STALE`:** Nếu worktree đổi trong lúc QA → đánh dấu lượt cũ `STALE`, bỏ qua verdict về muộn; nếu đang `Ready` (`QA_PASS`) → tự hạ xuống `Cần kiểm lại` (`Needs you`), giữ verdict cũ trong lịch sử; watcher + debounce gộp các thay đổi liên tiếp và daemon xác minh lại revision thật trước khi nhận verdict hay bàn giao. `STALE` không tính vào `qa_fail_count`.
4. **Phục hồi sau restart:** Khi khởi động lại, nếu `active_pid` còn sống → chạy `KillProcessTree` và **chỉ mở khóa** sang `INTERRUPTED` (`Needs you`) sau khi xác nhận tiến trình cũ đã dừng (không dừng được thì giữ khóa + báo lỗi trên Board). Giữ nguyên `lint_attempts` (tối đa 2) và `Escalation Cap = 2` qua restart.
5. **SSE CDC thật:** Ghi sự kiện `harness.*` vào `change_log` SQLite trong transaction, lấy `seq` do SQLite cấp để replay qua `EventsAfter` khi SSE reconnect và xen lẫn sự kiện Board gốc; finding cũ chỉ nằm ở phần lịch sử sau khi `QA_PASS`.

---

## 3. Allowed Files (Phạm vi được cấp quyền khi Owner duyệt Plan)

- **Docs:**
  - `docs/plans/2026-12-08-plan-moc-2-review-loop-va-xoay-acc.md`
  - `docs/owner_review/2026-12-08-huong-dan-nghiem-thu-moc-2-slice-1.md`
- **Backend Go (`D:\Harness-Orchestrator-Lab\backend`):**
  - `internal/storage/sqlite/migrations/20261208200000000_harness_m2_changelog_and_locks.sql` (nới `change_log` check + cột `base_revision` / `active_pid_started_at` / `lint_cmd` trên project/state nếu cần)
  - `internal/storage/sqlite/store/harness_grant_store.go`, `harness_review_store.go`, `harness_review_store_test.go`, `changelog_store.go`
  - `internal/harnessloop/runner.go`, `runner_test.go`, `coordinator.go`, `coordinator_test.go`, `worktree_diff.go` (`AllowedFiles` + M/A/D/R rename)
  - `internal/adapters/reviewer/*` hoặc `internal/review/*` (chỉ nếu cần truyền cờ read-only / capture PID hoặc dùng nguyên interface sẵn có)
  - `internal/httpd/controllers/harness_review.go`, `harness_review_test.go`, `harness_grants.go`, `projects.go` (cấu hình `lintCmd`/`testCmd` cấp dự án nếu chưa có), `internal/httpd/api.go`, `internal/daemon/daemon.go`
- **Frontend React (`D:\Harness-Orchestrator-Lab\frontend`):**
  - `src/renderer/lib/harness-grant-api.ts`
  - `src/renderer/components/HarnessGrantPanel.tsx`
  - `src/renderer/components/SessionsBoard.tsx`, `SessionsBoardAdapters.tsx`
  - `src/renderer/components/ProjectSettings*` (nếu cần ô nhập `lintCmd`/`testCmd` do Owner cấu hình)

---

## 4. Tiêu chí nghiệm thu & Phân loại bằng chứng

### A. Bằng chứng dùng test cô lập / giả lập (`go test`, không cần đốt quota CLI thật)
1. **4 ca biên Q2:** (a) hai trigger đến cùng lúc (`ErrHarnessRunBusy`), (b) restart daemon khi `active_pid` còn sống (`KillProcessTree` rồi mới mở khóa) & khi đã chết, (c) `lint/test` bị treo (timeout + kill cả process tree), (d) verdict cũ về muộn sau khi revision đổi (`ErrHarnessStaleRun`).
2. **Quyền & `AllowedFiles`:**
   - Diff vượt `AllowedFiles` (gồm file mới, xóa, và **cả 2 đường dẫn rename**) bị chặn trước lint & trước QA, giữ diff, báo `Needs you`, không tăng `qa_fail_count`.
   - `submitQA` không có token hợp lệ của phiên QA được gán (`session_id + run_id + revision`) bị từ chối `403`.
   - Adapter không ép được chỉ đọc → fail-closed sang `Needs you`.
3. **Revision `STALE` & `Escalation Cap = 2`:** Đổi file giữa lúc QA hoặc sau `QA_PASS` → `STALE` / hạ `Ready` → `Cần kiểm lại`, giữ lịch sử, không tính `qa_fail_count`; `QA_FAIL` 2 lần liên tiếp khóa `CTO_ARBITRATION`.
4. **SSE CDC Replay:** Sự kiện `harness.*` có `seq` từ SQLite `change_log`, `EventsAfter(lastSeq)` replay đúng khi reconnect và xen lẫn sự kiện Board gốc không tạo lượt chạy trùng.

### B. Bằng chứng bắt buộc chạy với CLI thật từ Board (`REAL_RUNTIME`)
1. Mở app bằng `.\scripts\dev-harness.ps1` (hoặc `-Web` trên `ao-spike.exe serve` thật, `HARNESS_ENABLE_AGY_ACCOUNTS=0`).
2. Tạo/chọn task trên 1 worktree Git thật, cấu hình `lintCmd`/`testCmd` của dự án, duyệt Grant `PHASE_2` (`EXECUTOR` + `TESTER` khác model/provider).
3. **Bấm 1 lần trên Board** → Executor CLI chạy trên worktree thật → daemon tự chạy `lint/test` → Reviewer CLI mở **phiên sạch chỉ đọc** → QA trả 1 finding thật → Executor tự sửa trên worktree → `lint/test` + QA chạy lại trên **revision mới** → Board cập nhật qua SSE lên **`Ready` (`QA_PASS`)**, finding cũ chỉ nằm ở lịch sử.
4. Sửa 1 file thật trong worktree sau khi đã `QA_PASS` → Board tự hạ khỏi `Ready` sang `Cần kiểm lại` qua SSE.

---

**Chờ Owner duyệt Plan sửa `M2-Slice-1` này trước khi chuyển sang triển khai mã sản phẩm.**
