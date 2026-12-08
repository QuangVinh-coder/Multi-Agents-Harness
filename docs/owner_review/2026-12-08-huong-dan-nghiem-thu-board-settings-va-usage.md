# Hướng dẫn nghiệm thu Board Kanban, Settings và Usage (Multi-Agents-Harness)

Tài liệu tóm tắt bố cục mới trên giao diện desktop Tauri / trình duyệt và **5 thao tác nghiệm thu** dành cho Owner.

---

## 1. Wireframe các màn hình mới

### Board Kanban 4 cột
```text
+----------------------------------------------------------------------------------+
| [Sidebar] | Board · Multi-Agents-Harness      [Lọc task...] [Phê duyệt (N)] [+Task]
| Board     |----------------------------------------------------------------------|
| Chat      | [Đang làm]     | [Cần bạn]        | [Đang duyệt]   | [Sẵn sàng gộp] |
| Usage     | +------------+ | +--------------+ | +------------+ | +------------+ |
|           | | Ten task A | | | Ten task B   | | | Ten task C | | | Ten task D | |
| Dự án     | | 2 làn      | | | Cho phe duyet| | | QA_REVIEW  | | | CTO_APPROVED|
| Phiên     | +------------+ | +--------------+ | +------------+ | +------------+ |
|           |----------------------------------------------------------------------|
| [Cài đặt] | Sơ đồ quan hệ · Ten task B  ->  [EXECUTOR: RUNNING] [TESTER: ...]    |
+----------------------------------------------------------------------------------+
```
- **Bấm một thẻ:** Mở thẳng phiên chat của task đó và hiển thị làn/diff/phê duyệt trong Control Center.
- **Quay lại `Board`:** Giữ nguyên ô lọc và vị trí cuộn trước đó.
- **Mobile `390×844`:** Hiển thị thanh tab 4 cột ở đầu Board để chuyển từng cột gọn gàng.

### Settings tập trung (2 cột)
```text
+----------------------------------------------------------------------------------+
| Cài đặt                                                                   [Đóng] |
|------------------------+---------------------------------------------------------|
| > Giao diện            | Chế độ màu sắc: [Tối (Dark)]  [Sáng (Light)]            |
|   Tài khoản & hạn mức  | Bố cục khung làm việc:                                  |
|   Phân vai & model     |  [x] Hiển thị panel Control Center bên phải             |
|   Truy cập từ xa       |  [x] Hiển thị thanh bên Dự án và Phiên                  |
|   Luật và công cụ      | (Tự động lưu và giữ nguyên sau F5)                      |
+----------------------------------------------------------------------------------+
```

### Usage & Hạn mức (dữ liệu thật)
```text
+----------------------------------------------------------------------------------+
| Usage & Hạn mức                 [7 ngày qua v] [Tất cả dự án v] [Tất cả CLI v]   |
|----------------------------------------------------------------------------------|
| [Phiên: N]      [Làn: M]      [Token: Chưa có số liệu]    [Chi phí: Chưa có...]  |
|----------------------------------------------------------------------------------|
| Phiên hoạt động theo ngày (Biểu đồ cột chồng SVG - tổng khớp thẻ Phiên ở trên)   |
|----------------------------------------------------------------------------------|
| Hạn mức tài khoản (5h / 7d + mốc hồi + đo lúc) | Phân bổ theo dự án (% tỷ trọng) |
+----------------------------------------------------------------------------------+
```

---

## 2. Năm thao tác nghiệm thu nhanh

1. **Mở app desktop Tauri:** Chạy `npm run desktop:run`, kéo thanh tiêu đề và thử 3 nút `Thu nhỏ / Phóng to-Khôi phục / Đóng` ở góc phải trên.
2. **Kiểm tra Board Kanban:** Bấm `Board` ở thanh bên trái -> thấy 4 cột (`Đang làm`, `Cần bạn`, `Đang duyệt`, `Sẵn sàng tích hợp`) -> gõ lọc hoặc bấm một thẻ để mở phiên chat, rồi bấm lại `Board` để xác nhận giữ bộ lọc.
3. **Kiểm tra phê duyệt trên Board:** Nếu có yêu cầu ở cột `Cần bạn`, bấm `Phê duyệt` -> duyệt hoặc xác nhận bản nháp -> quay lại `Board` thấy thẻ tự động cập nhật cột.
4. **Kiểm tra Cài đặt & F5:** Bấm `Cài đặt` ở đáy thanh bên trái -> chuyển mục `Giao diện` sang `Sáng (Light)` (hoặc bật/tắt Control Center) -> bấm `F5` tải lại -> xác nhận giao diện giữ nguyên thiết lập vừa chọn.
5. **Kiểm tra Usage & Bộ lọc:** Bấm `Usage` ở thanh bên trái -> đổi bộ lọc `7 ngày qua / 30 ngày qua / Tất cả` hoặc lọc dự án/nhà cung cấp -> kiểm tra tổng số phiên trên biểu đồ khớp với thẻ `Phiên trong khoảng lọc` và các mục chưa có nguồn billing hiển thị trung thực `"Chưa có số liệu"`.
