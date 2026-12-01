Revision `611f73cf…` và cả ba SHA-256 trên host khớp manifest và fingerprint.

- `verify` tách giá trị flag khỏi đối số `effort`.
- Preflight bỏ kiểm tra số lượt còn lại. Nhánh dưới khóa ghi nhận diện `attemptId` đã dùng trước khi kiểm tra hạn mức.
- Resume từ root tìm checkpoint lane X23 cũ theo UUID khi thiếu chỉ mục UUID, kể cả khi thiếu `--branch`.

Log fixture ghi RED 12/14 và GREEN 14/14. Hai ca RED tương ứng với lỗi tách flag và checkpoint lane cũ. Replay được đối chiếu qua mã.

VERDICT: QA_PASS