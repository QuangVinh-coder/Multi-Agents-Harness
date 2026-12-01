# CTO độc lập X17 · Đổi tên bốn bộ kiểm thử

Ticket `readability-x17-names-first` · Codex GPT-6.2 Sol High · Revision `9c100bc96fab8438fa1b8895097038f2015bfee27e4a000d893d46e36f036c5e`. Dòng tác giả chỉ có `x17-names-first-orchestrator-author`. QA độc lập đã ký PASS trên revision đang hoạt động, Frozen Finding Set rỗng.

| Cổng | Kết quả | Bằng chứng |
|---|---|---|
| G1 Quy trình | PASS | Đối chiếu Plan fix X17, grant và QA đã ký. `company-pre-cto-check` trả 13 mục, một QA PASS đúng revision, `readyForCto: true`, `missing: []`. |
| G2 Cú pháp | PASS | Node 24.14.0, `node --check` trên 5 tệp JavaScript đạt 5/5. Hai package manifest đọc được và các đích lệnh Node tồn tại. |
| G3 Hồi quy | PASS | Tự chạy E2E Ca 1 và 16 đạt 2/2, Foundation Ca 20a.1 và Orchestration G4 Doctor/Merkle đạt 3/3, Stack marker đạt 1/1. Cả bốn đích chạy qua tên mới, 0 fail và 0 skip. |
| G4 Bảo toàn hành vi | PASS | Tái tạo đúng từng byte của cả 9 tệp ghi bằng cách áp bốn phép đổi basename lên nguồn tương ứng ở `cutover`. Với ba suite, SHA-256 hai tên giống nhau. E2E chỉ đổi tên tệp xuất hiện trong lời hướng dẫn. |
| G5 Truy vết AC | PASS | Hai `package.json` giữ tập khóa lệnh npm, 4 đích test đã rút khỏi tên cũ rồi chạy từ tên mới. Chỉ dẫn Voice-to-Ticket, README và hướng dẫn sử dụng trỏ tới tên đã đăng ký. QA đối chiếu đầu ra Voice-to-Ticket trước/sau. |
| G6 Phạm vi | PASS | Tính lại revision bằng grant và baseline. Đối chiếu 9 mục ghi và 4 mục DELETE giữa Company, nhánh, Main lúc rà, `cutover` và `naming1`. Băm toàn bộ hai cây tạm xác nhận đúng 13 khác biệt đã khai. Bốn đường dẫn cũ vắng ở ứng viên đầy đủ và nhánh. |
| G7 Bảo mật và chuẩn tên | PASS | Scanner bí mật trên 9 tệp ghi đạt 0 CHẮC, 0 NGHI VẤN. Đối chiếu byte cho thấy toàn bộ nội dung đổi do basename mới, gồm chuỗi trong mô hình. |
| G8 Control plane | PASS | Pre-CTO đúng revision và đủ trường. Hash bản QA bất biến khớp SHA-256 `d80b6598ce844fdf3948dcd30b8d70fb8473312b836e9cfe524d8789e568f638`. Checkout Harness thiếu `validate-control-plane.mjs`. Bốn mục DELETE giữ hash bản nền trong manifest. |
| G9 Finding nặng | PASS | 0 Critical hoặc Required. Không có chênh lệch ngoài tên đích và các tham chiếu tương ứng sau khi đối chiếu toàn bộ byte của 9 tệp ghi. |
| G10 Runtime trong phạm vi | PASS | Windows, Node và HTTP loopback qua fixture, gồm phiên đăng nhập, Voice-to-Ticket và phát hiện stack. Các lượt chạy phạm vi hẹp dùng tên mới. |

Đối chiếu toàn bộ nội dung các tệp ghi trước/sau và điểm gọi trong hai package manifest, model, README, hướng dẫn và test. [Revision Company](names-first-revision.json) · [QA độc lập](x17-names-first-qa.md)

VERDICT: CTO_APPROVE

Conformant within audited scope
