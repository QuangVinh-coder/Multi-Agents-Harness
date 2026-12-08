# Ghi nguồn & Giấy phép Thành phần Bên thứ ba (Third-Party Notices)

Giao diện `Tools/AgentHarness/frontend/src/orchestrator/` tái sử dụng và chuyển thể có sửa đổi một số thành phần giao diện, token màu/kích thước, cấu trúc CSS và biểu tượng từ dự án nguồn mở **agent-orchestrator** (`https://github.com/OrchestratorInc/agent-orchestrator`), theo giấy phép **Apache License, Version 2.0** (Copyright 2026 Untrivial; tệp `package.json` con ghi MIT, áp dụng điều khoản chặt hơn của `LICENSE` gốc tại repository nguồn).

- **Commit upstream tham chiếu:** `3bb5062fc20b2333f6114b79158c98ac6b9982b0`
- **Các thay đổi đã thực hiện khi chuyển sang Multi-Agents-Harness (Apache-2.0 §4(b)):**
  1. Gỡ bỏ toàn bộ tích hợp Electron IPC (`window.ao` / `aoBridge`), OpenAPI client của Go daemon (`apiClient`), TanStack Router (`@tanstack/react-router`), TanStack Query (`@tanstack/react-query`), Zustand stores và `react-i18next`; thay bằng `HarnessDataAdapter` và `HarnessPlatformBridge` (`plugin:window|*` Tauri v2).
  2. Tách nhỏ tệp vượt quá 800 dòng và chuẩn hóa tên định danh theo quy chuẩn đặt tên đầy đủ không viết tắt (`BR-026`) của Multi-Agents-Harness.
  3. Loại bỏ hoàn toàn nhãn hiệu thương mại, mascot (`AOMascot`, `ruto.svg`) và biểu tượng hãng bên thứ ba; giữ nguyên tên gọi và nhận diện của **Multi-Agents-Harness / Agent Harness**.

## Thành phần nguồn gốc nhúng kèm giấy phép riêng

- **Myna UI Icons** (`icons/board_icons.tsx` — chuyển thể từ `packages/product-ui/src/icons.tsx`): **MIT License** (`@mynaui/icons-react`).
- **daisyUI button / switch styles** (`styles/button.css`, `styles/switch.css` — chuyển thể từ `frontend/src/renderer/components/ui/button.css`, `switch.css`): **MIT License**.
- **Lucide Icons** (`lucide-react`): **ISC License**.
- **Biểu tượng hình terminal cho lựa chọn Codex** (`src/chat/chat_composer.tsx`): chuyển từ `frontend/src/renderer/components/icons.tsx` của agent-orchestrator ở commit trên, theo **Apache-2.0**.
- **Radix UI Primitives** (`radix-ui`, `@radix-ui/react-slot`): **MIT License**.
- **Tailwind CSS v4 / tw-animate-css / clsx / tailwind-merge / class-variance-authority**: **MIT / Apache-2.0 License**.

Toàn văn Apache License 2.0 xem tại: http://www.apache.org/licenses/LICENSE-2.0 (hoặc tệp `LICENSE` tại bản clone upstream `3bb5062fc20b2333f6114b79158c98ac6b9982b0`).
