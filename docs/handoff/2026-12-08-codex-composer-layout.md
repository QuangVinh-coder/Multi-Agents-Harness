# Bàn giao chỉnh ô chat và khôi phục Windows guard

- **Updated:** 2026-12-08 16:36:21 +07:00
- **Nguồn:** `OL-2026-12-08-C07..C08` · nhánh `testing/orchestrator-ui-preview-2026-12-08` · HEAD `9e9f2c6` · Direct Mode.
- **Context Manifest:** `businessGraphSha256 = 14c27d1b4bf0f6aea448059624b4469e32712e14a724123e58b74a1f06717e85`.

## Current state

Sửa nhỏ trong `chat_composer.tsx` và `desktop.css`. Đưa cấu hình lượt chat lên trên, ô nhập và tác vụ nhập tin xuống dưới. Dùng glyph Codex hình terminal từ Orchestrator, biểu tượng Lucide cho hành động và nhãn ngắn khi hồ sơ chưa có tên. Các hàm gửi tin, xác thực, ghi cấu hình, lịch sử phím và kiểm model dùng hợp đồng hiện có.

Máy có Codex, WSL và SDK `10.0.26100.0`. Guard bị thiếu. Script build mặc định chỉ dò MSVC `14.44` trong Visual Studio 2022. VS Build Tools 18 trên máy có MSVC `14.51.36231`. Đã biên dịch guard cục bộ từ đúng tệp C và các cờ compiler hiện hành. Tệp exe được Git bỏ qua. Máy chủ do app hiện tại mở trên cổng `4790` còn giữ bảng tài sản cũ, nên cần đóng app rồi chạy `npm run desktop:run` để nạp giao diện mới.

### Files read in full (C80)

- `Tools/AgentHarness/frontend/src/chat/chat_composer.tsx`.
- `desktop.css` chỉ đọc vùng trình bày composer, mobile và các lớp bố cục liên quan.

## Bằng chứng

- Edge headless trên backend Node và SQLite cô lập ở `1440×900`, `960×640`, `390×844`: toolbar nằm trên ô nhập, nút Gửi ở dưới và trong viewport. Đã kiểm glyph Codex, nhãn acc ngắn, đổi chế độ và quyền, `Shift+Enter`, đính kèm và bỏ ảnh. `0` lỗi trang. Hồ sơ thử không có token provider.
- TypeScript, Vite và 18/18 ca hợp đồng Desktop/Tauri đạt. Scanner JavaScript có `0` blocker. Đồ thị `117` nút, `362` cạnh và `0` lệch.
- Bộ chạy native thật đọc và thu đủ đầu ra của `codex --version` (`codex-cli 0.174.0-alpha.17`, exit 0) qua guard mới. `npm run build:guard` nhận guard. SHA-256 exe `F4DDBE8B56FE107C888C5723C3E9F540B61BB409DE3C768926CEAB611EBA2C8F`. Chưa gửi lượt chat tới provider thật.
