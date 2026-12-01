# Gate 7 X15 — Hệ thống tệp, workspace và hoàn tác

Lượt rà độc lập chỉ đọc do Codex `gpt-6.2-sol` High thực hiện theo `OL-2026-11-28-X15`. `read_only_verified: true`. Thiết kế các làn 2–4 đạt Gate 7 với các điều kiện dưới đây.

| Làn | Điều kiện |
|---|---|
| 2 | Giữ tên export và mã lỗi. Giữ hình dạng kết quả khi tệp thiếu, không đọc được hoặc trùng tên. Kiểm `allowFile` trước khi đọc byte, guard trước mỗi lần thử ghi, `fsync`, kiểm và dọn theo định danh. Alias phải trỏ cùng một bản triển khai để dùng chung trạng thái giữ chỗ khi đổi tên hoa/thường. |
| 3 | Giữ thứ tự chọn thư mục dữ liệu, kiểm đường dẫn khai báo lẫn đích vật lý, ngưỡng dung lượng ổ hệ thống, project hash, đường dẫn workspace, manifest v1 và trường hợp manifest v1 thiếu stack. Giữ thứ tự xác định stack và bộ lọc tệp. |
| 4 | Giữ định dạng WAL v1, preimage, hiện vật xung đột B/L/M, thứ tự ghi, chế độ hoàn tác và nội dung Owner sửa. Tạo journal dở bằng baseline, đọc và hoàn tác bằng ứng viên. Giữ RK-032 tại M4.2. |

Ba tập ghi không chồng lấn. Làn 3 và 4 vẫn gọi hợp đồng cũ của làn 2. Kiểm từng ứng viên riêng và kiểm thêm cây ghép theo thứ tự 2 → 3 → 4. Nếu đổi tên tệp, kiểm tên cũ và mới xuất cùng một bản triển khai, gồm phép nhập từ gói Portable.

Baseline Windows Node 24.14.0 đạt 12/12 phép kiểm được reviewer chạy. Còn phải chạy các ca đổi tên và khôi phục WAL mở rộng trên ứng viên. Bằng chứng làn 4 ở mức API và fixture. Không suy từ test thư viện ra luồng tích hợp trong sản phẩm.
