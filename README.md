# Multi-Agents-Harness (Agent Harness v3)

Ứng dụng **Multi-Agent Orchestration Harness** chạy trên **Node.js 24** (`0` external `node_modules`) có giao diện **Chat-First** trên PC lẫn điện thoại (PWA qua Tailscale/LAN + mã QR), quản lý đa dự án (**Unity / Node / Python / Native** · **Plastic SCM / Git / Plain**), điều phối nhiều CLI AI (**OpenAI Codex CLI**, **Google Antigravity (Gemini 4)**, **Anthropic Claude Code** và Custom CLI), theo dõi quota sống **`5h`/`7d`** + **`⚡ Fast 1.5x`**, cô lập workspace an toàn và đóng gói **Windows Portable**.

---

## Tính năng đã hoàn thiện & nghiệm thu (v3 + Đợt 1 UX)

- **Lõi an toàn đa máy (M3.1):** định vị `HARNESS_DATA_DIR` 4 tầng (mặc định `%LOCALAPPDATA%\AH`, cấm `%TEMP%` bản production), Single-Instance Lock + cổng động `4790..4799`, cô lập workspace ngoài cây dự án, đồng bộ 3 chiều `B/L/M` + WAL `Rollback Journal` bảo toàn sửa tay của Owner (`SKIPPED_OWNER_MODIFIED`), lọc bí mật `Secret Deny-List`.
- **Điều phối đa-agent & Quota thật (M3.2):** `model-policy.json`, live usage probes (`codex.exe app-server`, `agy --print /usage`), `ProfileBroker`, `WorkerSupervisor`, `SteeringRouter` (`NEXT_STEP` / `SCOPE_CONFLICT`), SSE `/api/events/stream`, `StorageJanitor`, `StartupDoctor`, `⚡ Fast 1.5x`.
- **Đa Stack & Giao diện Chat-First (M3.3):** hỗ trợ Unity (`.meta`/GUID integrity guard + `Library` vật lý riêng), Python (`.venv` riêng), Native (CMake/Cargo), đa VCS (Plastic/Git/Plain); giao diện Chat-First tối giản, chọn độc lập `Mode` / `Model` / `Effort` / `⚡ Fast`.
- **8 hạng mục UX thực chiến (Đợt 1 UX M3.3):**
  1. Nút **Chọn thư mục trên Windows...** (`FolderBrowserDialog` bất đồng bộ, `shell: false`) trong `+ Open Project` và `+ Add account`.
  2. **Remote điện thoại 0 APK:** công tắc Remote Access (mặc định TẮT khóa `127.0.0.1`; bật lên hiện URL + **mã QR SVG thuần** + hướng dẫn 3 bước Chrome/Safari PWA, khóa allowlist Tailscale `100.64.0.0/10` & LAN nội bộ + Bearer Owner) + `SmartKeepAwake` + `agy remote-control` + `🎙 Nói tiếng Việt`.
  3. **Trang tổng quan `Accounts & Usage`** gom rõ theo từng Agent (`Codex` / `Antigravity` / `Claude`), thanh `5h`/`7d` trung thực, nút Làm mới tất cả (`?refresh=1`), mở khóa `+ Add account` toàn cục + tự tạo `<dataDir>/profiles/`.
  4. **Merge Rules & Skills không ghi đè** giữa `Harness Global Core` và `Project-Local` (100% chỉ đọc, giữ cả 2 bản khi trùng tên với nhãn `Trùng tên · Đã gộp cả 2`).
  5. Thanh kéo giãn sát mép viền trên khung `.composer` (`resize: none` + auto-grow) và mục **`Lịch sử đoạn chat`** tách riêng trên Sidebar trái (tìm kiếm, khôi phục nhiều lượt sau F5, xóa an toàn).

---

## Khởi chạy nhanh (Node.js 24+)

```powershell
# Chạy trực tiếp từ mã nguồn và mở trình duyệt
$env:HARNESS_OPEN_BROWSER = "1"
node Tools/AgentHarness/src/server.mjs

# Đóng gói bản Windows Portable (FINAL_RELEASE)
node Tools/AgentHarness/scripts/package_windows.mjs --out-dir "D:\Apps\AgentHarness" --stage FINAL_RELEASE

# Chạy toàn bộ 83 ca kiểm thử tự động + Clean-Room Smoke Test
npm run test:all
```

Xem hướng dẫn chi tiết tại [`Tools/AgentHarness/HUONG_DAN_SU_DUNG.md`](Tools/AgentHarness/HUONG_DAN_SU_DUNG.md).

---

## Lộ trình tiếp theo (đã lập Plan `DRAFT`)

- **Đợt 2 (`M4.1`):** Live Chat CLI Streaming + Markdown/Code/Copy/Stop + Lưu hội thoại SQLite `v25` + Dán ảnh `Ctrl+V` / `@file` / `/slash` + Diff Viewer xanh/đỏ & Rollback 1 chạm.
- **Đợt 3 (`M4.2`):** Live Worker Log Drawer (che secret) + Cây thư mục & Pending Changes chỉ đọc + Context Meter/Auto-Compact + UI MCP theo dự án & Custom CLI + Biểu đồ Usage SVG + Command Approval Modal + đóng `RK-032`.

Chi tiết: [`docs/CONTEXT_CONTINUITY.md`](docs/CONTEXT_CONTINUITY.md) · [`docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md`](docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md) · [`docs/owner_review/2026-11-27-plan-harness-m4-dot2-dot3.md`](docs/owner_review/2026-11-27-plan-harness-m4-dot2-dot3.md).
