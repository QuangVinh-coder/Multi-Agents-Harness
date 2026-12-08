<!-- model: codex:gpt-6.2-astra-high; conversation: 01a241b7-68e9-75a2-bbb2-167793709913; read_only_verified: true; plan_sha256: f48ed52ee3b9b901f06cc207fefdc4db66727356457930490a33be70a061d2df -->
# Gate 7 Independent Plan Scan — R1 (`chat-ux-streaming-viewer-and-provider-rotation`)

**`GATE7_BLOCK` — chưa mở Grant trên revision này.** Đã xác nhận `main@eb4da0a` và `planSha256=f48ed52ee3b9b901f06cc207fefdc4db66727356457930490a33be70a061d2df`. `--verify-plan` trả `verified: true`, đủ 29 REQ và đúng `businessGraphSha256`. Hai sóng chia tệp đúng. Điểm chặn là Lane 1 phải nghiệm thu checkpoint trước khi có phần ghi checkpoint cho các chế độ mới, và hợp đồng công tắc chưa tương thích với hành vi hiện có.

### R-01 — Đối chiếu phạm vi 4 lane & chống chồng lấn

| Sóng | Số tệp theo lane | Tệp trùng trong sóng |
|---|---:|---:|
| Wave 1 · Lane 1 / Lane 2 | 7 / 8 | **0** |
| Wave 2 · Lane 3 / Lane 4 | 8 / 11 | **0** |

Có **31 đường dẫn duy nhất**. Ba tệp được sửa lại ở sóng sau là `antigravity_windows_subsystem_transport.mjs`, `orchestration_runtime.mjs` và `desktop.css`.

- **BLOCKER — checkpoint ở sai mốc.** Lane 1 phải đạt GREEN cho việc nối `PAUSED_QUOTA` trên cả hai hãng. Runner hiện chỉ gắn callback lưu checkpoint cho Codex `workspace_write`, còn bộ xác thực yêu cầu checkpoint Codex và đúng lane ghi. `chat_stream_runner.mjs` thuộc Lane 3. Chuyển nghiệm thu nối lượt đa hãng/đa chế độ sang sau tích hợp Lane 3, hoặc cấp phần runner tương ứng cho Lane 1.
- **Thiếu đường Watchdog.** `harness_supervisor.mjs` có bộ chọn riêng. Khi thức lại, nó chỉ xét `[original]`. Để đạt yêu cầu "acc cùng hãng nào hồi trước thì tiếp tục", cần đưa đường này vào hợp đồng Lane 1 và kiểm trường hợp **acc #2 hồi trước #1**.
- `harness_client.ts`, `workspace_state.ts` và `chat_message_deltas.mjs` chưa cần quyền ghi. `package_windows.mjs` đã chép `src`, `scripts` và `dist`, nhưng **Portable độc lập chưa có nguồn `docs/` và `.agents/` của Harness**. Cần chốt nguồn tài liệu tin cậy và kiểm liên kết tài liệu trên bản Portable sạch.

### R-02 — Kiểm tra an toàn TIER_C

- **BLOCKER — công tắc OFF/ON.** Test cũ yêu cầu `PRO + VERIFIED_COMPLIANT` được phép ở tầng `evaluateQuotaPolicy`, kể cả khi thiếu cờ mới. Ép hàm luôn trả `PROHIBITED` khi thiếu cờ sẽ làm đỏ test. Khóa **OFF tại mọi điểm tự chọn, đánh thức và dispatch**. Khi ON, chỉ chấp nhận ngoại lệ A18 cho đúng khóa cùng hãng, kiểm gói trả phí của **cả nguồn lẫn đích**, thu hồi, quota LIVE, model và phân loại dự án. Kiểm lại ngay sau jitter để việc tắt công tắc hoặc đổi phân loại có hiệu lực trước khi chạy. Ca hồi quy phải cho phép `STANDARD: BUSINESS -> PERSONAL` theo E-04 và chặn cùng cặp đó với `WORK_CONFIDENTIAL`; bộ chọn handoff hiện buộc hai workspace giống nhau.
- **Viewer.** Tab con cũng phải kiểm `event.origin`, `event.source === window.opener`, kiểu thông điệp và nonce một lần có hạn dùng. Tab cha chỉ gửi tới đúng cửa sổ và `targetOrigin` chính xác. Static handler hiện chỉ đặt `no-store` và `nosniff`; bổ sung CSP cho `/viewer`, `frame-ancestors 'none'` và `Referrer-Policy: no-referrer`. API phải ràng buộc `projectId` với **dự án đang mở** vì helper hiện chấp nhận mọi dự án đã đăng ký. Tái dùng kiểm từng thành phần đường dẫn, descriptor và danh tính sau đọc để chống đổi junction giữa lúc kiểm và mở. Chặn UNC/device/ADS, kiểm tên bí mật trên đường dẫn chuẩn hóa và chốt thống nhất **413** khi quá 512 KiB.
- **Markdown.** Giữ HTML dưới dạng text node. Phân loại URI sau chuẩn hóa, đưa `file:` qua viewer, vô hiệu hóa URL mơ hồ và tài nguyên nhúng ngoài. Bổ sung ca delimiter chưa đóng, danh sách lồng sâu và bảng lớn sát 512 KiB; đặt giới hạn độ sâu/số nút và chuyển phần vượt giới hạn thành văn bản.

### R-03 — Kiểm tra tính khả thi kỹ thuật & tương thích dữ liệu

- **WSL2 — khả thi có điều kiện.** Một `wsl.exe` có thể kiểm digest rồi `exec` đúng CLI Linux dưới cùng lease và timeout, giữ POL-02/POL-03. Phải giữ hai biến thể binding hiện có (`usage` và `--print /usage`), không xuất OAuth thô và không chạy `agy` khi sai danh tính. Chốt ánh xạ lỗi vì gate hiện dùng `77` cho sai digest, `78` cho lỗi probe, còn runner gộp mọi mã khác 0 thành `EXIT_NONZERO`. Chỉ bỏ `agy models` khi catalog v2 còn hạn, đúng `identityRevision` và quyền mới lấy từ `LIVE + VERIFIED entitlementGroups`; kiểm lại identity trước commit. `staleSnapshot` chỉ phục vụ hiển thị. Refresh quota thông thường và yêu cầu quét lại catalog phải có hành vi riêng.
- **Stream — có ca hoàn tất rỗng.** Hiện `exit 0` có thể thành `COMPLETED`; `ERR_CHAT_PROVIDER_NO_OUTPUT` phụ thuộc nhánh text và một chuỗi stderr. Phải đếm **văn bản trợ lý thực phát**, tách activity/checkpoint khỏi nội dung, ghép UTF-8 qua chunk, xử lý dòng cuối thiếu newline và khử trùng delta/final. Kiểm ba ca riêng: chỉ có activity -> lỗi rỗng; có câu trả lời -> lưu đúng một lần qua F5; quota/stop -> giữ đúng trạng thái và checkpoint. Chọn fallback text **trước khi gửi prompt** theo khả năng của đúng binary native/WSL để tránh thực thi lượt ghi hai lần.

### R-04 — Kết luận Gate 7

**`GATE7_BLOCK`.** Trước Grant, Planner cần chốt ba việc: **(1)** sửa phạm vi và mốc GREEN cho checkpoint, Watchdog và tài liệu Portable; **(2)** tách công tắc tự dispatch khỏi phép đánh giá registry cũ; **(3)** đưa các ca từ chối viewer, sai identity và stream rỗng vào tiêu chí nghiệm thu. Rà lại trên SHA mới.
