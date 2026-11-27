<!-- model: Gemini 4 Neon (High); conversation: 4dc48dc0-ea18-4658-8b30-8ad9496f2c8a; read_only_verified: true -->

### Tóm tắt trạng thái rà soát Gate 7 (`TASK-2026-1127-HARNESS-M3-3`)

Do quy chế phiên này chỉ rà soát từ gói bằng chứng đính kèm (**không gọi công cụ**, **không có quyền đọc trực tiếp dữ liệu nguồn**) và gói đầu vào chưa đính kèm nội dung 14 tệp mã nguồn mục tiêu, **Gate 7 chưa thể ký duyệt dựa trên bằng chứng `file:line` thực tế (`R-01: BLOCKER`)**. Các mục `R-02..R-08` dưới đây ghi nhận các rủi ro kiến trúc, ca biên Windows và ranh giới lane suy ra trực tiếp từ đặc tả trong gói đầu vào (chưa kiểm chứng dòng mã nguồn thực tế).

---

### Danh sách Findings (`R-01..R-08`)

#### `R-01` — Thiếu gói bằng chứng mã nguồn đính kèm cho 14 tệp mục tiêu
- **Severity:** `BLOCKER`
- **Claim:** Không thể xác minh trực tiếp dòng mã (`file:line`) của 14 tệp lõi, UI, đóng gói và kiểm thử được yêu cầu cho Gate 7 vì gói bằng chứng đính kèm không chứa trích đoạn mã nguồn và phiên rà soát không được cấp quyền đọc đĩa / gọi công cụ.
- **Evidence:** `USER_REQUEST` (dòng 1: chỉ rà soát từ gói bằng chứng đính kèm, không gọi công cụ, dữ liệu nguồn không cấp quyền; mục *Yêu cầu rà soát Gate 7*: chỉ liệt kê 14 đường dẫn tệp, duy nhất `Tools/AgentHarness/src/core/storage_janitor.mjs:125` được nhắc số dòng trong mô tả mục tiêu).
- **Suggestion:** Đính kèm gói trích đoạn có đánh số dòng (hoặc diff/snapshot đầy đủ của 14 tệp) vào gói bằng chứng để thực hiện lại lượt rà soát Gate 7 có kiểm chứng `file:line` trước khi phê duyệt triển khai.

---

#### `R-02` — Nguy cơ phá hồi quy M2 GUARD (`Ca 6`, `Ca 7`, `Ca 10`), M3.1 (`73/73`), M3.2 (`30/30`) và `clean_room_smoke_test.mjs`
- **Severity:** `RISK`
- **Claim:** Việc gắn siêu dữ liệu đa-VCS (`vcsType`, `vcsRoot`, `stack`) trong `harness_engine.mjs`, viết lại toàn diện `index.html`/`app.js`, và thêm tệp tĩnh mới có nguy cơ làm vỡ hợp đồng xuất hàm của UI (`buildWorkspaceViewModel`, `buildUiActionPayload`), bộ lọc chuỗi cấm của `Ca 6`/`Ca 10`, mã phản hồi HTTP 200 cho tệp tĩnh, hoặc danh sách manifest khi đóng gói Windows Portable.
- **Evidence:** `USER_REQUEST` (mục *Mục tiêu Lát M3.3* — Lane 1 mục 2; Lane 2 mục 1 & 3; chưa kiểm chứng dòng mã trong `harness_engine.mjs`, `server.mjs`, `app.js`, `test-harness-e2e.mjs`, `package_windows.mjs`, `clean_room_smoke_test.mjs` do thiếu nguồn đính kèm).
- **Suggestion:**
  - Chỉ bổ sung trường (`vcsType`, `vcsRoot`, `stack`) theo hướng tương thích ngược (additive), không đổi tên hay xóa trường hiện hữu trong payload của `harness_engine.mjs`.
  - Giữ nguyên chữ ký và ngữ nghĩa đầu ra của `export function buildWorkspaceViewModel` và `export function buildUiActionPayload` trong `app.js`; chạy kiểm tra chuỗi cấm trên toàn bộ `src/public/**`.
  - Cập nhật đồng bộ bảng định tuyến tệp tĩnh trong `server.mjs`, danh sách đóng gói trong `package_windows.mjs` và kiểm tra manifest trong `clean_room_smoke_test.mjs`; chạy đủ `16/16` M2 GUARD, `73/73` M3.1 và `30/30` M3.2 làm tiêu chí bắt buộc.

---

#### `R-03` — Ca biên Windows cho stack Unity: bảo toàn cặp `.meta`/GUID và cô lập `Library`
- **Severity:** `RISK`
- **Claim:** Trên hệ tệp NTFS không phân biệt hoa-thường của Windows, snapshot và đồng bộ 3 chiều (`three_way_sync.mjs`) dễ gặp lỗi xóa nhầm tệp `.meta` (kể cả `.meta` của thư mục), làm sai lệch GUID khi đổi tên khác hoa-thường, hoặc lọt các thư mục/tệp sinh tự động (`Library`, `Temp`, `Logs`, `Obj`, `Build`, `Builds`, `UserSettings`, `.vs`, `*.csproj`, `*.sln`, `*.csproj.lscache`) vào snapshot hoặc vùng đồng bộ; ngoài ra dùng symlink/junction cho `Library` gây hỏng trạng thái khi nhiều lane chạy song song.
- **Evidence:** `USER_REQUEST` (Lane 1 mục 1; mục *Yêu cầu rà soát Gate 7* ý 2; chưa kiểm chứng dòng mã trong `workspace_isolation_a31.mjs` và `three_way_sync.mjs`).
- **Suggestion:**
  - Áp bộ lọc loại trừ đường dẫn không phân biệt hoa-thường thống nhất ở cả tầng snapshot lẫn 3-way sync cho toàn bộ danh sách thư mục/đuôi tệp Unity nêu trên.
  - Bổ sung kiểm tra tính toàn vẹn cặp `<đường_dẫn_tài_nguyên>` ↔ `<đường_dẫn_tài_nguyên>.meta` (cả tệp và thư mục) trước khi áp thay đổi trong 3-way sync; không ghi đè hoặc xóa `.meta` khi tài nguyên gốc còn tồn tại và đối chiếu giữ nguyên GUID.
  - Dựng thư mục `Library` hoàn toàn độc lập theo từng lane (tuyệt đối không tạo symlink/junction), kèm cơ chế báo lỗi tường minh khi gặp khóa tệp từ tiến trình Unity trên Windows (`EBUSY`/`EPERM`).

---

#### `R-04` — Ca biên Windows cho stack Python (`.venv` cô lập) và nhận diện đa-stack Native
- **Severity:** `RISK`
- **Claim:** Trên Windows, môi trường ảo Python `.venv` đặt tệp thực thi trong `Scripts/` và nhúng đường dẫn tuyệt đối vào tệp kích hoạt nên không thể sao chép hoặc liên kết symlink/junction giữa các lane; nếu bộ lọc loại trừ bỏ sót `.venv`, `venv`, `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache` thì 3-way sync sẽ tạo xung đột nhiễu hàng loạt. Đồng thời, kho mã có thể chứa đồng thời dấu hiệu Unity/Python/Native (`CMakeLists.txt`, `Cargo.toml`, `Makefile`), dễ gây nhận diện sai stack trong `startup_doctor.mjs` và `stack_adapter.mjs`.
- **Evidence:** `USER_REQUEST` (Lane 1 mục 1; mục *Yêu cầu rà soát Gate 7* ý 2; chưa kiểm chứng dòng mã trong `startup_doctor.mjs`, `workspace_isolation_a31.mjs`, `vcs_adapter.mjs`).
- **Suggestion:**
  - Loại trừ tuyệt đối `.venv`, `venv`, `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache` tại lớp chuẩn hóa danh sách tệp dùng chung cho snapshot và 3-way sync.
  - Khởi tạo `.venv` mới riêng biệt trong thư mục lane (không copy, không symlink/junction) và phát hiện nhị phân theo quy ước Windows (`Scripts/python.exe`).
  - Quy định thứ tự ưu tiên rõ ràng hoặc cấu trúc siêu dữ liệu hỗ trợ nhận diện chuẩn xác khi dự án lai nhiều stack (Unity + Python + Native).

---

#### `R-05` — Ca biên đóng `RK-031` trong `storage_janitor.mjs`: `rowid` tái sử dụng, chống lặp `readArchives()` và bất biến `verified(catalog)`
- **Severity:** `RISK`
- **Claim:** Khi một batch `timeline_events` quá 14 ngày có cùng `archive_id` đã ở trạng thái `PRUNED` bị nạp lại vào bảng hot, hai lỗi dễ xảy ra: (1) so sánh `isDeepStrictEqual` bao gồm cột khóa tự tăng/nội bộ (`rowid`) sẽ thất bại giả khi SQLite cấp `rowid` mới hoặc tái sử dụng `rowid` cũ; (2) ghi lại mục danh mục archive hoặc ghi đè tệp archive sẵn có sẽ khiến `readArchives()` trả kết quả trùng lặp hoặc làm hỏng bất biến `verified(catalog)`.
- **Evidence:** `USER_REQUEST` (Lane 1 mục 3, dẫn `Tools/AgentHarness/src/core/storage_janitor.mjs:125`; mục *Yêu cầu rà soát Gate 7* ý 2; chưa kiểm chứng các dòng xung quanh dòng 125 do thiếu nội dung tệp).
- **Suggestion:**
  - Chỉ cho phép prune lại các dòng hot khớp `archive_id` đang ở trạng thái `PRUNED` khi đồng thời thỏa 3 điều kiện: (a) tệp archive vật lý trên đĩa tồn tại và vượt qua xác minh danh mục `verified(catalog)`, (b) `eligible(task_id)` hợp lệ, và (c) tập dòng hot khớp tuyệt đối qua `isDeepStrictEqual` với tập bản ghi đọc từ archive sau khi chuẩn hóa/loại bỏ khóa lưu trữ nội bộ (`rowid`) và sắp xếp theo khóa ổn định.
  - Nếu có bất kỳ sai khác nào về số lượng dòng hoặc payload, từ chối prune (fail-closed) thay vì xóa dữ liệu hot.
  - Khi prune an toàn, chỉ xóa các dòng hot đã khớp và **không** chèn thêm bản ghi mới vào catalog hay ghi đè tệp archive cũ, bảo đảm `readArchives()` bất biến và không lặp kết quả.

---

#### `R-06` — Ca biên kiểm thử Headless Edge/Chrome CDP nội sinh trên Windows (`Ca 20b`, Node 24, `0 node_modules`)
- **Severity:** `RISK`
- **Claim:** Khởi chạy trực tiếp `msedge.exe`/`chrome.exe` bằng CDP không qua thư viện ngoài trên Windows dễ để lại tiến trình mồ côi khi test lỗi/timeout, đụng độ cổng gỡ lỗi nếu dùng cổng tĩnh, khóa thư mục hồ sơ tạm khiến dọn dẹp thất bại, hoặc hết thời gian chờ do trình duyệt chưa mở xong WebSocket.
- **Evidence:** `USER_REQUEST` (Lane 2 mục 2; mục *Yêu cầu rà soát Gate 7* ý 2; chưa kiểm chứng hạ tầng test hiện có trong kho).
- **Suggestion:**
  - Khởi chạy với `--headless=new`, `--remote-debugging-port=0`, chỉ lắng nghe `127.0.0.1`, và `--user-data-dir` là thư mục tạm duy nhất cho mỗi lượt chạy; lấy cổng thực tế từ tệp `DevToolsActivePort` hoặc luồng stderr của trình duyệt rồi kết nối bằng `WebSocket` có sẵn của Node 24.
  - Luôn bọc vòng đời trình duyệt trong khối `try/finally` có giới hạn timeout rõ ràng; khi kết thúc phải đóng kết nối CDP, dừng toàn bộ cây tiến trình trên Windows (`taskkill` theo PID cha kèm nhánh con) rồi mới xóa thư mục hồ sơ tạm sau khi tiến trình đã thoát hẳn.
  - Xác minh đủ trong `Ca 20b`: negative DOM assertions (0 node chứa các nhãn/nút kiểm thử nội bộ ở trạng thái mặc định), ngăn `Developer / Audit` chưa render mặc định, tương tác Chat-First thật, SSE `Lanes Realtime` tự hiện khi có worker và tự thu gọn khi xong, tách riêng `Orchestrator Model`/`Effort` và hiển thị có điều kiện của nút `⚡ Fast` theo model Codex.

---

#### `R-07` — Bảo mật UI Chat-First: chống XSS và xác thực luồng SSE trên `127.0.0.1`
- **Severity:** `RISK`
- **Claim:** Giao diện Chat-First hiển thị nội dung hội thoại, tên workspace/nhãn VCS-Stack, sự kiện `Lanes Realtime`, và cảnh báo `SCOPE_CONFLICT` có nguy cơ XSS nếu gán chuỗi động qua `innerHTML`; đồng thời `EventSource` chuẩn trình duyệt không cho phép gắn header xác thực phiên nên dễ dẫn tới giải pháp kém an toàn là đưa khóa cục bộ vào chuỗi truy vấn URL hoặc lưu lộ trong DOM.
- **Evidence:** `USER_REQUEST` (Lane 2 mục 1; mục *Yêu cầu rà soát Gate 7* ý 2; chưa kiểm chứng dòng mã trong `server.mjs`, `index.html`, `app.js`).
- **Suggestion:**
  - Toàn bộ vùng hiển thị dữ liệu động (tin nhắn, nhãn VCS/Stack, tên tài khoản/workspace, trạng thái lane, cảnh báo `SCOPE_CONFLICT`, Role Routing Matrix) phải dựng bằng `document.createElement` và `textContent`, cấm dùng `innerHTML` cho dữ liệu động.
  - Thay `EventSource` bằng `fetch` đọc luồng văn bản SSE tới `/api/events/stream` trên `127.0.0.1` kèm header xác thực phiên và `AbortController` để đóng/kết nối lại sạch sẽ; tuyệt đối không đặt khóa cục bộ vào URL, thuộc tính DOM hay `console.log`.
  - Đảm bảo phần `Developer / Audit` ở trạng thái đóng mặc định là **không dựng vào DOM** (lazy-mount khi người dùng chủ động mở) để vừa giảm bề mặt lộ thông tin nội bộ vừa thỏa tuyệt đối negative DOM assertions của `Ca 20b`.

---

#### `R-08` — Đề xuất ranh giới tệp tách bạch cho Lane 1 và Lane 2 (`<= 6` tệp mã nguồn mới / lane)
- **Severity:** `INFO`
- **Claim:** Để tránh xung đột chỉnh sửa chéo giữa 2 lane và giữ chắc trần cỡ lane `<= 6` tệp mã nguồn mới theo `OL-2026-11-27-A19`, cần phân ranh giới sở hữu tệp không chồng lấn và chốt trước hợp đồng JSON/SSE giữa 2 lane.
- **Evidence:** `USER_REQUEST` (Mục tiêu Lát M3.3 — trần `<= 6` tệp mã nguồn mới / lane theo `OL-2026-11-27-A19`; mục *Yêu cầu rà soát Gate 7* ý 3; chưa kiểm chứng danh sách tệp thực tế trên đĩa do không có quyền đọc nguồn).
- **Suggestion:** Khóa phạm vi sở hữu đề xuất như sau:
  - **Lane 1 (`lane1-harness-m3-3-stacks` — tối đa `2` tệp mới, đạt `<= 6`):**
    - *Tệp mới*: `Tools/AgentHarness/src/core/stack_adapter.mjs`, `Tools/AgentHarness/test/test-m3-3-stacks.mjs` (kiểm thử Unity/Python/Native + hồi quy `RK-031`).
    - *Tệp sửa sở hữu riêng*: `Tools/AgentHarness/src/core/storage_janitor.mjs`, `Tools/AgentHarness/src/core/workspace_isolation_a31.mjs`, `Tools/AgentHarness/src/core/three_way_sync.mjs`, `Tools/AgentHarness/src/core/startup_doctor.mjs`, `Tools/AgentHarness/src/core/vcs_adapter.mjs`, `Tools/AgentHarness/src/core/harness_engine.mjs`.
    - *Cấm chạm*: `Tools/AgentHarness/src/public/**`, `Tools/AgentHarness/src/server.mjs`, `Tools/AgentHarness/scripts/package_windows.mjs`, `Tools/AgentHarness/scripts/clean_room_smoke_test.mjs`, `Tools/AgentHarness/test/test-harness-e2e.mjs`.
  - **Lane 2 (`lane2-harness-m3-3-ui` — tối đa `3` tệp mới, đạt `<= 6`):**
    - *Tệp mới*: tối đa 1–2 tệp tĩnh phụ trợ trong `Tools/AgentHarness/src/public/` (ví dụ `styles.css` và/hoặc mô-đun SSE/UI nhỏ) + 1 tệp kiểm thử Headless CDP `Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs` (`Ca 20b`).
    - *Tệp sửa sở hữu riêng*: `Tools/AgentHarness/src/public/index.html`, `Tools/AgentHarness/src/public/app.js`, `Tools/AgentHarness/src/server.mjs` (chỉ thêm phục vụ tệp tĩnh mới và đấu nối dữ liệu UI/SSE, không sửa logic lõi engine), `Tools/AgentHarness/scripts/package_windows.mjs`, `Tools/AgentHarness/scripts/clean_room_smoke_test.mjs`.
    - *Cấm chạm*: toàn bộ `Tools/AgentHarness/src/core/**`.
  - **Hợp đồng giao diện cần chốt trước khi chạy song song 2 lane:** cấu trúc trường bổ sung `vcsType`/`vcsRoot`/`stack` trả ra từ `harness_engine.mjs`, schema sự kiện SSE `/api/events/stream` cho `Lanes Realtime` và `SCOPE_CONFLICT`, và hợp đồng preset `/api/model-policy`.