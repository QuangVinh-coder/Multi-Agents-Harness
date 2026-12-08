# Bàn giao Board Kanban multi-agent, Settings và Usage

- **Updated:** 2026-12-08 14:17 +07:00
- **Task:** `kanban-board-settings-and-usage` · Nhánh `collab/harness-wip-2026-12-08` · HEAD `090a945` (trên nền `OL-2026-12-08-C01..C03`).
- **businessGraphSha256:** `5202eedc09ba1a8322e76d722c61ab2efa20c64cf250d539fade9bea25ff0829` (`90 nodes / 262 edges / 36 businessNodes / 0 drift`).
- **Nguồn tham chiếu:** [`OrchestratorInc/agent-orchestrator`](https://github.com/OrchestratorInc/agent-orchestrator) commit `3bb5062fc20b2333f6114b79158c98ac6b9982b0` (License: `Apache-2.0`), `https://orchestrator.inc/`, `https://docs.orchestrator.inc/dashboard/`.

## 1. Tài liệu thiết kế & Plan

- Khảo sát: [`docs/research/2026-12-08-orchestrator-board-settings-usage/README.md`](../research/2026-12-08-orchestrator-board-settings-usage/README.md)
- Plan Gates 0–7: [`docs/plans/2026-12-08-plan-kanban-board-settings-and-usage.md`](../plans/2026-12-08-plan-kanban-board-settings-and-usage.md) · [`docs/plans/README.md`](../plans/README.md)
- Hướng dẫn nghiệm thu & wireframe: [`docs/owner_review/2026-12-08-huong-dan-nghiem-thu-board-settings-va-usage.md`](../owner_review/2026-12-08-huong-dan-nghiem-thu-board-settings-va-usage.md)

## 2. Kết quả kiểm chứng theo lớp (rạch ròi từng môi trường)

| Lớp kiểm chứng | Lệnh / Phép kiểm | Kết quả |
|---|---|---|
| **TypeScript & Frontend Build** | `npm run typecheck:frontend` + `npm run build:frontend` | **PASS** (`tsc --noEmit` exit 0; Vite build `152ms`, xuất `Tools/AgentHarness/frontend/dist/`, `0` production `node_modules` trong `Tools/AgentHarness/`). |
| **Tauri Rust Shell Build** | `npm run desktop:check` (`cargo check`) | **PASS** (exit 0, giữ nguyên `plugin:window|*` trong `tauri_window.ts` và `capabilities/default.json`). |
| **Đồ thị kiến trúc & Scanners** | `build_architecture_graph.mjs --check`, `scan_javascript_rules.mjs`, `scan_secrets.mjs` | **PASS**: `90 nodes / 262 edges / 0 drift`; JSCC `139` tệp `0 blocker / 19 advisory / 608 nợ cũ BR-026 (0 mới)`; Secrets `1497` tệp `0/0`. |
| **Test hợp đồng (`node:test`)** | `test_desktop_window_contract.mjs`, `test_phase3_desktop_contracts.mjs`, `test_phase3_frontend_distribution.mjs`, `test_phase3_board_and_usage_contracts.mjs` | **24/24 PASS** (`0` fail, `0` skip). |
| **Edge Headless Browser DOM (loopback)** | Playwright `msedge` trên `createHarnessServer` thật (0 mock backend) | **PASS** (`ok: true`, `0 pageErrors`): tạo bản nháp -> xuất hiện ở `Cần bạn` -> lọc -> mở Chat -> quay lại Board giữ filter -> Xác nhận bản nháp -> chuyển sang `Đang làm` -> Settings đổi Light + F5 giữ nguyên -> Usage khớp `totalSessions = chartTotal = 1` và `"Chưa có số liệu"` -> responsive `960×640` & `390×844`. |
| **Windows Native Window Controls** | Thu nhỏ / Phóng to-Khôi phục / Đóng / Kéo trên cửa sổ Tauri thật | **UAT_PENDING · OWNER-ONLY** (tuân thủ `IDE-07` không tự điều khiển GUI desktop trên máy Owner; đã khóa hợp đồng `plugin:window|*` qua `test_desktop_window_contract.mjs` và `cargo check`). |
