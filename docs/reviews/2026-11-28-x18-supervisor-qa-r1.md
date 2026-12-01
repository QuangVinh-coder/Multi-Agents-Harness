# QA độc lập X18 · Chú thích đầu hàm supervisor · Vòng 1

Revision `1de07b738c3a1a761bf9ec52369dfebbafdaf5763b816159ef1658da3a9044bb`. Phiên QA độc lập với hai tác giả ghi trong manifest. Phạm vi gồm `Tools/AgentHarness/src/core/harness_supervisor.mjs` và hợp đồng các nơi gọi liên quan.

| Tiêu chí | Bằng chứng QA |
|---|---|
| Đúng revision | Tự băm cây ứng viên và nhánh ảo, khớp SHA-256 `8722e20f90c4da6c71f4ec7a16a1f3921b3a5effca9087df8c8c8c5733fa31c9`. Tệp nền và Main cùng SHA-256 `62fe599fde04eb3b217ad20033955b0712011845a1fc70206956bd980d6c0c3b`. |
| Bảo toàn thực thi | `node --check` đạt. So 3.134 token thực thi và cây cú pháp bỏ tọa độ, khớp nền. |
| Vị trí chú thích | Tự duyệt cây cú pháp xác nhận 24/24 khai báo có JSDoc đầu hàm và 6/6 câu lệnh vòng lặp có chú thích sát trước. |
| Hồi quy | Tự chạy năm ca fixture trên cây ứng viên: Ca 19 broker, Ca 21 quota và chuyển hồ sơ, Ca 22 HTTP close, F-04 quota theo thư mục vật lý, F-06 khôi phục lease. 5 đạt, 0 lỗi, 0 bỏ qua. |
| Hợp đồng đầu hàm và nhánh | Đọc toàn bộ supervisor, đối chiếu đường gọi runtime, đọc triển khai hỗ trợ trong broker, `quotaFloor` và `fenceOrchestrator`. Còn các mục dưới đây. |

## Tập finding vòng 1

| Mã | Mức | Vị trí ứng viên | Bằng chứng và yêu cầu |
|---|---|---|---|
| F-01 | Required | `harness_supervisor.mjs:47,526,566,575,608` | Chú thích factory và `close` nói đóng chặn mọi thao tác mới. `closed` chỉ chặn công việc qua `scheduleOperation` (`handleQuota429`, `resume`) và đặt timer lại. `start` và `applyUsage` trực tiếp vẫn được gọi. Ghi đúng phạm vi và nêu lỗi từ chối của hai wrapper. |
| F-02 | Required | `harness_supervisor.mjs:476,490,498,510` | Nhánh đầu `wakeOrchestrator` cũng trả phiên IDLE. Chỉ đo mới khi có hàm `probes`; phép đo ném lỗi mới giữ số đo lưu. Khi chưa tìm được hồ sơ dùng được và thiếu mốc reset, phiên giữ trạng thái chờ, mốc lưu là `null` và không đặt timer mới. |
| F-03 | Required | `harness_supervisor.mjs:199,211,284,394,600` | `applyUsage` chỉ yêu cầu thử thức lại, giới hạn cursor là 1–200 ký tự ASCII thuộc tập đã nêu. Bổ sung khả năng truyền lỗi từ hàm hủy tùy chọn và lỗi đọc danh sách lease tại các bề mặt gọi liên quan. |

`EvaluatePool` và `SessionId` trong hai chú thích cần dùng đúng định danh `evaluatePool` và `sessionId`.

VERDICT: QA_FAIL
