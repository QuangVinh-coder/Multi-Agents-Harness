# Plan M4 — Đợt 2 (`M4.1` Live Chat + Diff/Rollback) & Đợt 3 (`M4.2` Power-User & Nhóm 2 đầy đủ) cho Agent Harness

> **TRẠNG THÁI: DRAFT** — Bản thiết kế chi tiết cho Đợt 2 (`M4.1`) và Đợt 3 (`M4.2`) xây nối trực tiếp lên lõi Agent Harness v3 (`0` viết lại agent loop, bọc thẳng `agy.exe`/`codex.exe`/`claude.exe`, giữ nguyên `0 node_modules`), trình Owner đọc và duyệt trong khi Đợt 1 (`TASK-2026-1127-HARNESS-M3-3-UX`) đang chạy — cập nhật 2026-11-27

---

## Context

Sau khi Owner dùng thử bản Windows Portable M3.3 (`OL-2026-11-27-A23`..`A29`), đối chiếu với các harness mã nguồn mở / thương mại trên Internet (Claude Code / OpenCode / Aider / Roo / Cline / Codex App), chúng ta đã chốt triết lý kiến trúc (**`OL-2026-11-27-A28`**):

- **Không tự viết lại LLM agent loop** và **không fork các harness chỉ hỗ trợ Git** (sẽ gãy với Plastic SCM, Unity `.meta`/GUID, và quy trình đa-agent Company Mode + Quota `5h`/`7d` + `⚡ Fast 1.5x` đã vượt `74/74` test).
- Thay vào đó, **bọc trực tiếp CLI của các hãng (`agy.exe`, `codex.exe`, `claude.exe`, và Custom CLI theo `customProviderSchema`)** ngay trên lõi đã kiểm chứng (`three_way_sync.mjs`, `rollback_journal.mjs`, `worker_supervisor.mjs`, `event_stream.mjs`, `vcs_adapter.mjs`, `model_policy.mjs`).
- Sau **Đợt 1 (`TASK-2026-1127-HARNESS-M3-3-UX`, đang chạy)** vá xong 8 điểm UX nền tảng, lộ trình nâng cấp lên mức dùng thật hằng ngày thay IDE Chat chia làm **2 đợt nối tiếp có cổng duyệt Owner ở giữa**:
  - **Đợt 2 (`M4.1` — Dùng thật hằng ngày thay IDE Chat, 2 lane gọn):** Chat Streaming thật từ CLI (`agy`/`codex`/`claude`) theo đúng `Mode`/`Model`/`Effort`/`⚡ Fast 1.5x` + Markdown/Code Block/Copy + nút **Dừng (Stop)** + **Lưu hội thoại bền vững vào SQLite** (F5 không mất) + **Dán ảnh `Ctrl+V` / `@file` / `/slash`** + **Diff Viewer xanh/đỏ & nút Hoàn tác (Rollback) 1 chạm** bọc trên `three_way_sync.mjs` + `rollback_journal.mjs`.
  - **Đợt 3 (`M4.2` — Power-User & Nhóm 2 đầy đủ, 2 lane gọn):** **Live Worker Terminal/Log Drawer** (xem tiến trình từng worker đang chạy theo thời gian thực có che secret) + **Cây thư mục & Pending Changes chỉ đọc** (`cm status` / `git status`) + **Context Meter & Auto-Compact 1 chạm** + **UI cấu hình MCP theo dự án & Custom Agent CLI** + **Biểu đồ Usage Timeline (SVG thuần) & Hộp thoại Command Approval (Duyệt lệnh nguy hiểm)** + đóng backlog `RK-032` (`three_way_sync` TOCTOU).

---

### Files read in full (C80)
- `Tools/AgentHarness/src/db/harness_db.mjs` (374 dòng — schema `user_version = 24`, `messages`, `timeline_events`, `worker_runs`, `account_profiles`)
- `Tools/AgentHarness/src/core/three_way_sync.mjs` (363 dòng — `computeThreeWayPlan`, `executeThreeWayIntegration`, Unity `.meta` audit)
- `Tools/AgentHarness/src/core/rollback_journal.mjs` (710 dòng — `openIntegrationJournal`, `preimages/`, WAL rollback nguyên tử)
- `Tools/AgentHarness/src/core/event_stream.mjs` (116 dòng — SSE ring buffer `2 MiB`, per-client backpressure `512 KiB`, cursor reconnect)
- `Tools/AgentHarness/src/core/worker_supervisor.mjs` (352 dòng — `launch`, `stdio: ['pipe', 'ignore', 'ignore']`, lease & fencing)
- `Tools/AgentHarness/src/core/model_policy.mjs` (232 dòng — `validateCustom`, `customProviderSchema`, `nativeExecutable`, `isolatedCliEnv`)
- `Tools/AgentHarness/src/core/vcs_adapter.mjs` (81 dòng — `detectProjectVcs`, `runVcsCommand` với `shell: false`)
- `Tools/AgentHarness/src/server.mjs` (513 dòng) & `Tools/AgentHarness/src/public/app.js` (1161 dòng)

### Evidence basis (C51)
| Kind | File / Command read | What it says | Step | Supports/contradicts |
|---|---|---|---|---|
| code | `Tools/AgentHarness/src/db/harness_db.mjs:28-264,332-356` | Hiện ở `user_version = 24`; bảng `messages` phục vụ bus nội bộ task/lane, chưa có bảng `chat_messages`/`chat_attachments`/`chat_runs` cho stream live và chưa có bảng MCP/Custom CLI/Command Approval | Đợt 2 (`v25`) & Đợt 3 (`v26`) | Supports |
| code | `Tools/AgentHarness/src/core/worker_supervisor.mjs:257-258` | Đang spawn worker với `stdio: ['pipe', 'ignore', 'ignore']`, chưa nối pipe stdout/stderr ra vòng đệm log đã che secret | Đợt 3 · Lane 3A | Supports |
| code | `Tools/AgentHarness/src/core/three_way_sync.mjs:111-141` & `rollback_journal.mjs:116-182` | Đã có đủ `computeThreeWayPlan` (`B`/`L`/`M`) và WAL `preimages/` rollback nguyên tử; chỉ thiếu API xuất unified diff + nút Rollback trên UI | Đợt 2 · Lane 2A & 2B | Supports |
| code | `Tools/AgentHarness/src/core/event_stream.mjs:45-102` | Đã có SSE `publish`/`attach` kèm backpressure `512 KiB` & cursor replay; tái sử dụng trực tiếp cho `chat-chunk`, `worker-log`, `approval-pending` | Đợt 2 & Đợt 3 | Supports |
| code | `Tools/AgentHarness/src/core/model_policy.mjs:118-160` | Đã có `validateCustom` khóa chặt `dev`/`ino` file `.exe` và cấm `supportsFastMode` lậu; chỉ cần thêm persistence & UI quản lý theo Allowlist của Owner | Đợt 3 · Lane 3A & 3B | Supports |
| code | `Tools/AgentHarness/src/core/vcs_adapter.mjs:21-81` | Đã có `runVcsCommand(vcsType, args, { cwd })` dùng `shell: false` cho cả `cm` (Plastic) và `git` | Đợt 3 · Lane 3A | Supports |

### Owner questions
- Hai câu xác nhận gọn trước khi kích hoạt Đợt 2 sau khi Đợt 1 hoàn tất (không chặn Đợt 1 đang chạy):
  1. **Thứ tự thực thi:** Owner duyệt chạy **Đợt 2 (`M4.1`) trước → nghiệm thu dùng thử → rồi mới chạy Đợt 3 (`M4.2`)** *(Khuyên dùng)*, hay muốn ghép nối tiếp cả Đợt 2 + Đợt 3 liên tục?
  2. **Chính sách Command Approval ở Đợt 3:** Mặc định ở mức **Cân bằng** *(tự chạy lệnh chỉ đọc `cm status`/`git status`/`node --test`, hỏi duyệt UI trước lệnh xóa/cài package/sửa hệ thống)* hay **Hỏi mọi lệnh shell ngoài allowlist**?

---

## Gate 1 — Phạm vi & Phân rã Lane (`<= 6` tệp mới/lane theo `OL-2026-11-27-A19`)

- **Cỡ task:** **LỚN** — tách thành **2 Đợt độc lập**, mỗi Đợt chỉ có **2 Lane tuần tự gọn** (`<= 3` tệp mới/lane, tuân chặt trần chống lặp `<= 6` tệp mới/lane):

### Đợt 2 — `M4.1`: Live Chat CLI + Lưu hội thoại + Đa phương thức (`Ctrl+V`/`@file`/`/slash`) + Diff Viewer & Rollback 1 chạm
- **Lane 2A (`lane1-m4-1-chat-diff-api` — `3` tệp mới + `3` tệp sửa, `Threat Tier: TIER_C`):**
  1. *(Mới)* `Tools/AgentHarness/src/core/chat_stream_runner.mjs` — bọc thực thi live CLI (`agy.exe`, `codex.exe`, `claude.exe`, cộng chế độ mock test determinist) với `shell: false`, truyền đúng `Mode`, `Model`, `Effort`, `⚡ Fast 1.5x`, `Merged Rules & Skills` (Đợt 1), đính kèm ảnh/ngữ cảnh `@file`; phát sự kiện SSE `chat-started`, `chat-chunk`, `chat-tool`, `chat-done`, `chat-aborted` qua `event_stream.mjs`; hỗ trợ hủy sạch tiến trình cây con (`POST /api/chat/stop`).
  2. *(Mới)* `Tools/AgentHarness/src/core/diff_rollback_service.mjs` — tạo unified diff xanh/đỏ giới hạn dung lượng (tối đa `256 KiB`/file, gắn nhãn tệp nhị phân) từ `computeThreeWayPlan` / `preimages/` và cung cấp API rollback 1 chạm an toàn qua `rollback_journal.mjs` (bảo toàn 100% kiểm tra `SKIPPED_OWNER_MODIFIED`, không bao giờ đè sửa tay của Owner).
  3. *(Sửa)* `Tools/AgentHarness/src/db/harness_db.mjs` — nâng schema `user_version = 24 → 25` (hoàn toàn additive, tương thích ngược 100% DB cũ): thêm 3 bảng `chat_messages`, `chat_attachments`, `chat_runs`.
  4. *(Sửa)* `Tools/AgentHarness/src/core/harness_engine.mjs` & `Tools/AgentHarness/src/server.mjs` — thêm các endpoint (đều bắt buộc Bearer Owner + Host Guard):
     - `POST /api/chat/stream` (tạo/nối phiên chat, lưu tin nhắn user vào `chat_messages`, chạy `chat_stream_runner` và lưu phản hồi assistant bền vững)
     - `POST /api/chat/stop` (dừng phiên stream đang chạy theo `runId` / `taskId`)
     - `GET /api/chat/history?taskId=...` (nạp lại trọn vẹn lịch sử tin nhắn + ảnh đính kèm sau F5)
     - `POST /api/chat/attachments` (nhận ảnh dán `Ctrl+V` định dạng `image/png|jpeg|webp`, giới hạn `<= 5 MiB`, kiểm magic bytes thật, lưu trong `<dataDir>/projects/<hash>/attachments/<uuid>.<ext>`, KHÔNG ghi vào thư mục dự án)
     - `GET /api/project/files?q=...&limit=40` (tìm đường dẫn tương đối an toàn trong dự án cho `@file`, lọc bỏ `Library/`, `node_modules/`, `.git/`, `.plastic/`, secret files)
     - `GET /api/lanes/:laneId/diff` & `POST /api/lanes/:laneId/rollback` (xem diff từng file và hoàn tác 1 chạm an toàn)
  5. *(Mới)* `Tools/AgentHarness/test/test-m4-1-chat-diff-api.mjs` — bộ test `RED -> GREEN` cho migration `v24 → v25`, stream SSE + Stop hủy tiến trình thật, persist hội thoại qua đóng/mở DB, kiểm magic bytes + path traversal ảnh `Ctrl+V`, lọc `@file` bỏ secret/Library, xuất diff và rollback 1 chạm (gồm ca `SKIPPED_OWNER_MODIFIED`).

- **Lane 2B (`lane2-m4-1-chat-diff-ui` — `0` tệp mới + `4` tệp sửa, `Threat Tier: TIER_A`):**
  1. *(Sửa)* `Tools/AgentHarness/src/public/index.html` & `styles.css` — giao diện Markdown/Code Block (`Copy` button), dải chip ảnh `Ctrl+V` trên `.composer`, menu gợi ý `@file` và `/slash`, nút **Dừng (Stop)** khi đang stream, và ngăn kéo **Diff Viewer** (dòng thêm màu xanh, dòng xóa màu đỏ, nút **Hoàn tác 1 chạm** có xác nhận).
  2. *(Sửa)* `Tools/AgentHarness/src/public/app.js` — bộ render Markdown/Code **thuần DOM (`document.createElement` + `textContent`, `0 innerHTML` chống XSS tuyệt đối)**, tự khôi phục lịch sử chat từ `GET /api/chat/history` khi F5 hoặc chuyển phiên bên Sidebar, lắng nghe `paste` ảnh `Ctrl+V`, popover `@file` + `/plan` `/review` `/status` `/compact`, và tích hợp Diff Viewer + Rollback trong `Lanes Realtime`.
  3. *(Sửa)* `Tools/AgentHarness/test/test-m4-1-ui-cdp.mjs` (hoặc mở rộng `Ca 21b` trong `test-m3-3-ui-cdp.mjs`) — kiểm DOM thật trên Edge/Chrome Headless CDP: gửi tin nhắn stream từng chunk + render code block + bấm Copy + bấm Stop, tải lại trang (`Page.reload`) xác nhận hội thoại còn nguyên, dán ảnh + gõ `@` và `/` hiện popover, mở Diff Viewer thấy dòng xanh/đỏ và bấm Rollback 1 chạm.

---

### Đợt 3 — `M4.2`: Power-User & Nhóm 2 đầy đủ (Live Worker Log, Pending Changes, Context Meter, MCP/Custom CLI, Usage Chart, Command Approval)
- **Lane 3A (`lane1-m4-2-power-api` — `3` tệp mới + `4` tệp sửa, `Threat Tier: TIER_C`):**
  1. *(Mới)* `Tools/AgentHarness/src/core/worker_log_streamer.mjs` — thu `stdout`/`stderr` từ `worker_supervisor.mjs` vào vòng đệm + tệp log giới hạn dung lượng (`<= 2 MiB`/run), **bắt buộc qua bộ lọc che secret** (tái sử dụng mẫu `scan-secrets` cho Bearer/API key/Mongo URI/token) trước khi ghi đĩa và phát SSE `worker-log`.
  2. *(Mới)* `Tools/AgentHarness/src/core/power_ops_service.mjs` — gom 4 dịch vụ lõi Nhóm 2:
     - **Read-Only VCS & File Tree:** bọc `vcs_adapter.mjs` với allowlist chỉ đọc cứng (`cm status --short`, `git status --porcelain`, **cấm tuyệt đối** mọi lệnh ghi `checkin`/`commit`/`push`/`undo`/`reset`).
     - **Context Meter & Auto-Compact:** ước lượng ngân sách ngữ cảnh theo `chat_messages` + `mergedRules`, tóm tắt phiên sang bản nén trong bảng `chat_compactions` khi Owner bấm `/compact` hoặc chạm ngưỡng `80%`.
     - **Per-Project MCP & Custom CLI Store:** lưu cấu hình MCP theo `project_id` và Custom CLI đi qua đúng `validateCustom` (`model_policy.mjs:118`, khóa `dev`/`ino` `.exe`, cấm shell wrapper `.cmd`/`.bat`/`.ps1`).
     - **Command Approval Queue & Usage Timeline Aggregator:** hàng đợi phê duyệt lệnh nguy hiểm (Allow once / Allow session / Deny) và tổng hợp chuỗi thời gian token/duration/cost từ `timeline_events` + `usage_probe_snapshots`.
  3. *(Sửa)* `Tools/AgentHarness/src/db/harness_db.mjs` — nâng schema `user_version = 25 → 26` (additive): thêm `chat_compactions`, `project_mcp_servers`, `custom_cli_providers`, `command_approvals`.
  4. *(Sửa)* `Tools/AgentHarness/src/core/worker_supervisor.mjs`, `three_way_sync.mjs` (đóng `RK-032` TOCTOU nếu còn), `harness_engine.mjs`, `server.mjs` — nối endpoint API cho Live Log (`GET /api/workers/:runId/logs`), Pending Changes (`GET /api/project/vcs-status`), Compact (`POST /api/chat/compact`), MCP/Custom CLI (`GET/POST/DELETE /api/project/mcp`, `GET/POST/DELETE /api/custom-providers`), Usage Chart (`GET /api/analytics/usage-timeline`), và Command Approval (`GET/POST /api/approvals/commands`).
  5. *(Mới)* `Tools/AgentHarness/test/test-m4-2-power-api.mjs` — bộ test `RED -> GREEN` kiểm che secret trên Live Worker Log, chặn lệnh VCS ghi (`checkin`/`push`/`undo`), Context Compact giữ lịch sử gốc, Custom CLI chặn `.bat`/`.ps1`/symlink, và Command Approval chặn chạy khi chưa Allow / chạy sạch khi Allow.

- **Lane 3B (`lane2-m4-2-power-ui` — `0` tệp mới + `4` tệp sửa, `Threat Tier: TIER_A`):**
  1. *(Sửa)* `Tools/AgentHarness/src/public/index.html`, `styles.css`, `app.js` — bổ sung gọn vào Shell hiện có (không làm rối bố cục Chat-First):
     - Bấm vào worker trong `Lanes Realtime` mở **Live Log Drawer** chạy theo thời gian thực + nút Tạm dừng cuộn / Sao chép log.
     - Tab **Tệp & Thay đổi** (Pending Changes chỉ đọc từ Plastic/Git) đặt gọn trong Drawer phải.
     - Thanh **Context Meter (`%`) + nút Nén ngữ cảnh (`/compact`)** cạnh thanh trạng thái composer.
     - Mục cấu hình **MCP & Custom CLI** trong panel Cài đặt/Rules.
     - Biểu đồ đường/cột **Usage Timeline (SVG thuần `document.createElementNS`, `0` thư viện ngoài)** đặt ngay trong trang `Accounts & Usage`.
     - **Command Approval Modal** bật tức thời qua SSE khi có lệnh cần Owner xác nhận (Cho phép 1 lần / Từ chối).
  2. *(Sửa)* `Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs` (bổ sung `Ca 22b`) — kiểm DOM thật Edge/Chrome CDP cho cả 6 giao diện Power-User trên, chạy đủ hồi quy + xuất bản Windows Portable `FINAL_RELEASE` mới.

- **TUYỆT ĐỐI KHÔNG CHẠM TRONG CẢ ĐỢT 2 & ĐỢT 3:** `Assets/**`, `Packages/**`, `ProjectSettings/**`, `.agents/skills/unity-2d-project-guardian/**`, `AGENTS.md`, `.agents/rules/**`.

---

## Các phương án đề xuất (Cỡ LỚN — 2 phương án thật)

1. **Phương án A (Khuyên dùng — Triển khai tuần tự Đợt 2 `M4.1` → Owner dùng thử nghiệm thu → Đợt 3 `M4.2`, mỗi đợt 2 lane gọn `<= 3` tệp mới/lane):**
   - Dùng được ngay tính năng giá trị cao nhất (**Live Chat Streaming + Markdown + Persist + `Ctrl+V`/`@file` + Diff/Rollback**) sau Đợt 2; thu phản hồi thực tế trước khi mở Đợt 3; rủi ro thấp, bảo toàn `100%` test hồi quy và kiểm soát chặt `TIER_C`.
2. **Phương án B (Gộp Đợt 2 + Đợt 3 thành 1 đợt chạy liền 4 lane rồi mới giao Owner):**
   - Phản hồi chậm hơn, khó khoanh vùng lỗi UX nếu có thay đổi bố cục ở Đợt 2 ảnh hưởng sang Đợt 3.

---

## Phản biện 5 giai đoạn (CE-03)

1. **Biên dịch & phụ thuộc:** 100% Node.js 24 ESM + `node:sqlite` + HTML/CSS/SVG thuần (`0` `node_modules` ngoài); đóng gói Windows Portable giữ nguyên `package_windows.mjs` gọn nhẹ.
2. **Dữ liệu serialize & wiring:** Migration SQLite tuần tự `v24 → v25 → v26` chỉ dùng `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE ADD COLUMN` (chưa bao giờ drop cột/bảng); không phá vỡ DB của bản M3.3 Portable khi nâng cấp tại chỗ.
3. **Runtime & Tài nguyên:** SSE giữ chặt giới hạn `clientLimit = 512 KiB` & `ringLimit = 2 MiB`; Live Worker Log giới hạn `2 MiB`/run + cắt đầu vòng đệm tránh tràn RAM; `POST /api/chat/stop` dùng `taskkill /T /PID` trên Windows (`shell: false`) để không để lại tiến trình con mồ côi.
4. **Authority & Bảo mật (`TIER_C`):**
   - Bộ render Markdown thuần DOM (`0 innerHTML`, chặn link `javascript:`/`data:`).
   - Ảnh dán `Ctrl+V` kiểm tra magic bytes PNG/JPEG/WebP thật + giới hạn `5 MiB` + lưu ngoài thư mục dự án.
   - Live Worker Log che toàn bộ chuỗi secret trước khi lưu hoặc phát SSE.
   - Read-Only VCS khóa cứng allowlist chỉ đọc (tuyệt đối không chạy `cm checkin`/`cm undo`/`git commit`/`git push`).
   - Custom CLI đi qua `validateCustom` khóa `dev`/`ino` `.exe` thật.
5. **Bảo trì & mở rộng:** Chia 2 đợt × 2 lane độc lập (API/DB tách khỏi UI/CDP), giữ nguyên 3 chốt chống lặp (`<= 6` file mới/lane, khóa CTO sau `QA_PASS`, tự phân xử tại `Escalation Cap = 2`).

---

## Edge cases

| Case | Input / State | Rule | Expected |
|---|---|---|---|
| `EC-M4-01` | Đang stream CLI trả lời dở thì bấm **Dừng (Stop)** hoặc đóng tab | `POST /api/chat/stop` giết cây tiến trình con + ghi trạng thái `ABORTED` | Tiến trình con thoát sạch `< 2s`, phần text đã stream vẫn lưu trong `chat_messages` |
| `EC-M4-02` | F5 hoặc đóng/mở lại Windows Portable khi đang có lịch sử chat + ảnh | Đọc `chat_messages` & `chat_attachments` từ SQLite `v25` | Khôi phục đầy đủ đoạn chat, code block và ảnh đính kèm |
| `EC-M4-03` | Dán file giả mạo đuôi `.png` chứa HTML/script hoặc ảnh `> 5 MiB` | Kiểm magic bytes thật + giới hạn dung lượng | Trả `400 ERR_INVALID_ATTACHMENT`, không ghi tệp nào ra đĩa |
| `EC-M4-04` | AI trả lời chứa `<img src=x onerror=alert(1)>` hoặc `[click](javascript:alert(1))` | Pure DOM Markdown renderer (`textContent`, chỉ cho `http:`/`https:`) | Hiển thị dạng văn bản an toàn, `0` script thực thi |
| `EC-M4-05` | Owner đã sửa tay 1 file trên Main rồi bấm **Hoàn tác 1 chạm** trên Diff Viewer | Kế thừa nguyên tắc `rollback_journal.mjs` (`SKIPPED_OWNER_MODIFIED`) | Chỉ hoàn tác file chưa bị Owner sửa tay; báo rõ file bị giữ nguyên để tránh mất công Owner |
| `EC-M4-06` | Worker in ra biến môi trường hoặc `Bearer ...` / `sk-...` lên stdout | `worker_log_streamer.mjs` lọc secret trước khi lưu và phát SSE | Chuỗi nhạy cảm bị thay thành `[REDACTED]`, `0` secret rò ra log hoặc UI |
| `EC-M4-07` | Custom CLI trỏ tới `.bat`/`.ps1` hoặc symlink tráo tệp | `validateCustom` (`model_policy.mjs:118`) | Chặn `403 ERR_CUSTOM_PROVIDER_NOT_ALLOWED` |

---

## Tiêu chí nghiệm thu đo được (`CE-09`)

| AC | Đợt / Lane | Hành vi | Đo bằng | Ngưỡng đạt | Cách kiểm | Bằng chứng |
|---|---|---|---|---|---|---|
| `AC-M4-01` | Đợt 2 · 2A+2B | Chat Streaming thật qua CLI (`Mode`/`Model`/`Effort`/`Fast`) + render Markdown/Code + Copy + Stop hủy tiến trình con | `test-m4-1-chat-diff-api.mjs` + CDP `Ca 21b` | Stream chunk `< 200ms` từ mock/live; Stop thoát sạch `< 2s`; `0` XSS | Node test + CDP | Test log |
| `AC-M4-02` | Đợt 2 · 2A+2B | Hội thoại & ảnh `Ctrl+V` lưu SQLite `v25`, F5/khởi động lại giữ nguyên 100% | `test-m4-1-chat-diff-api.mjs` + CDP `Ca 21b` | `100%` tin nhắn + attachment còn nguyên sau `Page.reload` | Node test + CDP | Test log |
| `AC-M4-03` | Đợt 2 · 2A+2B | Gõ `@file` gợi ý file dự án (lọc bỏ `Library/` & secret) và `/slash` chạy lệnh nhanh | `test-m4-1-chat-diff-api.mjs` + CDP `Ca 21b` | `0` tệp `.env`/key lọt vào gợi ý; chọn chèn vào composer đúng | Node test + CDP | Test log |
| `AC-M4-04` | Đợt 2 · 2A+2B | Diff Viewer hiện dòng thêm/xóa xanh-đỏ + Rollback 1 chạm tôn trọng `SKIPPED_OWNER_MODIFIED` | `test-m4-1-chat-diff-api.mjs` + CDP `Ca 21b` | Diff khớp thực tế; rollback khôi phục nguyên vẹn không đè file Owner | Node test + CDP | Test log |
| `AC-M4-05` | Đợt 3 · 3A+3B | Live Worker Log Drawer chạy realtime có che `[REDACTED]` secret + giới hạn `2 MiB`/run | `test-m4-2-power-api.mjs` + CDP `Ca 22b` | `0` secret lọt ra log/SSE; UI cuộn mượt | Node test + CDP | Test log |
| `AC-M4-06` | Đợt 3 · 3A+3B | Cây thư mục & Pending Changes chỉ đọc (Plastic/Git) + Context Meter & `/compact` 1 chạm | `test-m4-2-power-api.mjs` + CDP `Ca 22b` | Cấm 100% lệnh VCS ghi; nén phiên giữ bản gốc audit | Node test + CDP | Test log |
| `AC-M4-07` | Đợt 3 · 3A+3B | Cấu hình MCP theo dự án + Custom CLI qua `validateCustom` + Biểu đồ Usage SVG + Command Approval Modal | `test-m4-2-power-api.mjs` + CDP `Ca 22b` | Chặn `.bat`/`.ps1`/symlink; Approval chặn lệnh khi Deny | Node test + CDP | Test log |
| `AC-M4-08` | Cả 2 Đợt | Bảo toàn 100% hồi quy M2/M3.1/M3.2/M3.3/UX + đóng gói Windows Portable `FINAL_RELEASE` | Full suites + Clean-Room | `100% PASS`, `scan-secrets 0/0`, `validate-control-plane FAIL=0 WARN=0` | `node --test` + smoke | Smoke JSON |

---

## Gate 7 — Kế hoạch rà soát độc lập trước Pha 2

- Trước khi mở khóa `IN_PROGRESS` cho Đợt 2 (`M4.1`), chạy 1 lượt `RESEARCHER` độc lập chỉ đọc (`Gemini 4 Neon High`, `read_only_verified: true`) rà 4 rủi ro lõi: (1) hủy cây tiến trình con Windows khi bấm Stop + chống zombie CLI; (2) tương thích nâng cấp DB `v24 → v25` không đụng dữ liệu M3.2/M3.3; (3) chặn tuyệt đối XSS/path traversal trên Markdown & `Ctrl+V` ảnh; (4) hợp đồng Rollback 1 chạm không xung đột với `three_way_sync.mjs` & `RK-032`.

---

## Recommended model/effort per milestone (Delegation Briefs — `CPG-02` / `model-policy.json`)

| Đợt / Lane / Slot | Vai trò | Provider / Model / Effort | Fast 1.5x | `maxTurns` | Phạm vi |
| --- | --- | --- | --- | --- | --- |
| `S1` | **ORCHESTRATOR** | `Antigravity` — `Gemini 4 Neon (High)` | — | Phiên chính | Điều phối Gate 7, mở khóa từng đợt, chạy kiểm thử Host Shell, tích hợp & xuất Windows Portable |
| `M4-R` | **RESEARCHER (Gate 7)** | `Antigravity` — `Gemini 4 Neon (High)` | — | `1` *(chỉ đọc)* | Rà rủi ro kỹ thuật cho Đợt 2 (`M4.1`) và Đợt 3 (`M4.2`) trước khi mở khóa ghi |
| `2A-S3` | **EXECUTOR (Đợt 2 · Lane 2A)** | `Codex` — `gpt-6.2-sol (high)` | BẬT | `3` | `chat_stream_runner.mjs`, `diff_rollback_service.mjs`, `harness_db.mjs` (`v25`), `harness_engine.mjs`, `server.mjs`, `test-m4-1-chat-diff-api.mjs` |
| `2A-S4` | **TESTER (Đợt 2 · Lane 2A)** | `Codex` — `gpt-6.2-sol (high)` *(khác `authorLineage`)* | BẬT | `2` | Kiểm độc lập Lane 2A (`TIER_C`: Stop/Attachment/Rollback/DB v25), ký `company-qa PASS` |
| `2A-S5` | **CTO (Đợt 2 · Lane 2A)** | `Codex` — `gpt-6.2-astra (medium)` | BẬT | `2` | Chấm G1–G10, ký `company-cto APPROVE` |
| `2B-S3` | **EXECUTOR (Đợt 2 · Lane 2B)** | `Codex` — `gpt-6.2-sol (high)` | BẬT | `3` | `index.html`, `styles.css`, `app.js`, CDP `Ca 21b` |
| `2B-S4` | **TESTER (Đợt 2 · Lane 2B)** | `Codex` — `gpt-6.2-sol (high)` *(khác `authorLineage`)* | BẬT | `2` | Kiểm độc lập Lane 2B (Markdown XSS, F5 persist, `Ctrl+V`, `@file`, Diff/Rollback CDP) |
| `2B-S5` | **CTO (Đợt 2 · Lane 2B)** | `Codex` — `gpt-6.2-astra (medium)` | BẬT | `2` | Chấm G1–G10, ký `company-cto APPROVE` |
| `3A-S3` | **EXECUTOR (Đợt 3 · Lane 3A)** | `Codex` — `gpt-6.2-sol (high)` | BẬT | `3` | `worker_log_streamer.mjs`, `power_ops_service.mjs`, `harness_db.mjs` (`v26`), `worker_supervisor.mjs`, `three_way_sync.mjs`, `server.mjs`, `test-m4-2-power-api.mjs` |
| `3A-S4` | **TESTER (Đợt 3 · Lane 3A)** | `Codex` — `gpt-6.2-sol (high)` *(khác `authorLineage`)* | BẬT | `2` | Kiểm độc lập Lane 3A (`TIER_C`: Secret redaction, VCS read-only, Custom CLI `dev`/`ino`, Approval) |
| `3A-S5` | **CTO (Đợt 3 · Lane 3A)** | `Codex` — `gpt-6.2-astra (medium)` | BẬT | `2` | Chấm G1–G10, ký `company-cto APPROVE` |
| `3B-S3` | **EXECUTOR (Đợt 3 · Lane 3B)** | `Codex` — `gpt-6.2-sol (high)` | BẬT | `3` | `index.html`, `styles.css`, `app.js`, CDP `Ca 22b` |
| `3B-S4` | **TESTER (Đợt 3 · Lane 3B)** | `Codex` — `gpt-6.2-sol (high)` *(khác `authorLineage`)* | BẬT | `2` | Kiểm độc lập Lane 3B (Live Log, Pending Changes, Context Meter, MCP/Custom CLI, SVG Chart, Approval Modal) |
| `3B-S5` | **CTO (Đợt 3 · Lane 3B)** | `Codex` — `gpt-6.2-astra (medium)` | BẬT | `2` | Chấm G1–G10, ký `company-cto APPROVE` |
