# Bàn giao sửa nút cửa sổ Tauri

- **Updated:** 2026-12-08 13:56:22 +07:00
- **Task:** `window-controls-and-workspace-layout` · Codex Direct Mode · HEAD `090a945` · `collab/harness-wip-2026-12-08`.
- **businessGraphSha256:** `5202eedc09ba1a8322e76d722c61ab2efa20c64cf250d539fade9bea25ff0829`.
- **Nguồn:** [Yêu cầu Owner](../owner-log/2026-12.md#ol-2026-12-08-c01--sua-nut-cua-so-va-don-gian-hoa-giao-dien-harness), [tiêu chí cửa sổ và panel của Chặng 3.1](../plans/2026-12-02-plan-phase3-stage-3-1-hybrid-desktop-and-delta-sse.md), [Orchestrator](https://orchestrator.inc/), [cách Orchestrator đặt nút cửa sổ](https://github.com/OrchestratorInc/agent-orchestrator/blob/3bb5062fc20b2333f6114b79158c98ac6b9982b0/frontend/src/renderer/components/WindowTitlebar.tsx).

## Current state (ghi đè mỗi mốc)

Cỡ nhỏ cho lỗi nút cửa sổ. Tauri 2.13.0 nhận IPC từ trang Node loopback như một origin từ xa. Capability cấp quyền lệnh `core:window`, còn frontend gọi lệnh Rust riêng và bỏ qua lỗi. Đã chuyển sang lệnh cửa sổ chuẩn cho cửa sổ hiện tại. Kiểm thử hợp đồng tái hiện bốn tên lệnh sai trước sửa và đạt sau sửa.

Owner làm rõ ba ảnh đầu là tham chiếu Orchestrator. Áp dụng bố cục gọn cho cửa sổ Tauri trong phạm vi chỉnh trình bày. Thanh tiêu đề giữ nút điều khiển cửa sổ và đưa chức năng phụ vào Tùy chọn. Sidebar dành chỗ cho dự án và phiên, đưa mục quản trị xuống dưới. Hạn mức thu gọn khi mở app. Bố cục web và điều hướng điện thoại dùng luồng hiện có. Thay đổi chỉ ở React, CSS và phương thức mở UI hiện tại. Giữ dữ liệu, quyền đã cấp và luồng phê duyệt. Kiểm giao diện qua Edge headless, phân biệt kiểm bố cục với trạng thái cửa sổ Windows.

### Files read in full (C80)

- `Tools/AgentHarness/frontend/src/services/tauri_window.ts`
- `Tools/AgentHarness/desktop/src-tauri/src/main.rs`
- `Tools/AgentHarness/desktop/src-tauri/capabilities/default.json`
- `Tools/AgentHarness/desktop/src-tauri/tauri.conf.json`

## Tiêu chí kiểm

| Mã | Điều kiện đạt | Phép kiểm |
|---|---|---|
| WIN-01 | Thu nhỏ, phóng to hoặc khôi phục, đóng và kéo gửi lệnh tương ứng đã cấp quyền. Trình duyệt thông thường mở giao diện mà không gọi IPC. | Test hợp đồng TypeScript, kiểm bản dựng và kiểm tương tác cửa sổ Windows khi có môi trường được phép. |
| UI-01 | Cửa sổ Tauri dành thanh bên cho dự án và phiên. Các nút phụ ở Tùy chọn, hạn mức thu gọn, cột điều khiển rỗng mở khi cần. | Bấm qua giao diện Edge headless với bridge desktop mô phỏng, trên backend Node và SQLite tạm. |

## Bằng chứng

- `WIN-01` ở mức API contract. 17/17 kiểm thử Desktop và cầu nối đạt. Ca mới hỏng trên bốn tên lệnh cũ, đạt khi gọi `plugin:window` với capability hiện có.
- `UI-01` ở mức DOM. Đăng nhập bằng form thật trên Edge headless. Kiểm Tùy chọn, chế độ Chat thu gọn, Cài đặt, quota, cột điều khiển và ba nút cửa sổ ở 960 × 640. Bản web thường vẫn hiển thị các chức năng cũ. Bridge Tauri trong ca DOM là mô phỏng.
- TypeScript, Vite, Cargo debug và đồ thị kiến trúc đều đạt. Scanner JavaScript có 0 blocker và 608 nợ cũ. Scanner secret 0/0.
- Hai ca Playwright web cũ chặn ở kiểm màu. `theme.css` trong WIP đã dùng `#0e0f11` trước lượt sửa, trong khi oracle đợi `#141c27`. Hai ca Portable chặn khi dựng guard vì thiếu MSVC 14.44 hoặc SDK 10.0.26100 mà packager yêu cầu.
- Trạng thái thu nhỏ, phóng to/khôi phục và đóng cửa sổ Windows chưa được kiểm bằng thao tác GUI. Ranh giới IDE-07 áp dụng trên máy Owner.

## Quyết định (chỉ ghi thêm)

- `OL-2026-12-08-C01` giao sửa nút cửa sổ và đơn giản hóa giao diện, ảnh đính kèm dùng làm tham chiếu bố cục.
- `OL-2026-12-08-C02` xác định ảnh 1–3 lấy Orchestrator làm tham chiếu và ảnh 4–5 là Harness hiện tại.
