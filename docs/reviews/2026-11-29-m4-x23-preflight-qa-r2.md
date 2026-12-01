Revision `194e2822180b9cdeb5df4ed36e07d1ab2baf016838e0670502a3eefa98ac5b9c` khớp manifest. Cả ba SHA-256 khớp, hai tệp `.mjs` qua `node --check`, và JSON hợp lệ.

1. **Phạm vi X23 — đóng ở policy, còn thiếu ở `verify`.** Gate 7 Discovery chỉ có `m4-r` RESEARCHER/Sol High, trần 1 lượt. Bốn task Execution ràng buộc đúng lane và slot S3/S4/S5, tương ứng EXECUTOR/Luna Max, TESTER/Sol High và CTO/Sol High, trần 3/2/2. Khi cấp và đọc lại grant, code kiểm tra đúng bộ phân công. Tuy nhiên, `verify` có thể tiêu lượt EXECUTOR khi caller bỏ effort vì phép so sánh chỉ chạy khi effort có giá trị. (`model-policy.json:13`, `assignment_grant.mjs:314,552`)
2. **Task, lane, grant và resume — chưa đóng.** Task được đối chiếu khi đọc và tiêu lượt. Launcher kiểm tra lane và grant ID trước khi tiêu lượt. Root X23 có binding theo UUID và từ chối resume thiếu grant. Nhưng thread X23 tạo trên lane chỉ có checkpoint theo đường dẫn lane. Nếu resume UUID của thread Sol từ root mà bỏ cả branch lẫn grant, launcher bỏ qua checkpoint lane và vẫn tới `spawnSync`. Cần tra binding X23 theo UUID cho cả thread root và lane. (`codex_turn.mjs:248,291,303,377,487`)
3. **Ngân sách — đóng.** Khi cấp và đọc lại grant, `maxTurns` phải là số nguyên an toàn dương trong trần slot, còn `consumedTurns` phải nằm trong `[0, maxTurns]`. Giá trị `0` của `maxTurns` bị từ chối. (`assignment_grant.mjs:228`)
4. **Read-only — đóng.** `verify` chuyển sandbox vào hàm tiêu lượt. Slot read-only từ chối sandbox thiếu hoặc sai trước khi tăng bộ đếm. Launcher chỉ thêm Fast từ slot X23 đã xác minh. (`assignment_grant.mjs:659,720`, `codex_turn.mjs:477`)

Log Orchestrator với native CLI giả lập ghi bản trước **6/10**, candidate **10/10**. Tôi chỉ đối chiếu log và mã, không chạy lại test hay gọi provider/product.

VERDICT: QA_FAIL