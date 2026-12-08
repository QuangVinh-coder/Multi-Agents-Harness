# Khảo sát thiết kế Board Kanban, Settings và Usage theo Orchestrator

- **Ngày khảo sát:** 2026-12-08
- **Nhánh hiện hành:** `collab/harness-wip-2026-12-08` (HEAD `090a945`, trên nền bàn giao `docs/handoff/2026-12-08-codex-window-controls.md`)
- **Context Manifest (`businessGraphSha256`):** `5202eedc09ba1a8322e76d722c61ab2efa20c64cf250d539fade9bea25ff0829` (`85 nodes / 240 edges / 0 drift`)
- **Nguồn tham chiếu đã ghim:**
  - Repo: `https://github.com/OrchestratorInc/agent-orchestrator` — commit `3bb5062fc20b2333f6114b79158c98ac6b9982b0`
  - Giấy phép nguồn tham chiếu: **`Apache-2.0`** (chỉ tham khảo cấu trúc bố cục và phân cấp thông tin; giữ nguyên logo, tên sản phẩm, bộ icon nét mảnh 1.6px đồng nhất và toàn bộ backend Node.js 24 ESM + Tauri v2 của Multi-Agents-Harness)
  - Tài liệu tham chiếu: `https://orchestrator.inc/`, `https://docs.orchestrator.inc/dashboard/`

---

## 1. Bảng ánh xạ màn hình Orchestrator → Multi-Agents-Harness

| Màn hình Orchestrator | Cách áp dụng trong Harness | Nguồn dữ liệu thật trong Harness | Tệp liên quan | Chỗ thiếu / xung đột cần lưu ý |
|---|---|---|---|---|
| **Titlebar & Window Controls** | Giữ titlebar gọn, vùng kéo cửa sổ (`start_dragging`), cụm nút Thu nhỏ / Phóng to-Khôi phục / Đóng dùng `plugin:window|*` qua `tauri_window.ts`, tách riêng nút phóng to cửa sổ Windows khỏi nút tập trung panel (`fullscreen-chat` / `fullscreen-control`). | `window.__TAURI_INTERNALS__` (`tauri_window.ts`), `DesktopPreferences` (`desktop_preferences.ts`). | `tauri_window.ts`, `desktop_workspace.tsx`, `main.rs`, `capabilities/default.json`. | **Đã giải quyết ở C01–C03:** giữ nguyên `plugin:window|*`; trên trình duyệt thường fallback không hiện nút cửa sổ native. |
| **Sidebar trái** | Ưu tiên `Board`, `Chat`, `Usage`, danh sách `Dự án` và `Phiên`, ghim `Cài đặt` ở đáy (nút mở màn Settings tập trung); giữ đủ `data-testid` cũ cho bộ test DOM/Playwright. | `/api/state` (`projects`, `tasks`, `lanes`), `/api/account-profiles`. | `project_sidebar.tsx`, `desktop_icons.tsx`, `desktop.css`. | **Ràng buộc test:** `test_browser_interface.mjs` kiểm `.project-badges .badge`, giữ nguyên trong DOM với style gọn. |
| **Board Kanban 4 cột** | Bốn cột: **Đang làm**, **Cần bạn**, **Đang duyệt**, **Sẵn sàng tích hợp**. Mỗi thẻ là một `WorkspaceTask` thật của dự án đang mở, hiển thị số làn/worker liên quan, nhãn trạng thái có chữ + màu, thời điểm hoạt động và lý do cần xử lý. Bấm thẻ mở phiên chat + Control Center chi tiết task; giữ bộ lọc và vị trí cuộn khi quay lại Board. | `workspace.tasks`, `workspace.lanes`, `runtime.status.workers`, `approvals` (`/api/remote/pending-approvals`), `conflict` (`steering`). | `kanban_board_model.ts`, `kanban_board.tsx`, `desktop_workspace.tsx`. | **Thiếu PR/CI GitHub thật:** Harness điều phối đa-VCS cục bộ (Git/Plastic/Plain) và chưa gắn PR GitHub hay số liệu billing; chỉ hiện nhánh/diff/bằng chứng khi lane/task thật có dữ liệu, không bịa `#PR` hay số giả. Kéo thả không tự ghi đè thẩm quyền backend (không có endpoint ép chuyển trạng thái tùy ý). |
| **Settings tập trung** | Trang `SettingsPanel` có danh mục bên trái (`Giao diện`, `Tài khoản và hạn mức`, `Phân vai và model`, `Truy cập từ xa`, `Luật và công cụ`) và nội dung bên phải. Tab `Giao diện` lưu `DesktopPreferences` bền vững qua F5; các tab khác dùng lại trực tiếp các panel thật hiện có. | `DesktopPreferences`, `/api/account-profiles*`, `/api/model-policy`, `/api/remote/*`, `/api/rules-and-skills`, `/api/doctor`. | `settings_panel.tsx`, `accounts_and_usage.tsx`, `role_routing_matrix.tsx`, `remote_access.tsx`, `workspace_tools.tsx`. | **Không xung đột:** giữ nguyên quyền truy cập và đường lưu từng phần. Cần đảm bảo các `data-testid` cũ (`nav-accounts-usage`, `nav-role-routing`, `nav-automation-remote`, `nav-rules-skills`) vẫn điều hướng chính xác. |
| **Usage & Biểu đồ** | Trang `UsageDashboard` riêng có bộ lọc khoảng ngày (`7 ngày`, `30 ngày`, `Tất cả`), dự án và provider (`Tất cả`, `Codex`, `Antigravity`); biểu đồ cột chồng SVG theo ngày (múi giờ địa phương `YYYY-MM-DD`), thẻ tổng hợp, khu vực **Hạn mức (Limits)** hiển thị quota `5h`/`7d`, mốc hồi `resetAtUtc` và thời điểm đo `updatedAtUtc`, kèm bảng breakdown theo dự án/provider. | `workspace.tasks`, `workspace.lanes`, `workspace.projects`, `profiles` (`/api/account-profiles`, `windows`, `quotaStatus`, `updatedAtUtc`). | `usage_metrics.ts`, `usage_dashboard.tsx`, `desktop_workspace.tsx`. | **Thiếu số liệu billing/cache token tổng hợp:** Backend Node hiện lưu `tasks`/`lanes`/`windows` (`5h`/`7d`) chứ chưa lưu log tiền `$` hay tổng token đã tiêu thụ lịch sử trên đĩa -> hiển thị trung thực `"Chưa có số liệu"` cho Chi phí và Tiết kiệm Cache; biểu đồ cột chồng đếm theo phiên & làn thật trong cùng khoảng lọc. |

---

## 2. Rà soát xung đột với Plan và Luật hiện hành

1. **`AGENTS.md` §2 & Portable `0 node_modules`:** Không cài thêm thư viện chart bên ngoài (không cài `recharts`/`chart.js`). Biểu đồ cột chồng và sơ đồ quan hệ task–lane–worker dựng bằng **SVG + React thuần** để bundle giữ gọn nhẹ và Portable giữ `0 node_modules`.
2. **`BR-026` & `JSCC-NO-EXPLICIT-ANY`:** Toàn bộ tệp `.ts`/`.tsx`/`.mjs` mới dùng tên biến/hàm tiếng Anh đầy đủ (không viết tắt) và không dùng `any`.
3. **Kế thừa Plan Phase 3 Stage 3.1/3.2 & `OL-2026-12-08-C01..C03`:** Bảo toàn toàn bộ đường dẫn chat, Delta SSE, `/viewer`, phê duyệt `ApprovalsPanel`, `RoleRoutingMatrix`, `AccountsAndUsage`, `RemoteAccess`, và `tauri_window.ts` (`plugin:window|*`).
