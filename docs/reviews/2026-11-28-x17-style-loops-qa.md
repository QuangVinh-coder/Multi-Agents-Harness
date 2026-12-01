# Kiểm định độc lập X17 về chú thích vòng lặp

S4 dùng GPT-6.2 Sol High và kiểm độc lập với dòng tác giả trong manifest. Baseline `style-final`, ứng viên `loops-final`. Revision Company `854f2e6fa066d0a02da8b1dbe2a4def1daedf91b95f2a79dc952aa55162e680c`. [Manifest revision](style-loops-revision.json)

## Bằng chứng S4

- Đối chiếu đường dẫn và byte của 31 tệp JavaScript sản phẩm. Tập thay đổi khớp đúng 19 tệp đã đăng ký. Tất cả SHA-256 khớp manifest.
- So sánh token gốc, gồm nội dung chuỗi, và AST đã bỏ vị trí. Có 18 tệp chỉ đổi chú thích. Engine chỉ đổi bốn nhóm tên nội bộ `msg` thành `message`, `res` thành `result`, `ctx` thành `projectContext` và `cb` thành `circuitBreaker`. Thuộc tính viết tắt giữ khóa `circuitBreaker`, cùng thứ tự và giá trị. Các câu lệnh, khóa dữ liệu và thứ tự xử lý còn lại khớp baseline.
- Đếm trực tiếp qua AST. Có 193 vòng lặp dạng câu lệnh với chú thích liền trước, gồm 35 trong engine. Chú thích QR mô tả cặp cột và cột 6 nằm sau hai dòng khởi tạo, liền trước vòng lặp. Token luồng tạo QR khớp baseline.
- Đã đóng ba phát hiện của lượt xem trước engine. Khi task thiếu đường dẫn, logic tìm lane con đầu tiên có đường dẫn. Khi task trỏ gốc, logic tìm lane trỏ thư mục khác. Timeline ghép SQLite với dữ liệu archive đã đọc để dựng phản hồi và giữ rowid trước khi sắp thứ tự. Company receipt dùng CTO khi đầu vào thiếu vai trò.
- Đối chiếu chú thích mới ở các luồng HTTP giới hạn 1 MiB, QR, replay SSE, xác minh claim và lease, Merkle, xử lý quota, SQLite và archive với các điều kiện ngay sau chú thích. Không phát hiện sai lệch nghiệp vụ cần chặn.

## Bằng chứng Host đã đối chiếu

| Phép kiểm | Kết quả |
|---|---|
| Engine trước khi chỉnh ba chú thích | M3.2 33/33 và E2E ngoại tuyến 11/11, không skip. [Log engine](engine-style-offline.log) |
| Ứng viên hoàn chỉnh | Scanner, UX API và CDP headless 38/38, không skip. [Log UI](loops-verified-ui.log) |
| Ứng viên hoàn chỉnh | M3.2 và Stacks 50/50, không skip. [Log core](loops-verified-core.log) |
| Ứng viên hoàn chỉnh | E2E ngoại tuyến 11/11. Clean-room xác minh manifest và smoke thành công, SHA-256 gói `5afa8a731b3f1227772aa81e52304c20e00d901cdb1ab4e3af7c452608c6a4dd`. [Log gói và E2E](loops-verified-package-e2e.log) |

S4 chỉ đọc cây ứng viên và manifest, tự chạy đối chiếu mã. Kết quả runtime ở bảng trên là bằng chứng Host. Không có bằng chứng gọi provider thật trong lượt kiểm này.

VERDICT: QA_PASS
