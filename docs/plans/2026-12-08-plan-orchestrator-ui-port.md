# Plan — Ghép giao diện React gốc của Orchestrator vào Multi-Agents-Harness

**TRẠNG THÁI:** `IMPLEMENTED_VERIFIED_E2E · READY_FOR_OWNER_UAT` (`2026-12-08`, nhánh `collab/harness-wip-2026-12-08`, nền `090a945fead4458602deb6fac6a09b7806af3517`, tham chiếu upstream `D:\Harness-Orchestrator-Lab` @ `3bb5062fc20b2333f6114b79158c98ac6b9982b0`, `OL-2026-12-08-C05..C06`).

---

## Gate 0 — Khởi tạo & Baseline xác thực

- **Kho sản phẩm:** `D:\Multi-Agents-Harness` · nhánh `collab/harness-wip-2026-12-08` · HEAD `090a945fead4458602deb6fac6a09b7806af3517`.
  - Giữ nguyên toàn bộ thay đổi chưa commit hiện có: vỏ Tauri v2 (`Tools/AgentHarness/desktop/`), bridge cửa sổ `plugin:window|*` (`services/tauri_window.ts`), logic Kanban/Usage thuần (`panels/kanban_board_model.ts`, `panels/usage_metrics.ts`) và các bài kiểm tra (`test_desktop_window_contract.mjs`, `test_phase3_board_and_usage_contracts.mjs`).
- **Kho tham chiếu (READ-ONLY):** `D:\Harness-Orchestrator-Lab` · nhánh `spike/harness-integration` · HEAD `3bb5062fc20b2333f6114b79158c98ac6b9982b0`.
- **Context Manifest:** `businessGraphSha256 = 5202eedc09ba1a8322e76d722c61ab2efa20c64cf250d539fade9bea25ff0829` (`REQ-ARCH-01`, `REQ-CORE-CHAT`, `REQ-GOV-01..10`, `REQ-HIST-JSCC-BR026`, `REQ-REMOTE-V29`, `REQ-WSL-LIFE`, `REQ-MP-33`, `REQ-MP-34`).

---

## Gate 1 — Kiến trúc mục tiêu & Quyết định ràng buộc

- **Kiến trúc chọn:** **Renderer React mang component/style/icon Orchestrator + Vỏ Tauri v2 (`plugin:window|*`) + Backend Node.js 24 ESM của Harness**.
  - Không dùng Electron hay Go daemon của upstream trong sản phẩm chính (`aoBridge`/`window.ao`, `apiClient` OpenAPI Go, `@tanstack/react-router`, `@tanstack/react-query`, `zustand`, `react-i18next` được gỡ sạch và nối qua adapter của Harness).
  - Các gói UI build-time (`tailwindcss`, `@tailwindcss/vite`, `tw-animate-css`, `clsx`, `tailwind-merge`, `class-variance-authority`, `@radix-ui/react-slot`, `radix-ui`, `lucide-react`) nằm trong `package.json` `devDependencies` ở thư mục gốc để Vite 8 build tĩnh ra `Tools/AgentHarness/frontend/dist/`. Thư mục `Tools/AgentHarness/` và bản Windows Portable tiếp tục giữ **`0 node_modules`** và **`0` bước build runtime** theo `AGENTS.md` §2 (`OL-2026-12-02-A14`).
- **Tuân thủ JSCC & BR-026 (`scan_javascript_rules.mjs`):**
  - Mọi tệp `.ts`/`.tsx` dưới `Tools/AgentHarness/frontend/src/**` (không có ngoại lệ `vendor/`) bắt buộc dưới `800` dòng, `0 explicit any`, `0 double-assertion`, và **không chứa đoạn tên viết tắt cấm** (`props`, `prev`, `cur`, `idx`, `repo`, `err`, `ctx`, `btn`, `val`, `info`, `spec`, `init`, `dir`, `src`, `env`, `msg`, `req`, `res`, `auth`, `cmd`, `ws`,...).
  - Do mã upstream sử dụng dày các tên như `Props`, `...rowProps`, `repo`, `prev`, `SessionsBoardView.tsx` (`824` dòng), các tệp port vào `Tools/AgentHarness/frontend/src/orchestrator/` phải giữ nguyên DOM, cấu trúc component, class Tailwind, tokens CSS và hành vi UX gốc, đồng thời **chuẩn hóa tên định danh sang `BR-026` + tách tệp `< 800` dòng** (ghi rõ header nguồn gốc & thay đổi theo Apache-2.0 §4(b)).
- **Bản quyền & Ghi nguồn (`Apache-2.0` + `MIT`):**
  - Upstream gốc cấp phép `Apache-2.0` (Copyright 2026 Untrivial; một số `package.json` con ghi `MIT`). Lưu toàn văn thông báo & ánh xạ tệp tại `Tools/AgentHarness/frontend/THIRD_PARTY_LICENSES.md`.
  - Giữ thông báo MIT nhúng của `@mynaui/icons-react` (trong `icons`), `daisyUI` (trong `button.css` & `switch.css`), và `IconOven` (nếu dùng).
  - Tuyệt đối không sao chép nhãn hiệu/mascot/logo thương hiệu bên thứ ba (`Orchestrator` wordmark, `AOMascot`, `ruto.svg`, icon hãng IDE/CLI). Dùng tên & `BrandMark` của **Multi-Agents-Harness / Agent Harness**.

---

## Gate 2 — Ma trận Component Upstream → Harness

| Khu vực | Tệp / Component gốc (`D:\Harness-Orchestrator-Lab` @ `3bb5062`) | Trạng thái gốc | Đích trong `D:\Multi-Agents-Harness` | Cách nối & điều chỉnh |
|---|---|---|---|---|
| **Design Tokens & Tailwind v4 CSS** | `frontend/src/styles/tokens.css`, `renderer/styles.css` (các lát `@theme inline`, titlebar, sidebar, settings grouped rows, scrollbar, edge-fade), `ui/button.css`, `ui/switch.css` | Pure CSS | `frontend/src/styles/orchestrator_tokens.css`, `orchestrator_base.css`, `ui/button.css`, `ui/switch.css` | Giữ nguyên oklch graphite dark/light ramp & kích thước; đổi `-webkit-app-region` sang Tauri `data-tauri-drag-region`, bỏ quy tắc Darwin Electron. |
| **Icons & Primitives** | `components/icons/editorial.tsx` + `packages/product-ui/src/icons.tsx` + `utils.ts` (`cn`) + `ui/button.tsx`, `ui/switch.tsx`, `ui/input.tsx`, `ui/dialog.tsx`, `ui/dropdown-menu.tsx`, `ui/tooltip.tsx`, `ui/close-button.tsx`, `ui/pressable.tsx`, `NavRowHighlight.tsx` | Pure React + Radix + Lucide/Myna/Editorial SVG | `frontend/src/orchestrator/icons/`, `frontend/src/orchestrator/ui/`, `frontend/src/orchestrator/nav_row_highlight.tsx` | Giữ 17×17 monoline `editorial` + Myna board icons + `BrandMark` Harness; bỏ `@tanstack`, `react-i18next`, `keybindingsStore`. |
| **Lane 1: Shell, Sidebar & Titlebar** | `WindowTitlebar.tsx`, `TitlebarNav.tsx`, `Sidebar.tsx` (primitives `SidebarTopNavRow`, `SectionDisclosure`, `ShowMoreRow`, `SectionBody`, `SessionStatusDot`, `ui/sidebar.tsx`), `CenterPanelShell`, `PageTopbar`, `ResizeHandle`, `hooks/useResizable.ts` | Kết hợp Pure + Electron IPC (`aoBridge`) + TSR + Zustand + RQ | `application/desktop_workspace.tsx`, `application/project_sidebar.tsx`, `application/control_center.tsx`, `services/tauri_window.ts`, `orchestrator/shell/*` | Nối nút Thu nhỏ / Phóng to / Khôi phục / Đóng & drag sang `HarnessPlatformBridge` (`plugin:window|*`), tách phóng to cửa sổ khỏi chế độ tập trung 1 panel; nối sidebar sang `projects`/`tasks`/`currentView`/`accountQuota`. |
| **Lane 2: Board & TaskDetail** | `packages/product-ui/src/SessionsBoardView.tsx` (`824` dòng), `session-presentation.ts`, `session-models.ts`, `formatting.ts`, `UserAvatar.tsx`, `SessionInspectorView` (chi tiết), mẫu `SessionsBoardAdapters.tsx` | `product-ui` 100% Pure React; `SessionsBoardAdapters` có RQ/API/IPC | `panels/kanban_board.tsx`, `panels/kanban_board_model.ts`, `panels/kanban_task_detail.tsx`, `orchestrator/board/*` (tách `<800` dòng) | Adapter ánh xạ `WorkspaceTask` + `WorkspaceLane` + `PendingApproval` + `worker` sang `BoardSessionPresentation` với ưu tiên `Cần bạn > Sẵn sàng tích hợp > Đang duyệt > Đang làm`. Click thẻ mở phiên chat + drawer/panel chi tiết task (diff, lane, approval, rollback). Giữ filter & vị trí cuộn khi quay lại. |
| **Lane 3: Settings** | `SettingsDialog.tsx` (cấu trúc rail trái + thân phải + `SettingsSaveStatus`), `settings/SettingsSection.tsx`, `SettingsRow.tsx`, `SettingsOptionMenu.tsx`, `SettingsSearch.tsx` | Leaf row/section Pure; layer modal dùng Zustand/RQ/IPC | `panels/settings_panel.tsx`, `panels/settings/*`, `orchestrator/settings/*` | Giữ danh mục bên trái + grouped card rows bên phải + tìm kiếm + trạng thái lưu; gắn các phần thật Harness: `Giao diện`, `Tài khoản và hạn mức`, `Phân vai và model`, `Truy cập từ xa`, `Luật và công cụ`. |
| **Lane 4: Usage & Charts** | `usage/UsageView.tsx` (bố cục), `UsageSpend.tsx`, `UsageBarChart` (`UsageChart.tsx`), `UsageLimits.tsx`, `UsageSkeleton.tsx`, `lib/usage-report.ts`, `lib/usage-limits.ts`, `lib/usage-format.ts` | Spend/Chart/Limits Pure presentational; View dùng RQ/OpenAPI | `panels/usage_dashboard.tsx`, `panels/usage_metrics.ts`, `panels/usage/*`, `orchestrator/usage/*` | Dùng `UsageBarChart` (div bars + Tooltip chi tiết theo ngày) + `UsageLimits` (progressbar `5h`/`7d` + pace) với nguồn thật `buildUsageDashboardSummary`; chỉ số chưa có nguồn thật (cost, token billing, cache savings) giữ nguyên `"Chưa có số liệu"`. |

---

## Gate 3 — Hợp đồng dùng chung giữa 4 Lane (Đóng băng trước khi chia Sóng 2)

1. **Import nội bộ bắt buộc dùng đường dẫn tương đối (`../orchestrator/...`, `../../orchestrator/...`):** Không dùng alias `@orchestrator/*` để giữ tương thích tuyệt đối giữa `tsc --noEmit`, `scan_javascript_rules.mjs` (`JSCC-IMPORT-BROKEN`), và `build_architecture_graph.mjs`.
2. **`HarnessPlatformBridge` (`Tools/AgentHarness/frontend/src/services/tauri_window.ts`):**
   - Đã hoàn tất ở Pre-Wave 2: giữ nguyên 4 lệnh Tauri `'plugin:window|minimize'`, `'plugin:window|toggle_maximize'`, `'plugin:window|close'`, `'plugin:window|start_dragging'` (được kiểm bởi `test_desktop_window_contract.mjs`), cộng `openExternalUrl` và `createHarnessPlatformBridge()`.
3. **`HarnessDataAdapter` & Routing (`projectId`, `taskId`, `sessionId`, SSE):**
   - `WorkspaceView = 'board' | 'chat' | 'usage' | 'settings' | 'accounts' | 'routing' | 'remote' | 'tools'`.
   - Khi mở dự án (`POST /api/projects/open`), đặt `activeProject` + `activeProjectIdentifier`, lưu lựa chọn `taskId` theo `projectId` trong `sessionStorage`, và đặt màn hình mặc định của dự án là `'board'`.
   - Mọi cập nhật từ `GET /api/events/stream` (`approvals-changed`, `worker-*`, `grant-approved`, `candidate-staged`, `integration-recorded`, `profile-usage`, `resync-required`) làm mới đồng thời `workspace` và `approvals` để Board & Usage tự đồng bộ.
4. **Đóng băng chữ ký Prop của 3 màn hình đích (`KanbanBoardProperties`, `SettingsPanelProperties`, `UsageDashboardProperties`):**
   - **`KanbanBoard`:** giữ nguyên `KanbanBoardProperties` hiện hành trong `panels/kanban_board.tsx` (`projectLabel`, `projectOpen`, `tasks`, `lanes`, `workers`, `approvals`, `conflictTaskIdentifier`, `selectedTaskIdentifier`, `searchQuery`, `onSearchQueryChange`, `savedScrollTop`, `onSaveScrollTop`, `onSelectTask`, `onCreateTask`, `onOpenApprovals`; chỉ được thêm thuộc tính tùy chọn nếu cần). Không sửa chữ ký `classifyKanbanTask` / `buildKanbanColumns` trong `kanban_board_model.ts` đang được `test_phase3_board_and_usage_contracts.mjs` import trực tiếp dưới Node 24.
   - **`SettingsPanel`:** giữ nguyên `SettingsPanelProperties` trong `panels/settings_panel.tsx` (`activeCategory`, `onCategoryChange`, `preferences`, `onUpdatePreferences`, `client`, `projectId`, `projectPath`, `profiles`, `models`, `rotationPolicy`, `onRotationPolicyChange`, `onRefreshAccounts`, `quickAddVersion`, `policy`, `projectRouting`, `onChangeRouting`, `onWorkspaceRefresh`, `approvals`, `onApprovalsChanged`, `toolsView`, `onClose`).
   - **`UsageDashboard`:** giữ nguyên `UsageDashboardProperties` trong `panels/usage_dashboard.tsx` (`tasks`, `lanes`, `profiles`, `projects`, `activeProjectPath`, `onRefreshAccounts`) và giữ nguyên chữ ký `buildUsageDashboardSummary` trong `panels/usage_metrics.ts` cho Node 24 test.

---

## Gate 4 — Phân chia `Allowed Files` không chồng chéo

- **Tiền Sóng 2 (ĐÃ HOÀN TẤT bởi Coordinator trước khi mở Lane 1–4):**
  - Cập nhật root `package.json` (`devDependencies`), `vite.config.ts` (`@tailwindcss/vite`), `Tools/AgentHarness/frontend/LICENSE-APACHE-2.0.txt`, `THIRD_PARTY_LICENSES.md`.
  - Tạo sẵn lớp dùng chung để cả 4 lane import trực tiếp theo đường dẫn tương đối: `src/styles/{orchestrator_tokens.css,orchestrator_theme.css,button.css,switch.css}`, `src/services/tauri_window.ts`, `src/orchestrator/shared_utilities.ts`, `src/orchestrator/icons/{editorial_icons.tsx,board_icons.tsx}`, và `src/orchestrator/ui/{nav_row_highlight.tsx,button.tsx,switch.tsx,input.tsx,tooltip.tsx}`.
- **Lane 1 (`lane-shell`) — Shell, Sidebar, Titlebar & CSS tổng:**
  - `Tools/AgentHarness/frontend/index.html`
  - `Tools/AgentHarness/frontend/src/main.tsx`
  - `Tools/AgentHarness/frontend/src/styles/theme.css`
  - `Tools/AgentHarness/frontend/src/styles/desktop.css`
  - `Tools/AgentHarness/frontend/src/application/**`
  - `Tools/AgentHarness/frontend/src/orchestrator/shell/**`
  - `Tools/AgentHarness/test/test_desktop_window_contract.mjs`
- **Lane 2 (`lane-board`) — Board Kanban & Chi tiết Task:**
  - `Tools/AgentHarness/frontend/src/panels/kanban_board_model.ts`
  - `Tools/AgentHarness/frontend/src/panels/kanban_board.tsx`
  - `Tools/AgentHarness/frontend/src/panels/kanban_task_detail.tsx`
  - `Tools/AgentHarness/frontend/src/orchestrator/board/**`
  - `Tools/AgentHarness/test/test_kanban_task_detail_contracts.mjs`
- **Lane 3 (`lane-settings`) — Cài đặt 2 cột chuẩn Orchestrator:**
  - `Tools/AgentHarness/frontend/src/panels/settings_panel.tsx`
  - `Tools/AgentHarness/frontend/src/panels/settings/**`
  - `Tools/AgentHarness/frontend/src/orchestrator/settings/**`
  - *(Đọc chỉ đọc: `accounts_and_usage.tsx`, `role_routing_matrix.tsx`, `remote_access.tsx`, `workspace_tools.tsx` — chỉ bọc/render bên trong `settings_panel.tsx`, không sửa chéo file ngoài phạm vi.)*
- **Lane 4 (`lane-usage`) — Usage & Biểu đồ chuẩn Orchestrator:**
  - `Tools/AgentHarness/frontend/src/panels/usage_metrics.ts`
  - `Tools/AgentHarness/frontend/src/panels/usage_dashboard.tsx`
  - `Tools/AgentHarness/frontend/src/panels/usage/**`
  - `Tools/AgentHarness/frontend/src/orchestrator/usage/**`
  - `Tools/AgentHarness/test/test_usage_dashboard_contracts.mjs`
- **Đóng băng đọc-chỉ suốt Sóng 2:** `Tools/AgentHarness/frontend/src/chat/**`, `viewer/**`, `contracts/**`, `panels/approvals_panel.tsx`, `test_phase3_board_and_usage_contracts.mjs`, và toàn bộ `Tools/AgentHarness/src/**`.

---

## Gate 5 & Gate 6 — Trình tự tích hợp, Kiểm thử & Tiêu chí nghiệm thu đo được

1. **Lát cắt ưu tiên (Thin Vertical Slice):** Tích hợp **Lane 1 + Lane 2** trước → kiểm `npm run typecheck:frontend && npm run build:frontend && npm run desktop:check` + Playwright Headless Edge thấy **Sidebar + Board upstream** hiển thị task Harness thật, bấm thẻ mở đúng phiên chat.
2. **Hoàn thiện Lane 3 & Lane 4:** Gắn `SettingsPanel` và `UsageDashboard` vào `desktop_workspace.tsx`, cập nhật `docs/architecture/*.json` (`build_architecture_graph.mjs`).
3. **Cổng kiểm chứng bắt buộc (không mock trên đường thực thi thật):**
   - `npm run typecheck:frontend` (`exit 0`)
   - `npm run build:frontend` (`exit 0`, xuất `Tools/AgentHarness/frontend/dist/` với `0 node_modules` trong `Tools/AgentHarness/`)
   - `npm run desktop:check` (`exit 0`)
   - `node Tools/AIControlPlane/build_architecture_graph.mjs --check` (`exit 0`, `0` drift)
   - `npm run scan:js` (`0` blocker, `0` vi phạm `BR-026` mới) & `npm run scan:secrets` (`0/0`)
   - Toàn bộ suite `node --test Tools/AgentHarness/test/test_desktop_window_contract.mjs test_phase3_board_and_usage_contracts.mjs test_kanban_task_detail_contracts.mjs test_usage_dashboard_contracts.mjs test_phase3_desktop_contracts.mjs` (`100% PASS`)
   - **Playwright Headless Microsoft Edge** nối với `node Tools/AgentHarness/src/server.mjs` thật (`127.0.0.1`) ở **1440×900** và **960×640**: kiểm Board (bấm thẻ mở phiên + phê duyệt thử cập nhật cột), Settings (đổi/lưu/F5 bền vững), Usage (lọc ngày/dự án/provider khớp tổng biểu đồ & bảng), và chụp ảnh đối chiếu song song với upstream (`D:\Harness-Orchestrator-Lab`).
   - Ghi nhận trung thực giới hạn `IDE-07` cho thao tác kéo/bấm nút cửa sổ Win32 native trong shell Tauri thật để Owner mở xác nhận bằng `npm run desktop:run`.

---

## Gate 7 — Kiểm tra độc lập Plan

- Chuyển bản Plan này cho `researcher-harness` rà lại đường dẫn, hợp đồng API/SSE, quy tắc `BR-026`, `Allowed Files` không trùng lặp và `build_architecture_graph` trước khi phát lệnh Sóng 2.
