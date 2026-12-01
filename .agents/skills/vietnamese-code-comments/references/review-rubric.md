# Rubric Review Comment — Đúng trước, Tự nhiên sau

Dùng khi review chú thích JavaScript do Harness sở hữu, gồm mã chạy, công cụ và test thuộc phạm vi giao. Với yêu cầu chuẩn hóa cả tệp hoặc toàn cây, đối chiếu mọi tệp đã kê, kể cả tệp không có diff ở revision đang rà.

## Tiêu chí kiểm tra theo thứ tự ưu tiên

1. **Đúng thực tế (Bắt buộc):** Comment khớp 100% với thân hàm và caller. Không hứa `atomic`, `rollback`, `idempotent`, `thread-safe` nếu code không có cơ chế chứng minh.
2. **Đủ vị trí và hợp đồng (Bắt buộc):** Kiểm đầu từng hàm, trước từng vòng lặp và ngay tại các bước kiểm đầu vào, trả về sớm, phân loại lỗi, dựng kết quả, dọn tài nguyên. Đối chiếu tham số, đơn vị, giá trị mặc định và tác dụng phụ theo VCS-02.
3. **Người mới lần theo được (VCS-06/10):** Tìm ví dụ cạnh khái niệm khó hình dung. Đọc chú thích để biết lệnh nào đang chạy, điều kiện nào xảy ra, ai báo sự kiện và hàm nào xử lý. Dùng tên chức năng chung khi mô tả mục đích.
4. **Biên tập hai lượt (`humanizer`):** Soạn tiếng Anh, biên tập, dịch tiếng Việt rồi biên tập lại. Rà cách xuống dòng và vị trí của cụm bổ nghĩa. Bản cuối đọc tự nhiên và khớp với tên, số, ví dụ và nghiệp vụ đã kiểm.
5. **Tên và giá trị đúng chuẩn (Bắt buộc):** Tên và giá trị do Harness đặt dùng từ đầy đủ. Tệp cùng nhóm có quy ước đặt tên nhất quán. Mã bên ngoài như `EBUSY` giữ đúng giá trị và có giải thích tiếng Việt ở nơi dùng.
6. **Khai báo theo luồng đọc (JSCC-12):** Biến đã được khai báo khi người đọc gặp chỗ dùng. Với hai hàm cùng phạm vi tham chiếu lẫn nhau, lần theo sự kiện đến hàm chốt và kiểm thứ tự gọi thực tế.
7. **An toàn phạm vi (`TW-10`):** Task chuẩn hóa comment giữ nguyên logic thực thi, chỉ thị công cụ và giấy phép. Với refactor, kiểm điểm vào, hợp đồng bên gọi và các ca hồi quy liên quan.

### Bảng dùng khi ký nghiệm thu

| Tệp và revision | Số hàm đã rà trên tổng số | Đầu hàm còn thiếu hoặc sai | Vòng lặp | Khai báo và nhánh nghiệp vụ | Kết luận |
|---|---|---|---|---|---|
| `harness_supervisor.mjs` tại revision ứng viên | 24/24, gồm hàm khởi tạo, hàm lồng, hàm gán cho biến và phương thức trả về | Ví dụ `evaluatePool` thiếu hợp đồng đầu vào, cách xếp tài khoản và kết quả khi không tìm được tài khoản | Ghi kết quả riêng của từng vòng lặp | Ghi vị trí kiểm ngưỡng quota, giữ quyền và hẹn giờ thức | Còn thiếu nếu bất kỳ mục bắt buộc nào trong phạm vi chưa được giải quyết |

Mỗi hàng phải cho người đọc biết tệp đã được rà ở phạm vi nào. Ghi `tệp:dòng` cho mục thiếu hoặc sai. Một kết quả chỉ rà vòng lặp vẫn có thể đạt phạm vi làn. Khi task giao chuẩn hóa cả tệp, phải có bằng chứng đầu hàm và các phần còn lại trước khi ký đạt cho cả task.
