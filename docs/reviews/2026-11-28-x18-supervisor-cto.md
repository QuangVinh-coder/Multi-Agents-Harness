# CTO độc lập X18 · Chú thích supervisor · Vòng 2

Ticket `readability-x18-supervisor-comments`. Revision `a5dabb621399ecc577872c93cadfe67977a00fb0fbdcf8d62b9562c5578a6b2b`. Phạm vi là chú thích của `Tools/AgentHarness/src/core/harness_supervisor.mjs` theo `OL-2026-11-28-X18`.

| Cổng | Kết quả | Bằng chứng |
|---|---|---|
| G1 Quy trình | PASS | Mục Plan fix X18, khóa STATUS và handoff cùng trỏ đến danh mục X18. Manifest tách hai tác giả khỏi QA và lượt CTO này. |
| G2 Cú pháp | PASS | Tự chạy `node --check` cho supervisor ứng viên bằng Node 24.14.0. Nạp đồ thị ESM qua các ca fixture chạy thành công. |
| G3 Hồi quy | PASS | Tự chạy lại năm ca `Ca 19` broker, `Ca 21` quota, `Ca 22` HTTP close, `F-04` quota thư mục vật lý và `F-06` khôi phục lease. Nền và ứng viên mỗi bên đạt 5/5, 0 lỗi, 0 bỏ qua. Loader Node đọc byte nền vào đúng điểm import và in SHA-256 xác minh. |
| G4 Bảo toàn thực thi | PASS | Tự phân tích Acorn. 3.134 token gốc và cây cú pháp đã bỏ tọa độ giống nhau. Hàm hay phương thức có chú thích đầu khai báo tăng từ 1/24 lên 24/24. |
| G5 Tiêu chí | PASS | Đối chiếu từng đầu hàm với thân hàm và chỗ gọi. Kiểm thêm 23 callback tại vị trí sử dụng, 6/6 vòng lặp và các bước khó hiểu về generation, quota, lease, giao dịch, hẹn giờ và shutdown. |
| G6 Phạm vi | PASS | Manifest có đúng một tệp. SHA-256 ứng viên `7e303dfbc25eb4dd7cefe9307c014c0c86a3e6b2faba1d869221370a348cf16d`. SHA-256 nền `62fe599fde04eb3b217ad20033955b0712011845a1fc70206956bd980d6c0c3b`. Hai tệp giữ LF và dòng mới cuối tệp. |
| G7 Kiểm tĩnh và chú thích | PASS | Scanner JS trên cây ứng viên quét 31 tệp, 0 blocker, 3 cảnh báo độ dài ở ngoài phạm vi. Scanner bí mật trên tệp thay đổi trả 0/0. Rà trực tiếp theo VCS-02/07/08. |
| G8 Control plane | PASS | Báo cáo QA PASS vòng 2 ghi đúng revision. Tự băm SHA-256 báo cáo, khớp ảnh QA bất biến `a623efe3cd1a7a966f5383c20f52eb9cd0d4df555a0d723510509b348a0e6130`. Orchestrator xác nhận cổng pre-CTO sẵn sàng và đủ trường. Plan ghi rõ cách thay kiểm vì checkout thiếu validator cũ. |
| G9 Finding | PASS | Xác nhận đóng F-01 về phạm vi của close, F-02 về điều kiện gọi probe và đặt lại lịch, F-03 về applyUsage, cursor, lỗi hủy lịch và thu hồi claim. Không có finding Required còn mở cho lần sửa này. |
| G10 Runtime | PASS | Năm ca fixture chạy đối chứng trên Windows. Bằng chứng runtime của lượt này áp dụng cho nhóm fixture đã nêu. |

Lệnh hồi quy chạy từ cây ứng viên. Lượt nền dùng cùng lệnh kèm loader nạp `supervisor-baseline.mjs`.

```powershell
node --test --test-name-pattern '^Ca 19 · two broker|^Ca 21 · quota floor|^Ca 22 · HTTP close|^F-04 · physical auth|^F-06 · startup restores' Tools/AgentHarness/test/test_orchestration.mjs
```

### Files read in full (C80)

`harness_supervisor.mjs` (nền và ứng viên), `orchestration_runtime.mjs`, `profile_broker.mjs`, `harness_database.mjs`. Đối chiếu các hợp đồng liên quan trong `usage_probes.mjs`, `safe_file_system_operation.mjs`, `worker_supervisor.mjs` và các ca fixture được chạy trong `test_orchestration.mjs`.

**Advisory.** Có thể ghi rõ hơn trong `start` và `transition429` rằng lỗi phát sự kiện hoặc lỗi hẹn giờ sau commit vẫn có thể trả lỗi khi trạng thái đã được lưu. Các chú thích đọc trạng thái, phát sự kiện và hẹn giờ đã mô tả lỗi tại nơi xử lý.

VERDICT: CTO_APPROVE

