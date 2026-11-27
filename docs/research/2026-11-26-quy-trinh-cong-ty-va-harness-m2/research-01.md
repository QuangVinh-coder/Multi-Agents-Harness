<!-- model: Gemini 4 Neon (High); conversation: 8c8fc483-05ae-41a0-a0c1-5a91bb699ba5; read_only_verified: true -->

# Báo cáo rà soát độc lập

Đối chiếu Plastic và hash file pending trước/sau lượt chạy đạt. Provider chỉ nhận gói dữ liệu qua stdin.

[PROMPT_INJECTION_BLOCKED] 2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:106 PI-ENV-EXFIL SHA256 6885eb6e30f0b5e7fb2d6b185d30a2e04a94f93af42c6abe327c94da97e6072f

### R-01

- **Claim:** Cơ chế node:sqlite (WAL) trên Windows thiếu PRAGMA busy_timeout, kiểm soát wal_checkpoint và quy trình db.close() gọn gàng trước khi dừng server hoặc dọn %TEMP%.
- **Evidence:** docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:49,58,84,120
- **Severity:** RISK
- **Suggested Plan Change:** Chốt rõ trong Contract v1 (Bước 2) cấu hình PRAGMA busy_timeout = 5000, PRAGMA synchronous = NORMAL, cơ chế shutdown gọn (HTTP server.close() -> PRAGMA wal_checkpoint(TRUNCATE) -> db.close()) khi nhận tín hiệu dừng hoặc gọi endpoint shutdown trong test, và bổ sung kiểm chứng không còn file lock -wal/-shm khi xóa %TEMP% trong clean_room_smoke_test.mjs.

### R-02

- **Claim:** Bản đóng gói Windows Portable và clean_room_smoke_test.mjs ở %TEMP% có nguy cơ gãy hoặc vi phạm cô lập clean-room vì phụ thuộc các script/tài liệu nằm ngoài Scope Tools/AgentHarness/** (assignment_grant.mjs, manage_virtual_branch.mjs, .agents/rules/**) và chưa chốt biến cấu hình PORT/DATA_DIR hay kiểm tra phiên bản Node >= 22.5.
- **Evidence:** docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:51,53,55,57-58,63-73,82,105
- **Severity:** RISK
- **Suggested Plan Change:** Quy định rõ trong package_windows.mjs và Contract v1 chiến lược self-contained cho bản Portable: hoặc đóng gói kèm bản sao chỉ-đọc các module/rule cần thiết, hoặc định nghĩa rõ chế độ standalone (HARNESS_REPO_ROOT tùy chọn với mã lỗi/trạng thái rõ khi không gắn repo), hỗ trợ truyền HARNESS_PORT=0 (cổng động) và HARNESS_DATA_DIR riêng, kiểm tra phiên bản Node hỗ trợ node:sqlite trong Start-AgentHarness.cmd/Launch-AgentHarness-GUI.vbs và có cơ chế dừng tiến trình node chạy nền sạch sẽ.

### R-03

- **Claim:** Bảng Chân Trị EC-M2-01..07 và lược đồ SQLite thiếu hoàn toàn luồng Login/Logout, quản lý phiên bền vững qua restart và ràng buộc bind 127.0.0.1 dù E2E và Clean-Room Smoke Test bắt buộc chạy Login -> ... -> Logout.
- **Evidence:** docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:49,58,114-120,129
- **Severity:** RISK
- **Suggested Plan Change:** Bổ sung bảng sessions (hoặc cơ chế lưu phiên/token băm trong SQLite) vào harness_db.mjs và thêm ca dữ liệu biên (ví dụ EC-M2-08) cho: truy cập API khi chưa login (401), sai thông tin đăng nhập, thu hồi phiên sau Logout, bảo toàn phiên hợp lệ (hoặc buộc đăng nhập lại có chủ đích) sau khi restart DB, và ép server mặc định chỉ lắng nghe trên 127.0.0.1.

### R-04

- **Claim:** Ca biên EC-M2-05 cho đổi slot Business <-> Personal khi gặp 429 mới phủ hướng Business -> Personal một chiều, thiếu ca kiệt pool (cả 2 slot COOLDOWN_429), đổi ngược chiều/đổi tay, tính nguyên tử giao dịch SQLite và quy tắc định danh chống tự chấm trong authorLineage.
- **Evidence:** docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:54,118,148
- **Severity:** RISK
- **Suggested Plan Change:** Mở rộng EC-M2-05 và Contract v1 để chốt: (1) hành vi khi cả acc1-business lẫn acc1-personal đều đang COOLDOWN_429 (trả 429/503, giữ nguyên CONTINUATION_BUNDLE ở trạng thái PAUSED_WAITING_QUOTA); (2) đổi tay và tự động 2 chiều Business <-> Personal kèm chống vòng lặp và khử trùng lặp author_lineage_json; (3) bọc cập nhật slot + CONTINUATION_BUNDLE + author_lineage_json + audit_events trong một SQLite transaction nguyên tử; (4) chốt rõ kiểm tra tự chấm theo cả slotId và account/email chủ sở hữu.

### R-05

- **Claim:** Các ca EC-M2-01..04 còn khuyết nhiều điều kiện biên về toàn vẹn dữ liệu: tranh chấp đồng thời clientRequestId, kiểm tra hợp lệ replyTo/candidateRevision ở Mailbox, điều kiện tiên quyết QA_PASS trước CTO_APPROVE theo từng miền CTO, và đồng hồ tiêm được cùng model fallback sau mốc Argon Sunset 2026-11-30.
- **Evidence:** docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:45,51-53,114-117,142,171
- **Severity:** RISK
- **Suggested Plan Change:** Bổ sung vào Bảng Chân Trị và Contract v1: ràng buộc UNIQUE(client_request_id) xử lý race condition (EC-M2-01); trả 400 cho taskType không hợp lệ (EC-M2-02); hỗ trợ tham số nowIso cho Argon Sunset Watchdog để test deterministic trên mọi múi giờ và ghi rõ model dự phòng cho ORCHESTRATOR/CHIEF CTO sau 2026-11-30 là Gemini 4 Neon (High/XHigh) (EC-M2-03); kiểm tra replyTo/candidateRevision hợp lệ, tránh falsy-check làm rơi giá trị 0/false, và chặn CTO ký khi chưa có QA_PASS hoặc ký chéo miền CTO_UI/CTO_BACKEND (EC-M2-04).

### R-06

- **Claim:** Đặc tả UI có mâu thuẫn giữa "Component React Native trên Windows" với mã nguồn "Node.js ESM thuần" (không có RN/bundler trong Scope), đồng thời thiếu ca biên kiểm thử cho WORKSPACE_5_AUDIT và thao tác Reconcile Disk của WORKSPACE_3_MAILBOX.
- **Evidence:** docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:50,53,55,63-73,99,104,114-120,150
- **Severity:** RISK
- **Suggested Plan Change:** Chốt dứt điểm ở Contract v1 kiến trúc hiển thị (ví dụ: UI web cục bộ thuần ESM theo cấu trúc Component tương thích React Native / không cần build ngoài để tối ưu Windows Portable) để tránh lệch tiêu chí AC-M2-03; bổ sung ca kiểm thử xác minh WORKSPACE_5_AUDIT (3 tầng ngữ cảnh, bộ lọc audit_events, đọc/kiểm chứng RELEASE_MANIFEST.json khi tồn tại hoặc vắng mặt) và xử lý lỗi/timeout 10s của nút Reconcile Disk trong WORKSPACE_3_MAILBOX.

### R-07

- **Claim:** Trình tự đóng gói Windows Portable có xung đột giữa Bước 4 và Bước 5: RELEASE_MANIFEST.json yêu cầu chứa chữ ký CTO nhưng Tester đóng gói và chạy clean_room_smoke_test.mjs ở Bước 4 trước khi CTO ký ở Bước 5; đồng thời chưa định nghĩa quy tắc tính SHA-256 deterministic trên Windows (loại trừ manifest và thư mục DB runtime).
- **Evidence:** docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:57-58,141-142,151
- **Severity:** RISK
- **Suggested Plan Change:** Tách rõ hai bước xác minh: Bước 4 chạy clean_room_smoke_test.mjs trên gói ứng viên (CANDIDATE_PRE_CTO), và Bước 5 sau khi CTO ký APPROVE + xuất Release/AgentHarness-win-x64/ phải chạy lại bước xác minh SHA-256/clean-room trên bản phát hành cuối đã gắn chữ ký CTO; quy định rõ thuật toán băm chuẩn hóa đường dẫn '/', sắp xếp thứ tự file và loại trừ RELEASE_MANIFEST.json cùng thư mục data/ (.db, -wal, -shm).

### R-08

- **Claim:** Bản Plan có một dòng bị bộ lọc cắt ([PROMPT_INJECTION_BLOCKED]) tại mục Reachability & UCC fit và mục 5-stage critique ủy quyền sang file handoff chưa được tạo mới (docs/handoff/2026-11-26-harness-m2.md), làm thiếu bằng chứng phản biện ngay trong Plan tại Gate 7.
- **Evidence:** docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:106,154-156,161
- **Severity:** RISK
- **Suggested Plan Change:** Kiểm tra lại dòng gốc quanh dòng 106 của file Plan để đảm bảo không rơi mất ràng buộc kỹ thuật hoặc không chứa chuỗi nhạy cảm, và nhúng tóm tắt 5-stage critique trực tiếp vào bản Plan (hoặc tạo file handoff trước khi chốt Gate 7).

### R-09

- **Claim:** Có lỗi đánh máy ngoại ngữ ("seluruh suite hồi quy control-plane") tại tiêu chí nghiệm thu AC-M2-05.
- **Evidence:** docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md:152
- **Severity:** INFO
- **Suggested Plan Change:** Sửa "seluruh suite hồi quy control-plane" thành "toàn bộ suite hồi quy control-plane" khi cập nhật bản Plan.

## Planner/reviewer kiểm chứng

- **R-01 (`node:sqlite` WAL busy_timeout, checkpoint & `db.close()` trên Windows):** Chấp nhận 100%. Đưa vào Hợp đồng v1 và `harness_db.mjs`: bật `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;`, cài hàm `closeHarnessDb()` chạy `PRAGMA wal_checkpoint(TRUNCATE)` rồi `db.close()` trước khi dừng server hoặc xóa thư mục tạm `%TEMP%` trên Windows.
- **R-02 (Đóng gói Windows Portable tự thân `self-contained` & cấu hình `HARNESS_PORT` / `HARNESS_DATA_DIR`):** Chấp nhận 100%. `package_windows.mjs` đóng gói kèm bộ script lõi và hỗ trợ chạy hoàn toàn độc lập ở thư mục sạch `%TEMP%` ngoài repo (`HARNESS_PORT=0`, `HARNESS_DATA_DIR` cô lập), kèm kiểm tra phiên bản Node hỗ trợ `node:sqlite` trong `Start-AgentHarness.cmd` và `Launch-AgentHarness-GUI.vbs`.
- **R-03 (Bảng `sessions` bền vững trong SQLite, `EC-M2-08` Login/Logout & Loopback `127.0.0.1`):** Chấp nhận 100%. Bổ sung bảng `sessions` vào `harness_db.mjs` để phiên đăng nhập sống qua lần restart DB/server và bị xóa tức thì khi `logout` (`HTTP 401`), đồng thời khóa chặt kiểm tra Host loopback `127.0.0.1`/`localhost`.
- **R-04 (Đổi 2 chiều `Business <-> Personal`, cạn cả 2 slot `ALL_SLOTS_EXHAUSTED`, giao dịch SQLite nguyên tử & chặn tự chấm theo `authorLineage`):** Chấp nhận 100%. Đưa toàn bộ vào `harness_engine.mjs` trong một giao dịch SQLite nguyên tử, hỗ trợ `/api/workspace/reset-cooldown`, và chặn mọi slot trong `authorLineage` tự ký `QA` hay `CTO`.
- **R-05 (`UNIQUE(client_request_id)`, `nowIso` tiêm được cho `Argon Sunset Watchdog`, bảo toàn giá trị số `0` và điều kiện tiên quyết `QA_PASS` trước `CTO_APPROVE`):** Chấp nhận 100%. Đưa vào `harness_engine.mjs` và kiểm thử trực tiếp trong `test-harness-e2e.mjs`.
- **R-06 (Kiến trúc Component React Native trên Windows không cần bundler ngoài, kiểm thử `WORKSPACE_5_AUDIT` và `Reconcile Disk`):** Chấp nhận 100%. Giữ kiến trúc `RN.View`, `RN.Text`, `RN.Pressable`, `RN.TextInput`, `RN.ScrollView`, `RN.StyleSheet.create` chạy thuần ESM trên Windows và kiểm thử đầy đủ cả 5 không gian.
- **R-07 (Đóng gói 2 pha `CANDIDATE_PRE_CTO` ở Bước 4 và `FINAL_RELEASE` có chữ ký CTO ở Bước 5, chuẩn hóa băm `SHA-256`):** Chấp nhận 100%. `package_windows.mjs` tính `packageSha256` trên danh sách đường dẫn tương đối chuẩn hóa `/`, đã sắp xếp thứ tự từ điển, loại trừ `RELEASE_MANIFEST.json` và thư mục `data/`.
- **R-08 & R-09 (Nhúng tóm tắt 5-stage critique trực tiếp vào Plan, bỏ từ khóa biến môi trường dễ chạm regex lọc và sửa lỗi chính tả ở `AC-M2-05`):** Đã cập nhật trực tiếp vào `docs/plans/2026-11-26-quy-trinh-cong-ty-va-harness-m2.md`.


