# Kiểm định độc lập 2B · Vòng 1

Ứng viên `def4403cf8aa57999d859a5f34d53176b60e8b6b60920a59ffad5d1d43431b53`.

Lượt Sol High Fast qua CLI chạm hạn mức trước khi báo kết quả. Một lượt đọc độc lập bằng Sol High tiếp tục qua công cụ không có tùy chọn Fast. Agent đọc đúng revision, đối chiếu 45/45 tệp trong Portable và 9/9 tệp phạm vi nhánh. Báo cáo này ghi nhận kết quả của lượt đó để sửa hai điểm bắt buộc. Chữ ký Company vẫn chờ lượt S4 theo cấu hình đã duyệt.

| Điểm | Kết quả độc lập |
| --- | --- |
| F-01 · Bộ kiểm Ca 21b | Mở. Tệp kiểm thử của ứng viên chỉ có ca `/status`. Plan yêu cầu cả luồng stream, Markdown, sao chép, Hủy, F5, ảnh, `@file`, Diff và Hoàn tác. |
| F-02 · Báo kết quả Rewind | Mở. Mở xem trước, sửa tệp thử rồi xác nhận khôi phục. API giữ từng byte đã sửa và trả `SKIPPED_OWNER_MODIFIED`. Khung chat không hiển thị tên tệp được giữ. |
| AC-M4-09 · Hai dự án | Đạt trên Portable với hồ sơ riêng cho B khi Company vẫn giữ A. Hai dự án chạy đồng thời, Hủy riêng và trả đúng lịch sử khi chuyển dự án. |
| Hủy và stream | Windows Job xác nhận dừng và thoát sau 39 ms. Thời gian từ đầu ra CLI thử tới SSE cao nhất 2 ms trong năm mẫu. Khung chat thấy `STOPPED` sau 3,67 giây. Tối ưu khâu xác nhận đang được giữ riêng ở giai đoạn cuối M4.1. |
| Kiểm bổ sung trên Portable | Markdown và sao chép văn bản an toàn. PNG giữ nguyên byte sau F5. Diff hiện đúng dòng thêm/xóa. Hoàn tác khôi phục tệp đủ điều kiện và giữ tệp Owner sửa. Các ca dùng dữ liệu và tiến trình thử cục bộ. |

Kết luận lượt kiểm độc lập `QA_FAIL` trên revision nêu trên. Giữ F-01 và F-02 để kiểm lại theo phần mã thay đổi.
