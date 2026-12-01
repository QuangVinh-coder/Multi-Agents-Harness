# Sổ rủi ro — Multi-Agents-Harness

Tách riêng các mục rủi ro thuộc **Agent Harness** từ quá trình phát triển Chặng M3 (`OL-2026-11-27-A30`).

| Mã | Mức | Trạng thái | Mô tả | Cách xử lý / Kế hoạch đóng |
|---|---|---|---|---|
| `RK-030` | Trung bình | **ĐÃ KIỂM** | Khả năng va chạm tệp tạm `writeTempPath` cùng tên cùng tiền tố với inode ngoại lai trong `rollback_journal.mjs` | Đã đóng và có test hồi quy PASS trong Lát M3.2 (`test-m3-2-orchestration.mjs` `G4 RK-030`). |
| `RK-031` | Thấp | **ĐÃ KIỂM** | Ca biên `storage_janitor.mjs` khi nạp lại dòng trùng sau khi archive đã ở trạng thái `PRUNED` | Đã đóng và có 4 ca test hồi quy PASS trong Lát M3.3 (`test-m3-3-stacks.mjs` `RK-031`). |
| `RK-032` | Thấp (`TIER_A`) | **MỞ (Backlog M4)** | Cửa sổ TOCTOU rất hẹp trong `three_way_synchronization.mjs` nếu file trên Main bị thay đổi đúng giữa bước đọc kiểm tra và bước ghi atomic trong lúc Unity/IDE sửa song song | Ghi nhận qua `ARBITRATED_PASS` ở M3.3 Lane 1 (`OL-2026-11-27-A21`); dự kiến siết nốt trong **Đợt 3 (`M4.2` · Lane 3A)**. |
| `RK-033` | Thấp (`TIER_A`) | **MỞ (Backlog M4.1)** | (`ADV-R4-01`, R4 QA/CTO) `workspace_controller.js:345-348` gộp ngoặc `(READY \|\| PENDING) && !hasLiveWorker` thay vì `READY \|\| (PENDING && !hasLiveWorker)`, có thể làm trễ nhẹ `refreshStatus` khi 1 task có >= 2 worker song song | Không mất dữ liệu, không lỗi 6 bộ test/CDP; khôi phục ngoặc ưu tiên gốc trong **Đợt 2 (`M4.1`)**. |
| `RK-034` | Thấp (`TIER_B`) | **MỞ (Backlog hardening)** | (`ADV-02`, R1 QA/CTO) `resolveTargetProjectScan` (`harness_engine.mjs:943`) lưu `path.resolve(...)` thay vì `capturePhysicalProjectRoot(...)` và `requireProjectTask` (`runtime.mjs:329`) đọc `realpath` từ `project_context_json`; ngoài phạm vi `F-01` (đã chặn ở `openProject`/`findKnownProjectById`/`getActiveProjectRoot`) | Đưa vào đợt hardening `models/project_context.mjs` (sau `M4.1` / `R5`). |
| `RK-035` | Thấp (Test nền) | **MỞ (Test M3.1)** | `test-m3-1-foundation.mjs:499` (`Ca 23.6–23.7 hai CLI`) kỳ vọng đúng 1 lần gọi `PRAGMA journal_mode = WAL`, trong khi từ M3.2 tiến trình thắng khóa mở 2 DB `WAL` cùng PID (`harness_state.db` + `profile_broker.db`, tiến trình thua mở 0 DB) | Cập nhật assertion kiểm mọi bản ghi `dbPid` đều thuộc đúng `winner.child.pid` (không có loser mở DB) ở đợt bảo trì test. |
