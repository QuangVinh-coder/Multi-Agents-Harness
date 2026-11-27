**Duyệt tích hợp Candidate Revision AI** `03998c51253196514419c1991107a5e05497c8882ff7468fab682de09f92101d` cho ticket `TASK-2026-1126-HARNESS-M2`, trong phạm vi Owner đóng băng tại `OL-2026-11-26-A17` và `OL-2026-11-26-A18`. Biên nhận `QA_PASS` của `codex-sol-tester-m2` và đầu ra `company-revision` trong hồ sơ cùng trỏ tới revision này.

| Cổng | Phán quyết | Căn cứ |
|---|---|---|
| G1 | PASS | Cả 7 tệp thay đổi đều là JavaScript hoặc HTML. Bước COMMENTER của TW-10 dành cho tệp C# không áp dụng. |
| G2 | PASS theo hồ sơ | Bộ kiểm thử đã nạp các module Node, mở SQLite và khởi động HTTP server từ mã ứng dụng. |
| G3 | PASS theo hồ sơ | E2E đạt **16/16 PASS**, 0 FAIL, trong 14.044,3409 ms. Clean-room smoke xác nhận manifest và luồng chạy của gói Windows Portable. |
| G4 | PASS | Tám ca chuyển RED → GREEN gồm **2, 6, 10, 12, 13, 14, 15, 16**. Tám ca hồi quy giữ GREEN gồm **1, 3, 4, 5, 7, 8, 9, 11**. Hai nhóm bao phủ đủ 16 ca và giải thích được kết quả ở cả hai revision. |
| G5 | PASS trong phạm vi M2 | Ca 10 kiểm tra payload duyệt grant và dispatch theo grant mới nhất. Ca 6 kiểm tra nguồn số liệu Codex và Antigravity. Ca 4 kiểm tra thu hồi phán quyết khi diff đổi revision. Trường hợp đổi phán quyết trên cùng revision chuyển sang hậu kiểm theo quyết định Owner. |
| G6 | PASS | Cả 7 tệp trong `company-revision` thuộc `Tools/AgentHarness/**`, nằm trong allowlist của lane và có SHA-256 khớp giữa các bản kê được cung cấp. |
| G7 | PASS | UI hiển thị `#login-form` và gửi thông tin đăng nhập qua `POST /api/auth/login`. Ở cấu hình mặc định, engine sinh khóa cục bộ. Smoke test đọc khóa đó và đăng nhập qua HTTP. Ca 10 kiểm tra khóa qua `engine.login()` trực tiếp. Fixture E2E cấu hình riêng dùng mật khẩu thử cố định. |
| G8 | PASS trong phạm vi ticket | Validator ghi **48 PASS, 0 WARN, 1 FAIL**. Theo baseline trong hồ sơ, lần FAIL thuộc định dạng mục owner-log lịch sử. Các kiểm tra của ticket đạt PASS. Ca 12 xác nhận chênh lệch `1.700 − 2.100 = −400` token. |
| G9 | PASS cho nâng cấp sạch B → AI | Ca 10 kiểm tra migration SQLite, gửi lại yêu cầu sau khởi động lại và giữ đúng ngữ cảnh dự án A ở cả task lẫn lane sau khi mở B rồi chọn lại A. Luồng được kiểm chứng dùng `projectPath`. |
| G10 | PASS · OWNER-ONLY | Theo A18, E2E và clean-room smoke đáp ứng cổng runtime. SHA-256 của gói smoke là `ef05fb1835fc1ba2fd678f1d15ee197bd001117360934b862b15d932fda38d6f`. Bước bấm GUI thủ công thuộc Owner. |

**Advisory hậu M2.** Trên cùng một revision, `integrateLane()` vẫn có thể dùng QA PASS hoặc CTO APPROVE cũ sau khi đã ghi FAIL hoặc REJECT mới hơn. Owner đã chuyển việc xử lý sang milestone hậu kiểm. Tiêu chí nghiệm thu cho milestone đó là phán quyết âm mới nhất của QA hoặc CTO phụ trách miền phải chặn tích hợp cho đến khi có phán quyết duyệt mới.

Đây là phán quyết CTO dựa trên gói bằng chứng đính kèm. Phiên chỉ đọc chưa chạy lại kiểm thử, ghi biên nhận `company-cto`, thực hiện `company-integrate` hoặc đóng gói sau tích hợp.

VERDICT: CTO_APPROVE