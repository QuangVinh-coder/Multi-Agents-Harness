# QA độc lập X18 · Chú thích đầu hàm supervisor · Vòng 2

Ticket `readability-x18-supervisor-comments`. Revision `a5dabb621399ecc577872c93cadfe67977a00fb0fbdcf8d62b9562c5578a6b2b`. Phiên QA độc lập với các tác giả ghi trong manifest. Phạm vi là chú thích của `Tools/AgentHarness/src/core/harness_supervisor.mjs`.

| Tiêu chí | Kết quả QA tự kiểm |
|---|---|
| Revision | Băm độc lập tệp nhánh ảo và cây ứng viên. Cả hai khớp SHA-256 `7e303dfbc25eb4dd7cefe9307c014c0c86a3e6b2faba1d869221370a348cf16d` trong manifest công khai. Tệp nền có SHA-256 `62fe599fde04eb3b217ad20033955b0712011845a1fc70206956bd980d6c0c3b`. |
| Bảo toàn thực thi | Node 24.14.0. `node --check` đạt. 3.134 token thực thi và cây cú pháp đã bỏ tọa độ cùng khớp nền. |
| Độ phủ | Tự duyệt cây cú pháp và kiểm 24/24 JSDoc đầu khai báo, 6/6 chú thích vòng lặp. Đọc nội dung khai báo và chú thích tại các callback, nhánh về lease, quota, giao dịch, timer và lúc đóng. |
| Hồi quy fixture | Tự chạy lại Ca 19 broker, Ca 21 quota và chuyển hồ sơ, Ca 22 HTTP close, F-04 quota theo thư mục vật lý và F-06 khôi phục lease trong cây ứng viên. 5 đạt, 0 lỗi, 0 bỏ qua. |

Lệnh hồi quy chạy từ cây ứng viên.

```powershell
node --test --test-name-pattern '^Ca 19 · two broker|^Ca 21 · quota floor|^Ca 22 · HTTP close|^F-04 · physical auth|^F-06 · startup restores' Tools/AgentHarness/test/test_orchestration.mjs
```

| Finding vòng 1 | Kết quả đối chiếu vòng 2 |
|---|---|
| F-01 | CLOSED. Factory và `close` giới hạn việc từ chối vào lượt xử lý 429 hoặc thức lại mới. Hai hàm đưa yêu cầu vào hàng đợi ghi `ERR_ORCHESTRATOR_CLOSING`. Runtime chờ `waitForIdle` trước khi đóng broker và SQLite. |
| F-02 | CLOSED. `wakeOrchestrator` trả nguyên trạng khi phiên không chờ reset, gọi đo mới nếu có `probes` và dùng lại số đo lưu nếu hàm đo ném lỗi. Khi chưa tìm được hồ sơ dùng được, phiên giữ generation và chỉ đặt lịch khi có mốc reset hợp lệ. |
| F-03 | CLOSED. `applyUsage` mô tả việc yêu cầu thử thức lại. `transition429` nêu miền ký tự và độ dài 1–200 của cursor. Hàm hủy lịch và thu hồi phiên ghi lỗi từ scheduler và broker theo đường thực thi. |

Đã đối chiếu các hợp đồng tương ứng trong `orchestration_runtime.mjs`, `profile_broker.mjs`, `usage_probes.mjs`, `harness_database.mjs` và ca điều phối fixture. Mọi finding vòng 1 đã đóng và không thấy hồi quy trực tiếp trong phần sửa. Kết quả chỉ xác nhận revision của supervisor và các phép kiểm fixture đã nêu.

VERDICT: QA_PASS
