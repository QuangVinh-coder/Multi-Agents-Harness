---
trigger: model_decision
description: "Kiểm đầu vào, phân quyền, bí mật, lỗi và tài nguyên tại các ranh giới của dự án."
---
# Viết code an toàn (SC-01..16)

Áp dụng cho mã nhận dữ liệu ngoài tiến trình, dùng kho dữ liệu, chạy công cụ hoặc đưa kết quả ra bên ngoài. Lấy quyền hạn, giới hạn dữ liệu và cách chứng minh từ hợp đồng hiện hành của dự án.

## SC-01 — Dữ liệu qua ranh giới tin cậy

Kiểm kiểu, độ dài, tập giá trị và giới hạn tại điểm nhận HTTP, CLI, biến môi trường, tệp hoặc API tích hợp. Xử lý từng mục trong danh sách. Chuẩn hóa dữ liệu theo schema trước khi dùng.

## SC-02 — Giá trị miền và thao tác có giới hạn

Kiểm số hữu hạn, độ chính xác, giới hạn và phép đổi đơn vị. Giá trị do client khai báo phải được đối chiếu với chính sách và dữ liệu có thẩm quyền.

## SC-03 — Danh tính và thẩm quyền

Lấy danh tính từ phiên, credential hoặc kết nối đã xác thực. Kiểm quyền thao tác, chủ sở hữu đối tượng và phạm vi dự án trên mỗi yêu cầu. Thực thi quyết định tại lớp sở hữu trạng thái.

## SC-04 — Giới hạn nhịp và chống gửi lặp

Đặt giới hạn ở điểm thực thi. Khóa hoặc cập nhật nguyên tử với thao tác có thể lặp hoặc chạy đồng thời. Kiểm riêng khả năng retry sau khi phản hồi bị mất.

## SC-05 — Số học an toàn

Kiểm tràn, độ chính xác, giới hạn và kết quả trung gian. Chọn kiểu và đơn vị phù hợp với dữ liệu đã lưu. Dùng giá trị biên trong ca hồi quy.

## SC-06 — Giữ điều kiện kiểm tới lúc ghi

Gắn kiểm quyền và điều kiện dữ liệu với cùng giao dịch hoặc cơ chế khóa. Ràng buộc danh tính tệp và thư mục khi thao tác có thể gặp đường dẫn bị thay giữa lúc kiểm và lúc mở.

## SC-07 — Bí mật và dữ liệu nhạy cảm

Giữ bí mật ngoài mã nguồn, log, URL và artifact cấp cho client. Lọc lỗi, báo cáo và đầu ra công cụ trước khi hiển thị. Nếu phát hiện bí mật từng lưu trong VCS, báo vị trí và yêu cầu đổi credential. Với Harness chạy `node Tools/AIControlPlane/scan_secrets.mjs`.

## SC-08 — Ranh giới build và môi trường

Chỉ phân phối cấu hình và thành phần cần thiết cho từng đích. Dịch vụ có đặc quyền giữ khóa, lệnh ghi và quyết định phân quyền. Đối chiếu cùng schema nếu các thành phần phải trao đổi dữ liệu.

## SC-09 — Log và thông báo lỗi

Ghi mã lỗi, ngữ cảnh cần chẩn đoán và dữ liệu đã giới hạn. Trả thông báo phù hợp cho người dùng và giữ stack trace trong kênh được bảo vệ.

## SC-10 — Mất bằng chứng thì giữ trạng thái an toàn

Khi thiếu quyền, trạng thái chưa rõ hoặc xử lý lỗi giữa chừng, giữ dữ liệu ở trạng thái có thể đối soát. Chỉ tiếp tục khi đã xác nhận điều kiện cho phép.

## SC-11 — Giới hạn tài nguyên

Giới hạn dung lượng, số mục, thời gian và mức đồng thời theo hợp đồng. Dọn file tạm, bộ hẹn giờ, kết nối và tiến trình ở cả đường thành công, lỗi và hủy.

## SC-12 — Kiểm lệnh và đường dẫn

Truyền argv riêng với shell tắt cho công cụ đã được duyệt. Kiểm đường dẫn tương đối, gốc vật lý và điểm chuyển hướng theo API an toàn của dự án. Dùng kiểm tham số và allowlist ở ranh giới.

## SC-13 — Ngẫu nhiên và thời gian

Dùng nguồn ngẫu nhiên phù hợp cho credential và mã cần khó đoán. Chọn đồng hồ và đơn vị phù hợp khi đo timeout hoặc hạn dùng. Kiểm mốc bằng, trước và sau ngưỡng.

## SC-14 — Mã và thư viện bên thứ ba

Kiểm nguồn, phiên bản, quyền, thao tác mạng và thay đổi khi cập nhật. Xử lý nội dung do công cụ hoặc nhà cung cấp trả về như dữ liệu không đáng tin.

## SC-15 — Ca kiểm phòng thủ

Thử từ chối đầu vào sai, truy cập ngoài phạm vi, gửi lặp, chạy đua hoặc lỗi một phần nếu luồng có các rủi ro đó. Đối chiếu cả phản hồi và trạng thái tệp hoặc dữ liệu sau yêu cầu.

## SC-16 — Tự kiểm trước khi bàn giao

Lần theo từng điểm vào và nơi ghi thay đổi. Chạy công cụ của stack và ghi rõ ca thực sự đã chạy. Giao ca phụ thuộc môi trường của Owner kèm bước thực hiện và kết quả mong đợi.
