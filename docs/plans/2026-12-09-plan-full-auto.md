# Plan Full Auto (M2-Full-Auto) — D:\Harness-Orchestrator-Lab

**Ngày lập:** 2026-12-09 (Cập nhật chốt 5 điểm Backend + OpenAPI/API wiring)
**Nhánh nền:** `spike/orchestrator-lab-2026-12-08` (commit `e14046c` trên `codex/m2-slice-1-qa-round-fence`)
**Nguyên tắc thiết kế (`/ponytail`):** Tái sử dụng tối đa hạ tầng M2-Slice-1 (Board, Go daemon, SQLite + `change_log` CDC, `Coordinator.TriggerReview`, `SessionService.Send`, `review/launcher`). Khóa chặt luồng **Backend trước**, sau đó nối **UI tối giản** lên thanh công cụ Board.

---

## 1. Ràng buộc phạm vi (Scope Guardrails)

- **Giữ `POL-02`:** `HARNESS_ENABLE_AGY_ACCOUNTS=0` giữ nguyên tắt.
- **Tách riêng M2-Slice-2:** Xoay tài khoản `<= 5%` và watchdog `5 phút` nằm ở Plan `M2-Slice-2`, không gộp vào đợt này.
- **Không dựng engine điều phối mới:** Tận dụng `Coordinator.TriggerReview`, `SessionService.Send` và `review/launcher`, bổ sung đúng các chốt còn thiếu ở Backend.

---

## 2. Phân vai & Khóa cấu hình (Role Routing & Read-Only Guard)

4 vai bắt buộc trong hệ thống:
1. **`orchestrator`** — Điều phối, lập kế hoạch và xử lý ngoại lệ luồng.
2. **`executor`** — Viết code ban đầu cho task và tự sửa theo finding lint/QA.
3. **`qa`** — Kiểm định độc lập trên phiên sạch; **chỉ được chọn CLI adapter hỗ trợ chế độ chỉ đọc** (`--sandbox read-only` / read-only enforcement). Từ chối ngay ở bước cấu hình, duyệt Grant và khởi chạy nếu adapter của `qa` không hỗ trợ chỉ đọc.
4. **`cto`** — Phân xử khi chạm `Escalation Cap = 2` (`CTO_ARBITRATION`) hoặc rà duyệt cuối.

- Mỗi vai chọn theo thứ tự: **`Provider -> Model -> Effort`** (lưu qua `/harness/role-configs`, khóa vào `HarnessGrant.LockedRoleConfigs` khi duyệt Grant `PHASE_2`).
- **Full Auto:** Hiển thị tóm tắt cấu hình 4 vai trên UI trước khi chạy (hoặc trong popover Full Auto), và khi thực thi **dùng đúng cấu hình đã khóa trong Grant** của từng task (không tự ý đổi model/provider ngoài Grant).

---

## 3. Phần tận dụng được vs. Phần backend còn thiếu

### 3.1. Phần tận dụng được trực tiếp (Reused from `e14046c`)

| Thành phần hiện có | Đường dẫn | Vai trò tái sử dụng trong Full Auto |
|---|---|---|
| Grant & khóa cấu hình vai | `backend/internal/storage/sqlite/store/harness_grant_store.go` | `ListHarnessGrants` / `GetHarnessGrant`: lọc task đã duyệt `PHASE_2`, đọc `LockedRoleConfigs`, `Scope`, `BaseRevision`. |
| Vòng chạy review từng task | `backend/internal/harnessloop/coordinator.go` | `Coordinator.TriggerReview`: vòng `lint/test -> QA chỉ đọc -> Executor sửa -> kiểm lại -> Ready` kèm `active_run_id` và `Escalation Cap = 2`. |
| Phục hồi startup & chống kẹt | `backend/internal/daemon/daemon.go`, `harness_review_store.go` | `CaptureStartupRuns` + `ReconcileCapturedRuns`: chụp lượt cũ trước khi mở API, chờ cây tiến trình dừng ngoài transaction SQLite rồi mới nhả khóa. |
| Kiểm tra phạm vi & revision | `backend/internal/harnessloop/worktree_diff.go`, `harness_review_store.go` | Kiểm diff vượt `AllowedFiles` (thêm/xóa/đổi tên), đối chiếu revision trước QA và sau `QA_PASS`, đánh dấu `STALE` khi file đổi. |
| SQLite CDC -> SSE | `backend/internal/storage/sqlite/store/changelog_store.go`, `backend/internal/httpd/events.go` | Ghi sự kiện vào `change_log` trong cùng transaction SQLite để SSE `/api/v1/events` phát và replay theo `Last-Event-ID`. |
| Giao diện Board & Inspector | `frontend/src/renderer/components/SessionsBoard.tsx`, `frontend/src/renderer/lib/harness-grant-api.ts` | Toolbar (`PageTopbar`, `Button`, `ProjectBoardActions`), cột trạng thái (`Working`, `Validating`, `Needs you`, `Ready`), thẻ & `HarnessGrantPanel`. |

### 3.2. Phần backend còn thiếu cần bổ sung (Chốt 5 điểm)

1. **Bước giao việc ban đầu cho Executor trước khi vào `TriggerReview` (Điểm 1):**
   - `Coordinator.TriggerReview` (`coordinator.go:351`) hiện đi thẳng vào `HarnessStageLint` và chỉ gọi Executor khi lint/QA fail.
   - Bổ sung bước **Initial Executor Turn** (`InitialExecFn` / giai đoạn trước lint) cho task đã duyệt Grant nhưng chưa có code/chưa chạy lượt thực thi đầu tiên: giao đề bài/Grant scope cho **Executor** (theo `Provider/Model/Effort` đã khóa trong Grant), chờ lượt Executor này kết thúc sạch, kiểm tra có thay đổi hợp lệ trong `AllowedFiles`, rồi mới vào `Coordinator.TriggerReview` (`lint/test -> QA -> fix -> QA lại`).
   - Hỗ trợ kiểm tra **cutoff `deadline_at` / `Stop`** ngay sau khi lượt Executor đầu kết thúc trước khi mở `lint/test` hoặc `QA`.

2. **Khóa hàng đợi theo `worktree_path` dùng chung cho cả Full Auto và chạy lẻ (Điểm 2):**
   - **Khác `worktree_path` -> chạy song song** (mỗi worktree một worker).
   - **Cùng `worktree_path` -> giữ hàng nghiêm ngặt:**
     - Nếu task A đang chạy, task B cùng worktree phải chờ (Full Auto giữ B trong hàng; bấm chạy lẻ `Chạy Harness` trên B trả `HARNESS_RUN_BUSY` / worktree đang bận).
     - **Nếu task A vướng (`BLOCKED` / `Needs you` / `CTO_ARBITRATION` / `STALE`):** Task B trên cùng worktree **VẪN PHẢI CHỜ** đến khi A đã dừng hẳn và worktree sẵn sàng/sạch (không cho B chạy tiếp lên worktree đang kẹt của A). Trong thời gian đó, các task ở **worktree khác vẫn chạy bình thường**.

3. **Bằng chứng QA thật do daemon kiểm & Task tích hợp cuối (Điểm 3):**
   - **Daemon kiểm bằng chứng QA thật:** Với task chạm giao diện (UI) hoặc luồng nghiệp vụ (HTTP/service/end-user flow), trước khi cho phép `QA_PASS` chuyển trạng thái lên `Ready`, daemon kiểm tra/yêu cầu bằng chứng chạy test thực tế trên app thật với dữ liệu cô lập (exit code `0`, command/output/artifact log gắn với `qa_round_id + revision`). Không chấp nhận `QA_PASS` chỉ dựa trên đọc code tĩnh hay mock.
   - **Task tích hợp cuối (khi gom nhánh mở cả website):** Nếu đợt Full Auto có mục tiêu bàn giao cả website chạy end-to-end, thực hiện **bước tự gom nhánh** (merge các worktree/nhánh của các task đã `Ready` vào nhánh tích hợp) trước khi chạy **1 task tích hợp cuối** kiểm tra lại luồng chính trên bản đã gom để chốt `Ready` toàn đợt.

4. **Chốt dừng đúng hạn theo từng ranh giới lượt agent (Điểm 5):**
   - Thay vì đợi trọn cả vòng `TriggerReview` (có thể tự mở thêm lượt QA hoặc Executor fix sau deadline), truyền/kiểm tra `ShouldStop(ctx)` / `deadline_at` tại **mọi ranh giới lượt bên trong `TriggerReview` và Initial Executor Turn**:
     1. Trước khi mở Initial Executor Turn
     2. Trước khi chạy `lint/test`
     3. Trước khi mở vòng `QA` mới (`DefaultAutoQAFn`)
     4. Trước khi mở lượt `Executor fix` mới (`DefaultAutoFixFn`)
   - Khi hết giờ hoặc Owner bấm `Dừng`: **chỉ cho lượt agent / bước lint đang chạy hiện tại kết thúc sạch**, lưu ngay tiến độ (`stage`, `lint_attempts`, `qa_fail_count`, `batch` counters) vào SQLite và **dừng mở mọi lượt mới**; chuyển batch sang `TIMED_OUT` / `STOPPED`.

5. **SQLite schema, Store, API routes & Startup Recovery:**
   - Migration `harness_full_auto_runs` + `harness_full_auto_items` + partial unique index (`WHERE status IN ('RUNNING', 'STOPPING')`) chống mở 2 batch cùng lúc trên một `project_id` (`409 HARNESS_FULL_AUTO_BUSY`).
   - Mở rộng `change_log.event_type` thêm `'harness_full_auto_updated'` theo pattern `PRAGMA writable_schema=ON` của `20261208200000000_harness_m2_changelog_and_locks.sql` (giữ nguyên mọi CDC trigger).
   - 3 route REST trong `HarnessFullAutoController` (đăng ký tại `backend/internal/httpd/api.go` và cập nhật hợp đồng OpenAPI trong `apispec`):
     - `GET /api/v1/projects/{projectId}/harness-full-auto`
     - `POST /api/v1/projects/{projectId}/harness-full-auto/start`
     - `POST /api/v1/projects/{projectId}/harness-full-auto/stop`
   - Startup recovery trong `daemon.go`: chạy sau `CaptureStartupRuns` + `ReconcileCapturedRuns` (đảm bảo tiến trình cũ đã dừng ngoài lock SQLite); nếu batch quá `deadline_at` hoặc `STOPPING` -> chốt `TIMED_OUT`/`STOPPED`; nếu còn hạn -> khôi phục worker cho các task chưa `DONE`, giữ hàng đúng theo `worktree_path`.

---

## 4. Luồng Backend chi tiết (Lock Flow First)

```
POST /api/v1/projects/{projectId}/harness-full-auto/start
  │
  ▼ [SQLite Tx] Kiểm tra chưa có batch RUNNING/STOPPING cho project_id
  │             Lọc Grant PHASE_2 chưa READY (khóa cấu hình 4 vai từ Grant)
  │             Tạo batch + items + change_log('harness_full_auto_updated')
  ▼
Nhóm items theo worktree_path -> mỗi worktree 1 worker goroutine
  │
  ├── Khóa worktree dùng chung (cả Full Auto & chạy lẻ):
  │     Nếu item trước trên worktree BLOCKED / chưa dừng / worktree chưa sẵn sàng
  │       -> các item sau cùng worktree GIỮ HÀNG CHỜ (không chạy đè lên worktree kẹt)
  │       -> các worktree khác VẪN CHẠY song song
  │
  ├── Item 1 trên worktree (chưa có code) -> Initial Executor Turn (theo Grant)
  │     └── [Check deadline/Stop] -> nếu hết giờ: lưu tiến độ, DỪNG (không mở lint/QA)
  │
  ├── Coordinator.TriggerReview (kiểm deadline/Stop trước mỗi bước):
  │     ├── lint/test -> [Check deadline/Stop]
  │     ├── QA chỉ đọc (adapter read-only) + bằng chứng app thật do daemon kiểm -> [Check deadline/Stop]
  │     └── Executor fix -> [Check deadline/Stop] -> quay lại lint/test
  │
  ▼ Hết việc / STOPPING / hết giờ -> chốt COMPLETED / STOPPED / TIMED_OUT + change_log
```

---

## 5. Thiết kế UI trên Board & Settings (Giữ gọn như đã chốt)

1. **Settings → Phân vai (`Settings -> Phân vai`):** Cho phép Owner chỉnh `Provider -> Model -> Effort` cho 4 vai `Orchestrator / Executor / QA / CTO` (riêng `QA` chỉ hiện/chọn adapter hỗ trợ chỉ đọc).
2. **Nút Full Auto trên thanh công cụ `PageTopbar` (`SessionsBoard.tsx`):**
   - **Chưa chạy:** Nút **Full Auto** (`Button`, `size="sm"`, `variant="secondary"`), menu nhỏ gồm **2 lựa chọn** (**Đến khi xong**, **Chạy trong X giờ** mặc định **`8` giờ**) và chỉ hiển thị tóm tắt cấu hình đã duyệt trong Grant.
   - **Đang chạy (`RUNNING` / `STOPPING`):** Hiển thị **`done/total`**, **thời gian còn lại** (nếu ở chế độ hẹn giờ) và nút **Dừng**.
   - Chi tiết từng task (kể cả lý do `Needs you` / `BLOCKED` / `Ready`) giữ nguyên trong thẻ Board và `HarnessGrantPanel`.
3. **Đồng bộ SSE:** `harness-grant-api.ts` lắng nghe `harness_full_auto_updated` qua `change_log` SSE.

---

## 6. Allowed Files (Phạm vi file được phép sửa)

### Backend & OpenAPI Contract
- `backend/internal/storage/sqlite/migrations/20261209120000000_harness_full_auto.sql` *(mới)*
- `backend/internal/storage/sqlite/store/harness_full_auto_store.go` *(mới)*
- `backend/internal/storage/sqlite/store/harness_full_auto_store_test.go` *(mới)*
- `backend/internal/harnessloop/coordinator.go` *(thêm bước Initial Executor Turn, worktree lock guard, cutoff hook trước mỗi bước và kiểm chứng QA app thật)*
- `backend/internal/harnessloop/full_auto.go` *(mới)*
- `backend/internal/harnessloop/full_auto_test.go` *(mới)*
- `backend/internal/httpd/controllers/harness_full_auto.go` *(mới)*
- `backend/internal/httpd/controllers/harness_full_auto_test.go` *(mới)*
- `backend/internal/httpd/controllers/harness_review.go` *(enforce worktree lock cho chạy lẻ & QA read-only adapter guard nếu cần)*
- `backend/internal/httpd/api.go` *(đăng ký 3 route Full Auto tại khu vực line 567)*
- `backend/internal/httpd/apispec/specgen/build.go` *(khai báo 3 route + DTO Full Auto cho OpenAPI)*
- `backend/internal/httpd/apispec/openapi.yaml` *(sinh lại từ `specgen`)*
- `backend/internal/httpd/apispec/parity_test.go` *(nếu cần đồng bộ kiểm tra parity)*
- `backend/internal/daemon/daemon.go` *(khởi tạo FullAutoManager, nối InitialExecFn, worktree lock, startup recovery & QA real-app verification)*
- `backend/internal/daemon/harness_restart_recovery_test.go` *(ca restart Full Auto)*
- `backend/e2e/harness_full_auto_test.go` *(mới — E2E backend thật)*

### Frontend
- `frontend/src/renderer/lib/harness-grant-api.ts` *(API client, `useHarnessFullAuto`, SSE `harness_full_auto_updated`)*
- `frontend/src/renderer/components/HarnessFullAutoButton.tsx` *(mới — nút Full Auto, menu 2 lựa chọn, tóm tắt vai, `done/total` + thời gian còn lại + nút `Dừng`)*
- `frontend/src/renderer/components/SessionsBoard.tsx` *(gắn `HarnessFullAutoButton` vào `PageTopbar`)*
- `frontend/src/renderer/components/HarnessFullAutoButton.test.tsx` *(mới — test UI)*

---

## 7. Tiêu chí nghiệm thu & Ma trận kiểm thử

| # | Tiêu chí nghiệm thu | Loại kiểm thử | Điều kiện Đạt (PASS) |
|---|---|---|---|
| AC-1 | **Bắt đầu từ task chưa có code:** Grant đã duyệt, chưa có code -> Executor chạy lượt đầu tạo code -> lint/test -> QA chỉ đọc -> Ready | Integration + `REAL_RUNTIME` | Test chứng minh Executor nhận đề bài chạy trước `TriggerReview`, tạo commit/diff hợp lệ rồi mới vào lint/QA; không nhảy thẳng sang lint trên repo trống. |
| AC-2 | **Khóa hàng theo worktree (cả Full Auto & chạy lẻ):** Cùng worktree giữ hàng nếu task trước vướng; khác worktree chạy song song | Integration + `REAL_RUNTIME` | Task A `BLOCKED` trên `wt1` -> Task B trên `wt1` **phải chờ** (và chạy lẻ trên B bị chặn), không chạy đè; Task C trên `wt2` vẫn chạy tới `Ready`. |
| AC-3 | **Phân vai & QA chỉ đọc:** 4 vai `Orchestrator/Executor/QA/CTO` (`Provider -> Model -> Effort`) khóa từ Grant; QA chỉ nhận adapter chỉ đọc | Unit + Integration | Từ chối cấu hình/launch nếu `qa` dùng adapter không hỗ trợ read-only; runtime dùng đúng cấu hình đã khóa trong Grant. |
| AC-4 | **Hết giờ / Dừng đúng ranh giới lượt:** Chỉ cho lượt agent/lint đang chạy kết thúc, lưu tiến độ và không mở thêm lượt QA/sửa sau deadline | Integration (`full_auto_test.go`) | Deadline tới giữa lúc Executor/lint chạy -> lượt đang chạy xong gọn, **không** mở thêm lượt QA hay fix mới, tiến độ lưu SQLite, batch chốt `TIMED_OUT` / `STOPPED`. |
| AC-5 | **Restart daemon & chống chạy trùng:** Khôi phục từ SQLite sau restart, bấm trùng trả `409` | `harness_restart_recovery_test.go` + `REAL_RUNTIME` | Sau restart, đợi lượt cũ dừng rồi mới tiếp tục task còn lại; không chạy lại task `DONE`. |
| AC-6 | **QA app thật do daemon kiểm & Tự gom nhánh + Task tích hợp cuối:** UI/nghiệp vụ có bằng chứng chạy trên app thật + dữ liệu cô lập; tự gom nhánh trước bài test cuối | `REAL_RUNTIME` từ Board | Daemon kiểm tra bằng chứng chạy app thật (exit 0 + output) mới cho lên `Ready`; nếu có mục tiêu mở cả website, tự gom nhánh các task đã `Ready` rồi chạy task tích hợp cuối xác nhận luồng chính trước khi sáng Owner mở kiểm thử. |
| AC-7 | **Dừng rồi tiếp tục đúng bước:** Hết giờ sau khi Executor đã viết xong -> lượt sau bắt đầu từ `lint/test`; restart giữa lượt -> xác nhận tiến trình cũ dừng rồi mới chạy tiếp | Integration (`full_auto_test.go`) + `harness_restart_recovery_test.go` | Lưu cờ `initial_exec_done` / stage đã hoàn tất; resume không chạy lại Initial Executor Turn nếu đã xong mà vào thẳng `lint/test`. |
| AC-8 | **Task chung worktree có mốc riêng (`base_revision`):** Khi A đã qua `QA_PASS` và B bắt đầu trên cùng worktree, kiểm phạm vi sửa của B từ mốc bàn giao của A | Integration (`coordinator_test.go` / `full_auto_test.go`) | Phần sửa đã duyệt của A không bị tính thành vi phạm `AllowedFiles` của B. |
| AC-9 | **UI phân vai chỉnh được ở Settings & Popover Full Auto chỉ hiện cấu hình đã duyệt:** Chặng UI có mục `Settings -> Phân vai` chọn `Provider -> Model -> Effort` | Frontend test (`Settings` + `HarnessFullAutoButton.test.tsx`) | `Settings -> Phân vai` chỉnh và lưu được 4 vai (QA chỉ đọc); Popover Full Auto chỉ đọc/tóm tắt cấu hình đã duyệt. |

---

## 8. Trạng thái hiện tại

- **Owner đã duyệt bắt đầu triển khai Backend trước (giữ UI làm sau theo đúng chốt).**
