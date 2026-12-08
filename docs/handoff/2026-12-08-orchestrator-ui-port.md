# Handoff — Ghép giao diện React gốc của Orchestrator vào Multi-Agents-Harness

- **Ngày:** 2026-12-08 (`OL-2026-12-08-C05..C06`)
- **Kho đích:** `D:\Multi-Agents-Harness` · nhánh `collab/harness-wip-2026-12-08` · nền HEAD `090a945fead4458602deb6fac6a09b7806af3517` (chưa `git commit` / chưa `git push`).
- **Kho tham chiếu (read-only):** `D:\Harness-Orchestrator-Lab` · commit `3bb5062fc20b2333f6114b79158c98ac6b9982b0` (`Apache-2.0`).
- **Context Manifest:** `businessGraphSha256 = 5202eedc09ba1a8322e76d722c61ab2efa20c64cf250d539fade9bea25ff0829` (`117 nodes / 363 edges / 36 businessNodes / 0 drift`).

---

## 1. Lệnh mở bản tích hợp duy nhất

```powershell
cd D:\Multi-Agents-Harness
npm run desktop:run
```

Nếu app yêu cầu Key đăng nhập cục bộ, copy sẵn vào clipboard:

```powershell
(Get-Content "$env:LOCALAPPDATA\AH\owner_local_secret.key" -Raw).Trim() | Set-Clipboard
```

---

## 2. Ma trận thành phần đã ghép từ Orchestrator → Harness

| Màn hình / Khối | Component & style gốc (`D:\Harness-Orchestrator-Lab` @ `3bb5062`) | Đích tại `D:\Multi-Agents-Harness` | Nối dữ liệu & thay đổi đã thực hiện |
|---|---|---|---|
| **Tokens, CSS, Icons, Primitives** | `tokens.css`, `renderer/styles.css`, `button.css`, `switch.css`, `components/icons/editorial.tsx`, `packages/product-ui/src/icons.tsx`, `NavRowHighlight.tsx`, `ui/{button,switch,input,tooltip}.tsx` | `src/styles/{orchestrator_tokens.css,orchestrator_theme.css,button.css,switch.css}`, `src/orchestrator/{icons/*,ui/*}`, `LICENSE-APACHE-2.0.txt`, `THIRD_PARTY_LICENSES.md` | Nạp `@tailwindcss/vite`, `tailwindcss`, `tw-animate-css`, `clsx`, `tailwind-merge`, `class-variance-authority`, `radix-ui`, `lucide-react` vào root `devDependencies` (Portable vẫn **0 `node_modules`**). Chuẩn hóa tên theo `BR-026`, thay `-webkit-app-region` bằng Tauri drag, giữ giấy phép Apache-2.0 §4(b) & MIT. |
| **Lane 1 — Shell, Sidebar, Titlebar** | `WindowTitlebar.tsx`, `Sidebar.tsx` (cấu trúc Dự án/Phiên, ghim Cài đặt ở đáy, `NavRowHighlight`) | `src/orchestrator/shell/{window_titlebar,sidebar_primitives,desktop_separator,workspace_layout_helpers,workspace_main_content,workspace_titlebar_actions}.*`, `src/application/{desktop_workspace,project_sidebar}.tsx`, `src/services/tauri_window.ts`, `src/styles/{theme,desktop}.css` | Nối `HarnessPlatformBridge` tới `plugin:window|*` (`minimize`, `toggle_maximize`, `close`, `start_dragging`) + `openExternalUrl`; tách phóng to cửa sổ khỏi Focus mode; giữ `BrandMark` Harness; mặc định mở `Board` khi vào dự án. |
| **Lane 2 — Board Kanban & TaskDetail** | `packages/product-ui/src/SessionsBoardView.tsx`, `session-presentation.ts` | `src/orchestrator/board/{sessions_board_view,session_card_view,board_card_parts,board_presentation,board_styles}.*`, `src/panels/{kanban_board,kanban_board_model,kanban_task_detail}.*` | Tách nhỏ `< 800` dòng; map `WorkspaceTask` + `WorkspaceLane` + `PendingApproval` + `worker` sang 4 cột `Đang làm`, `Cần bạn`, `Đang duyệt`, `Sẵn sàng tích hợp` (ưu tiên `Cần bạn > Sẵn sàng tích hợp > Đang duyệt > Đang làm`); chỉ hiện branch/làn/kiểm định thật; click thẻ mở chat; giữ bộ lọc và vị trí cuộn; kèm panel `KanbanTaskDetail`. |
| **Lane 3 — Cài đặt (Settings)** | `SettingsSection.tsx`, `SettingsRow.tsx`, `SettingsSearch.tsx`, `SettingsDialog.tsx` (rail + body) | `src/orchestrator/settings/{settings_primitives,settings_search,settings_pane}.*`, `src/panels/{settings_panel,settings/settings_helpers}.*` | Giữ danh mục bên trái + grouped card rows bên phải + tìm kiếm + trạng thái `"Đã lưu"` + phím `Escape`; nối trực tiếp `Giao diện` (Sáng/Tối, thu gọn panel, Focus mode) và bọc `AccountsAndUsage`, `RoleRoutingMatrix`, `RemoteAccess`, `WorkspaceTools` trên API thật của Harness. |
| **Lane 4 — Usage & Biểu đồ** | `UsageView.tsx`, `UsageSpend.tsx`, `UsageChart.tsx` (`UsageBarChart`), `UsageLimits.tsx`, `usage-report.ts` (`niceScale`) | `src/orchestrator/usage/{usage_scale,usage_bar_chart,usage_limits_view,usage_spend_view}.*`, `src/panels/{usage_metrics,usage_dashboard}.*` | Nối số liệu thật từ `tasks`, `lanes`, `profiles` (`5h`/`7d` windows, bộ lọc `1d/7d/30d/90d/all`, dự án, nhà cung cấp); hiển thị trung thực `"Chưa có số liệu"` cho chi phí/token billing/tiết kiệm cache chưa có nguồn thật; sửa đệm `<select>` không bị cắt chữ. |

---

## 3. Bằng chứng đã chạy sau bản sửa cuối

- **Typecheck & Build tĩnh:** `npm run typecheck:frontend` (`exit 0`), `npm run build:frontend` (`2383 modules transformed`, `0` runtime `node_modules` trong `Tools/AgentHarness/`).
- **Shell Tauri (Rust):** `npm run desktop:check` (`cargo check`, `exit 0`).
- **Đồ thị kiến trúc & Scanners:** `node Tools/AIControlPlane/build_architecture_graph.mjs --check` (`117 nodes / 363 edges / 0 drift`), `npm run scan:js` (`169` tệp · `0` blocker · `608` nợ cũ `BR-026`), `npm run scan:secrets` (`0/0`).
- **Kiểm thử tự động (`node --test`):** `35/35` ca PASS trên 7 suite (cửa sổ Tauri, Kanban + TaskDetail, Settings, Usage, Chat/Desktop contracts, Architecture graph).
- **Playwright Headless Microsoft Edge trên `server.mjs` thật (`1440×900`, `960×640`, `390×844`):**
  - `ok: true`, `4` cột Orchestrator Kanban, bấm thẻ mở Chat rồi quay lại Board giữ bộ lọc, thao tác **Duyệt** thật trong UI cập nhật cột `Cần bạn` (`1 -> 0`), đổi Sáng/Tối trong Settings lưu bền vững qua `F5`, Usage hiển thị biểu đồ ngày khớp tổng phiên và giữ `"Chưa có số liệu"` cho chỉ số chưa có căn cứ (`0` pageerror, `0` console error).
- **Giới hạn môi trường (`IDE-07`):** Thao tác kéo titlebar và bấm Thu nhỏ / Phóng to / Đóng cửa sổ Win32 native trong tiến trình `tauri` thật dành cho Owner kiểm trực tiếp bằng `npm run desktop:run` (Headless Edge chỉ xác minh được việc gọi bridge `plugin:window|*` và render nút điều khiển).
