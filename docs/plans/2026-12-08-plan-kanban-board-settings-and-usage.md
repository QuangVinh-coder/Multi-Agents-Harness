# Plan triển khai Board Kanban multi-agent, Settings và Usage cho Multi-Agents-Harness

**TRẠNG THÁI:** `ACTIVE — IN_PROGRESS (2026-12-08)` · Nhánh `collab/harness-wip-2026-12-08` (HEAD `090a945`) · Nền `OL-2026-12-08-C01..C03`

---

## Gate 0 — Context Manifest & Ranh giới

- **businessGraphSha256:** `5202eedc09ba1a8322e76d722c61ab2efa20c64cf250d539fade9bea25ff0829` (`85 nodes / 240 edges / 0 drift`).
- **Tài liệu khảo sát:** [`docs/research/2026-12-08-orchestrator-board-settings-usage/README.md`](../research/2026-12-08-orchestrator-board-settings-usage/README.md).
- **Ràng buộc:** Giữ backend Node.js 24 ESM + Tauri v2 (`plugin:window|*`), Portable `0 node_modules`, không cài thêm package npm, không viết tắt (`BR-026`), không `any`, không tự `git commit`/`git push`.

## Gate 1 — Sơ đồ điều hướng

```mermaid
flowchart LR
  Sidebar["Sidebar trái (Dự án · Phiên · Board · Usage · Cài đặt)"] --> Board["Board Kanban 4 cột"]
  Sidebar --> Chat["Phiên Chat Orchestrator"]
  Sidebar --> Usage["Usage & Hạn mức"]
  Sidebar --> Settings["Cài đặt tập trung (2 cột)"]
  Board -- "Bấm thẻ task" --> Chat
  Chat -- "Quay lại Board (giữ filter + cuộn)" --> Board
  Board -- "Mở phê duyệt" --> Control["Control Center (Lanes / Approvals / Quota)"]
  Settings --> TabUI["Giao diện"]
  Settings --> TabAcc["Tài khoản và hạn mức"]
  Settings --> TabRoute["Phân vai và model"]
  Settings --> TabRemote["Truy cập từ xa"]
  Settings --> TabTools["Luật và công cụ"]
```

## Gate 2 — Bảng ánh xạ trạng thái Kanban & Ưu tiên

| Cột Kanban | Điều kiện ánh xạ từ dữ liệu thật | Thứ tự ưu tiên |
|---|---|---|
| **Cần bạn** (`needs_you`) | Có pending approval gắn với task (`VOICE_DRAFT` / `GRANT`), hoặc task đang mở có `SCOPE_CONFLICT` (`conflict`), hoặc task/lane/worker ở `WAIT_RESOURCE` / `WAITING_USAGE` / `PAUSED_QUOTA` / `BLOCKED` / `FAILED` / `ERROR`. Kèm lý do và mốc hồi nếu có. | **1 (Cao nhất)** |
| **Sẵn sàng tích hợp** (`ready_to_merge`) | Có ít nhất 1 lane và tất cả lane đều ở `CTO_APPROVED` / `READY_TO_MERGE` / `INTEGRATED` / `COMMITTED` / `COMPLETED` (hoặc `task.status` tương ứng khi không có lane đang chờ). | **2** |
| **Đang duyệt** (`in_review`) | Có lane/worker ở `QA_REVIEW` / `CTO_REVIEW` / `IN_REVIEW` / `AWAITING_REVIEW` / `TESTING` / `EXITED`. | **3** |
| **Đang làm** (`working`) | Mặc định cho các task đang chạy, `CREATED` hoặc chưa chuyển sang 3 cột trên. | **4** |

## Gate 3 — Hợp đồng chỉ số Usage

- **Nguồn thật:** `workspace.tasks` (theo `createdAt`, `projectPath`, `status`), `workspace.lanes` (`status`, `role`, `model`), `profiles` (`/api/account-profiles`: `provider`, `status`, `quotaStatus`, `windows['5h']`, `windows['7d']`, `updatedAtUtc`).
- **Đơn vị & Múi giờ:** Ngày trên biểu đồ cột chồng gom theo ngày địa phương (`YYYY-MM-DD`); quota hiển thị theo `%` còn lại (`tabular-nums`) và mốc hồi địa phương kèm UTC tooltip.
- **Đối chiếu tổng:** Tổng tất cả cột trong biểu đồ ngày luôn bằng chính xác `totalSessions` trong cùng bộ lọc (`rangeDays`, `projectPathFilter`, `providerFilter`).
- **Trung thực khi thiếu nguồn:** Các trường chi phí (`$`) và tiết kiệm cache hiện chưa có dữ liệu billing từ CLI -> hiển thị cố định `"Chưa có số liệu"`, không bịa số.

## Gate 4 — Chia Lane theo chức năng & Phạm vi tệp

- **Lane 1 (Shell, Icons & Sidebar):** `desktop_icons.tsx`, `project_sidebar.tsx`, `desktop_workspace.tsx`, `desktop.css`.
- **Lane 2 (Kanban Board & Chi tiết quan hệ task):** `kanban_board_model.ts`, `kanban_board.tsx`.
- **Lane 3 (Settings tập trung):** `settings_panel.tsx`.
- **Lane 4 (Usage & Biểu đồ + Test hợp đồng):** `usage_metrics.ts`, `usage_dashboard.tsx`, `test_phase3_board_and_usage_contracts.mjs`.

## Gate 5 & Gate 6 — Tiêu chí nghiệm thu đo được

- `AC-BRD-01`: Mở dự án có task thật -> Board hiển thị đúng số thẻ tại 4 cột theo bảng ưu tiên; bấm thẻ mở đúng phiên chat; quay lại Board giữ nguyên bộ lọc và vị trí cuộn.
- `AC-BRD-02`: Phê duyệt chờ xử lý đưa thẻ vào cột **Cần bạn**; xử lý phê duyệt cập nhật lại Board qua danh sách `approvals`/SSE.
- `AC-SET-01`: Đổi cài đặt trong `SettingsPanel` (ví dụ Giao diện Sáng/Tối) -> lưu -> F5 giữ nguyên giá trị; 4 tab cấu hình thật hoạt động đầy đủ.
- `AC-USG-01`: Đổi bộ lọc ngày/dự án/provider ở `UsageDashboard` -> tổng trên biểu đồ khớp chính xác số phiên trong bộ lọc; hiển thị `"Chưa có số liệu"` khi thiếu dữ liệu chi phí/cache và hiện trạng thái rỗng khi lọc không có phiên.
- `AC-REG-01`: `tsc --noEmit`, `vite build`, `cargo check`, `build_architecture_graph.mjs --check`, `scan_javascript_rules.mjs` (`0` blocker, `0` BR-026 mới), `scan_secrets.mjs` (`0/0`), và tất cả suite `node:test` liên quan đều PASS.

## Gate 7 — Kiểm chứng trước bàn giao

Chạy tuần tự sau khi hoàn tất tất cả lane và cập nhật đồ thị kiến trúc + hướng dẫn nghiệm thu tại `docs/owner_review/2026-12-08-huong-dan-nghiem-thu-board-settings-va-usage.md`.
