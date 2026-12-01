# Gate 7 M4.1 · X18 · Vòng 2

Sol High Fast, phiên chỉ đọc. SHA-256 plan được kiểm: 99E9073665C292331A253A43AFFB4251DE2E6BDDA9566C536DFE5E7C8839AF0B.

- **R-02 PASS.** `UNIQUE(projectId, requestId)` và kiểm trùng trước khi tạo task trong cùng giao dịch xử lý lần gửi đầu chưa có `taskId`. Intent SQLite chặn Send, Delete và Rewind khác từ trước lần ghi tệp đầu tiên đến khi chốt revision, kể cả lúc phục hồi.
- **R-03 PASS.** Chat SSE xác thực theo Owner và dự án, độc lập với binding Company. Ca A/B dùng cùng Bearer khi một dự án có Company session. Proposal đã cấp quyền sửa `event_stream.mjs` cho 2A.
- **R-04 PASS.** Hồ sơ tích hợp chứa gốc vật lý, `dataDir`, hai revision và `runId`. Producer, bridge và Rollback dùng chung khóa liên tiến trình để xử lý WAL và chốt receipt hoặc ghi trạng thái cần phục hồi, kể cả sau crash.

VERDICT: APPROVE