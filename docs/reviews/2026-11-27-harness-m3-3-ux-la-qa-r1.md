# QA R1 · LA-S4 · `TIER_C` (`TASK-2026-1127-HARNESS-M3-3-UX-LA`)

- **Ticket:** `TASK-2026-1127-HARNESS-M3-3-UX-LA`
- **Candidate Revision:** `5c6deb5a7ce2da802eb513182474659c2e124fc602a169c40df635c82f640b37`
- **Tester:** `la-s4-tester` (`Codex gpt-6.2-sol high`, `--read-only`, `thread: 01a21d9e-0190-70a2-9802-e5b071947528`)
- **Verdict:** `QA_FAIL` (Frozen Finding Set `F-01..F-07`)

| Tiêu chí | Kết quả Lane A | Bằng chứng |
|---|---|---|
| `AC-UX-01` · Windows Folder Picker | PASS | Script PowerShell tĩnh, `shell: false`, yêu cầu Owner Bearer. Fixture xác nhận khi hủy trả `cancelled: true`, `path: null`. |
| `AC-UX-02` · Remote Web, QR, daemon, KeepAwake | FAIL | Mặc định bind `127.0.0.1`. QR thuần JS sinh đường vẽ từ tọa độ số. Daemon và KeepAwake kiểm action, chạy với `shell: false`. Ranh giới Remote còn `F-01` đến `F-03`. |
| `AC-UX-03` · Tự tạo `authDir` | FAIL | Fixture mặc định tạo được profile và chặn traversal. Đường dẫn thực tế có thể thoát khỏi thư mục profile dự kiến (`F-04`). |
| `AC-UX-04` · Accounts & Usage | FAIL | Gom đúng theo agent và trả `null` khi thiếu số quota. Discovery và refresh còn thiếu (`F-05`). |
| `AC-UX-05` · Merge Rules & Skills | FAIL | Đường merge chỉ đọc, giữ hai mục trùng tên và gắn `overlap`. API cũ giữ `rulesCount` và `skillsCount`. Nội dung chưa đi vào ngữ cảnh agent (`F-06`). |
| Xóa session | FAIL | Chặn `409` cho task/lane đã tích hợp và worker `RESERVED`, `RUNNING`, `START_UNKNOWN`. Còn kết quả duyệt từ xa tham chiếu session đã xóa (`F-07`). |
| `AC-UX-08` · Hồi quy và Portable | PASS hồi quy | Host Shell ghi nhận cú pháp `4/4`, UX API `7/7`, Stacks `17/17`, M3.2 `30/30`, CDP `6/6`, M2 `16/16` và Clean-Room PASS. |

## Frozen Finding Set · Vòng 1
- **F-01 · OPEN · Security · Allowlist có ngoại lệ cho public host:** `server.mjs:327`, `harness_ux_helpers.mjs:229`, `test-m3-3-ux-api.mjs:262`. Bỏ ngoại lệ public host (`system.allowedHosts` chấp nhận `machine.example`), chỉ cho loopback + Tailscale `100.64.0.0/10` + Private LAN RFC1918 (`10/8`, `172.16/12`, `192.168/16`).
- **F-02 · OPEN · Required · Điện thoại mới quét QR không vào được màn hình đăng nhập:** `server.mjs:337`, `test-m3-3-ux-api.mjs:231`. Cho phép static UI (`GET /`, `/index.html`, `/app.js`, `/styles.css`) và `POST /api/auth/login` trên Remote Host (chỉ khi `remoteWebAccess.enabled === true` và Host nằm trong allowlist Tailscale/LAN), trong khi mọi `/api/*` khác vẫn khóa cứng `requireOwner(token)`.
- **F-03 · OPEN · Required · Folder Picker trì hoãn việc tắt Remote:** `server.mjs:220`. Thay `spawnSync` chặn event loop 120s bằng `spawn` bất đồng bộ với cùng script PowerShell tĩnh, `shell: false`, timeout hủy tiến trình sạch.
- **F-04 · OPEN · Security · Auto-create chấp nhận thư mục gốc đã đổi đích (junction escape):** `harness_engine.mjs:2850`. Cố định thư mục auto-create dưới `<dataDir>/profiles` thật (dùng `lstatSync` kiểm toàn chuỗi từ `dataDir` tới `profiles` và thư mục con không phải symlink/junction, rồi xác nhận `realpathSync.native` nằm trong `realpathSync.native(dataDir)` và trong `authRoots`).
- **F-05 · OPEN · Required · Discovery và refresh chưa bao phủ toàn bộ tài khoản:** `harness_engine.mjs:2530,2557,2824`. Khi `refresh=1` làm mới cả snapshot của các profile đăng ký trong `account_profiles` (thay vì chỉ đọc snapshot hết hạn cũ từ SQLite) và trả đầy đủ danh sách các workspace Codex (`account_pool` + live probe + registered profiles) phân rõ theo agent (`codex`, `antigravity`, `claude`).
- **F-06 · OPEN · Required · Merge chỉ gộp danh mục, chưa truyền vào ngữ cảnh agent:** `harness_ux_helpers.mjs:10`, `harness_engine.mjs:374,2670`. Bảo đảm `project_context_json` / `systemInstructionBrief` (và prompt truyền cho worker khi dispatch) chứa rõ danh sách & tóm tắt luật/skill đã merge (`inheritGlobalCore`, `core/*`, `project/*`, và ghi chú cả hai nguồn khi trùng tên theo `OL-2026-11-27-A26`).
- **F-07 · OPEN · Required · Kết quả duyệt từ xa còn trả task đã xóa:** `harness_engine.mjs:1049,2173`. Trong cùng giao dịch `deleteSessionTask`, xóa/vô hiệu hóa các dòng `remote_approvals` tham chiếu tới `task_id` hoặc các `grant_id`/`lane_id` thuộc task bị xóa.

`QA_VERDICT: QA_FAIL`
