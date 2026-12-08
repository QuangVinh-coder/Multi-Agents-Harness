# Hướng dẫn nghiệm thu giao diện Orchestrator ghép vào Multi-Agents-Harness

Tài liệu này giúp bạn tự mở bản desktop **Multi-Agents-Harness** vừa ghép component React, layout, style và icon từ **Orchestrator** (`3bb5062`), đối chiếu 3 màn hình **Board**, **Cài đặt**, **Usage** và kiểm tra các thao tác thật trên Windows.

---

## 1. Cách mở bằng một lệnh

Mở PowerShell tại `D:\Multi-Agents-Harness` và chạy:

```powershell
npm run desktop:run
```

Nếu ứng dụng hỏi mã đăng nhập cục bộ, chạy lệnh sau để copy sẵn PIN vào clipboard rồi dán (`Ctrl+V`):

```powershell
(Get-Content "$env:LOCALAPPDATA\AH\owner_local_secret.key" -Raw).Trim() | Set-Clipboard
```

---

## 2. Đối chiếu nhanh từng màn hình (Upstream Orchestrator vs Harness)

### Màn hình 1: Board Kanban (`Đang làm`, `Cần bạn`, `Đang duyệt`, `Sẵn sàng tích hợp`)
- **Component mang sang:** `SessionsBoardGridView`, `SessionCardView`, `WindowTitlebar` & cấu trúc Sidebar từ `packages/product-ui/src/SessionsBoardView.tsx`, `WindowTitlebar.tsx`, `Sidebar.tsx` (`3bb5062`).
- **Chỗ nối Harness:** Dữ liệu từ `WorkspaceTask`, `WorkspaceLane`, `workers` và `PendingApproval` (`/api/state`, `/api/remote/pending-approvals`, SSE `/api/events/stream`).
- **Lý do sai khác chủ đích:**
  - Dùng tên, `BrandMark` của **Multi-Agents-Harness** (không lấy wordmark/mascot Orchestrator).
  - Tiêu đề cột dùng tiếng Việt (`Đang làm`, `Cần bạn`, `Đang duyệt`, `Sẵn sàng tích hợp`).
  - Thẻ chỉ hiện số làn, nhánh Git, verdict kiểm định hoặc yêu cầu phê duyệt khi Harness có dữ liệu thật — không dựng số PR giả.

### Màn hình 2: Cài đặt (Settings 2 cột)
- **Component mang sang:** `SettingsSection`, `SettingsRow`, `SettingsSearch`, bố cục 2 cột `SettingsPane` kèm `.settings-grouped-rows` và `Switch` inset.
- **Chỗ nối Harness:**
  - `Giao diện`: đổi Dark/Light theme, thu gọn Sidebar/Control Center, bật Focus mode (lưu bền vững qua `F5`).
  - Bốn mục còn lại bọc thẳng các bảng chức năng thật của Harness: `Tài khoản và hạn mức` (giữ nguyên cơ chế xoay acc và WSL2), `Phân vai và model`, `Truy cập từ xa`, `Luật và công cụ`.
- **Lý do sai khác chủ đích:** Bỏ các phần cloud/team/Electron của Orchestrator, thay bằng phản hồi `"Đã lưu"` và phím `Escape` cho đúng Harness.

### Màn hình 3: Usage & Hạn mức (`Phiên & Phân bổ` và `Hạn mức 5h / 7d`)
- **Component mang sang:** `UsageBarChart`, `UsageLimits`, cấu trúc `UsageSpend` và `niceScale`.
- **Chỗ nối Harness:** Tab `Phiên & Phân bổ` lấy tổng phiên/làn/dự án/nhà cung cấp thật theo bộ lọc (`24h`, `7 ngày`, `30 ngày`, `90 ngày`, dự án, Codex/Antigravity). Tab `Hạn mức (5h / 7d)` hiển thị thanh phần trăm và mốc reset từ `/api/account-profiles`.
- **Lý do sai khác chủ đích:** Các ô chi phí (`$`), cache savings hoặc token billing chưa có dữ liệu CLI thật sẽ hiện rõ **"Chưa có số liệu"** thay vì bịa con số.

---

## 3. Các bước bấm kiểm tra trực tiếp

1. **Cửa sổ Windows Tauri (`1440×900` và thu nhỏ về `960×640`):**
   - Kéo thanh tiêu đề ở khoảng trống giữa.
   - Bấm lần lượt **Thu nhỏ**, **Phóng to / Khôi phục**, và thử tắt rồi mở lại bằng `npm run desktop:run`. *(Phần tương tác desktop native này bạn tự xác nhận giúp vì rule `IDE-07` không cho agent tự bấm chuột Win32 desktop).*
2. **Board Kanban & Phê duyệt:**
   - Chọn một dự án ở thanh bên trái → kiểm tra app tự mở màn **Board**.
   - Bấm vào một thẻ task → kiểm tra app mở đúng phiên **Chat** tương ứng; bấm **Board** quay lại và xem từ khóa lọc có còn giữ nguyên không.
   - Tạo/chọn một yêu cầu chờ duyệt ở cột **Cần bạn** → mở **Phê duyệt**, nhập mã `OL-...` và bấm **Duyệt** → xác nhận thẻ tự cập nhật khỏi **Cần bạn**.
3. **Cài đặt & Lưu bền vững:**
   - Bấm **Cài đặt** ở đáy sidebar → đổi **Chủ đề hiển thị** sang **Sáng (Light)** → kiểm tra thông báo **Đã lưu**, bấm `F5` hoặc mở lại app để chắc chắn giao diện vẫn giữ nguyên.
4. **Usage & Bộ lọc:**
   - Bấm **Usage** → đổi khoảng thời gian hoặc nhà cung cấp → kiểm tra tổng trên biểu đồ bằng tổng các phiên trong bảng phân bổ bên dưới.
