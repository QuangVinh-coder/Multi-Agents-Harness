# Plan Chuẩn hóa Coding/Comment & Refactor Cây 3 Gốc MVC (`R0–R4` trước `M4.1`, `R5–R9` hậu `M4.1`)

> **TRẠNG THÁI: ACTIVE** — Plan chuẩn hóa bộ luật Node.js ESM (`JSCC`) + Comment tiếng Việt (`VCS-01..10`), chuyển sang cây 3 gốc MVC (`models/`, `views/`, `controllers/` + `src/server.mjs`), sửa fixture CDP, mở khóa self-hosting Portable mở dự án B (`R0–R4` trước `M4.1`, `R5–R9` & thu hồi đường dẫn cũ sau `M4.1`) — đã duyệt Pha 2 (`OL-2026-11-28-A03`) ngày 2026-11-28

---

## Context

Sau khi nghiệm thu Đợt 1 UX M3.3 và tách độc lập `Multi-Agents-Harness` sang `D:\Multi-Agents-Harness` (`OL-2026-11-27-A30`), Owner yêu cầu chuẩn hóa coding convention, design pattern, cấu trúc thư mục MVC và comment tiếng Việt học từ dự án `Do an 3` để dễ đọc và review (`OL-2026-11-27-A31`).

**Cập nhật theo `OL-2026-11-30-X44`.** Mặc định đang dùng là `harness-default`. Phần tương thích của R-08 được giữ bằng việc chuẩn hóa mã preset cũ khi đọc cấu hình hoặc grant đã lưu. Bộ luật chung dùng chuẩn và lệnh từ chính dự án đang mở.

Qua khảo sát mã nguồn thật (`11,390` dòng trên `25` tệp trong `Tools/AgentHarness/src/`, chỉ có `16` dòng `//` trên `4` tệp; 2 God Files chính `harness_engine.mjs` `3,212` dòng và `app.js` `1,763` dòng; `src/core/` đổ phẳng `20` tệp) và lượt phản biện độc lập chỉ đọc của **Codex `gpt-6.2-astra` (`high`)** (`OL-2026-11-28-A01`, báo cáo lưu tại `docs/research/2026-11-28-plan-harness-mvc-refactor-r0-r4/research-00-astra-high-architecture-review.md`), Owner đã chốt (`OL-2026-11-28-A02`):

1. **Cây đích 3 gốc MVC:** `src/server.mjs` + `src/models/` (chia 2 nhánh con `orchestration/` & `workspace/`) + `src/views/` + `src/controllers/` (tách rõ nhánh `browser/`). Tổng cộng `36` tệp sản phẩm gọn sau khi hoàn tất toàn bộ `R0–R9`, không over-engineer thêm 8 thư mục ngang cấp hay 5 Repository làm rách giao dịch SQLite đồng bộ.
2. **Thứ tự thực thi — Phương án 1 (Self-Hosting sẵn sàng sau M4.1):**
   - **Giai đoạn 1 (`R0 → R4` — thực thi TRƯỚC `M4.1`):** Chốt chuẩn code/comment & scanner tối giản, sửa fixture CDP, tách Runtime/DB/SSE, tách HTTP/Remote Controller, tách Views và tách Browser Controllers (tách `app.js` `1,763` dòng thành 5 tệp gọn), đồng thời mở khóa khả năng **Portable ở thư mục A mở và điều khiển dự án B (`D:\Multi-Agents-Harness`)**.
   - **Giai đoạn 2 (`M4.1`):** Thực thi Đợt 2 (`docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md`) thẳng lên cây 3 gốc MVC mới → đóng gói bản **Windows Portable Production** ngoài repo (dùng `.portable` hoặc `HARNESS_DATA_DIR` riêng) để Owner dùng chính Harness sửa tiếp Harness.
   - **Giai đoạn 3 (`R5 → R9` + Đợt thu hồi đường dẫn cũ — hậu `M4.1`):** Di chuyển nốt phần còn lại của `src/core/` sang `models/`, rồi thu hồi toàn bộ đường dẫn chuyển tiếp cũ qua cơ chế xóa có kiểm chứng manifest/hash. Xác định lane theo chức năng thực tế của module trước khi giao việc.

---

## Gate 0 — Evidence basis (`C51`), Read depth (`C80`) & Owner questions

### Files read in full (C80)
- `docs/STATUS.md` (33 dòng), `docs/CONTEXT_CONTINUITY.md` (51 dòng), `docs/RISK_REGISTER.md` (9 dòng)
- `docs/plans/README.md` (17 dòng), `docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md` (173 dòng)
- `docs/owner-log/2026-11.md` (703+ dòng, đến `OL-2026-11-28-A02`)
- `Tools/AgentHarness/src/server.mjs` (697 dòng)
- `Tools/AgentHarness/src/db/harness_db.mjs` (374 dòng)
- `Tools/AgentHarness/src/core/data_dir_resolver.mjs` (245 dòng)
- `Tools/AgentHarness/src/core/instance_lock.mjs` (235 dòng)
- `Tools/AgentHarness/src/core/profile_broker.mjs` (303 dòng)
- `Tools/AgentHarness/scripts/package_windows.mjs` (112 dòng)
- `Tools/AgentHarness/scripts/clean_room_smoke_test.mjs` (196 dòng)
- `Tools/AgentHarness/package.json` (12 dòng)
- `.agents/config/model-policy.json` (137 dòng), `.agents/rules/team-workflow.md` (141 dòng), `.agents/rules/company-workflow.md` (66 dòng)
- `D:\UnityProject\Do an 3\Do an 3\.agents\rules\coding-convention.md` (`UCC-01..37`) & `vietnamese-comment-standard.md` (`VCS-01..10`)
- Báo cáo phản biện độc lập trên toàn bộ 31 tệp JS/ESM: `docs/research/2026-11-28-plan-harness-mvc-refactor-r0-r4/research-00-astra-high-architecture-review.md`
- Đọc trực tiếp vùng trọng yếu đã xác minh dòng (`C80` bổ sung sau Gate 7): `Tools/AgentHarness/src/core/harness_engine.mjs:2614,2715-2765,2910-2960`, `Tools/AgentHarness/src/core/harness_supervisor.mjs:95-120`, `Tools/AgentHarness/src/public/app.js:495-540,1045-1085,1735-1763`, `Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs:1-120,515-540,815-1060`, `Tools/AgentHarness/test/test-harness-e2e.mjs:365-390`, `Tools/AgentHarness/test/test-m3-3-ux-api.mjs:680-705`, `.agents/skills/agent-orchestrate/scripts/company_merge.mjs:230-290,635-690`.

### Evidence basis
| Kind | File read | What it says | Step | Supports/contradicts |
|---|---|---|---|---|
| code | `Tools/AgentHarness/src/core/harness_engine.mjs:2722-2761,2923-2960` | Engine trả về Facade 40+ hàm; `createOrchestration` khóa cứng `projectId = hashProjectRoot(realpath(repoRoot))` và trả `ERR_PROJECT_MISMATCH` nếu UI mở dự án khác | `R1` | Supports |
| code | `Tools/AgentHarness/src/db/harness_db.mjs:302-312,332-356` | `withImmediateTransaction` commit đồng bộ; DB ở `user_version = 24` và từ chối `version > 24` (`ERR_HARNESS_SCHEMA_TOO_NEW`) | `R1` | Supports |
| code | `Tools/AgentHarness/src/server.mjs:35-41,93-107,339-424,429-565` | `staticFiles` chỉ có 4 đường dẫn cứng; `readBody` trần `1 MiB`; `handle` giữ thứ tự Host/Remote → Login → Static → Auth → Orchestration; `BUNDLED_DEFAULT_POLICY` dài 138 dòng | `R2`, `R3` | Supports |
| code | `Tools/AgentHarness/src/public/app.js:498-540,1759-1763` | `mount()` gom toàn bộ state, mạng, SSE, panel; guard `typeof document !== 'undefined'` cho Node import view model | `R3`, `R4` | Supports |
| code | `Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs:36-47` | Khi nhánh thiếu `package_windows.mjs`, `fixtureSourceRoot` copy `src`/`scripts` từ `main` và chỉ phủ `src/public` của nhánh → dễ test lệch backend/frontend | `R0` | Supports |
| code | `.agents/skills/agent-orchestrate/scripts/company_merge.mjs:266,656-677` | `inspect()` cấm thiếu file baseline (`Missing granted baseline file`); `company-integrate` hiện không hỗ trợ xóa file cũ trên cây chính | `R1–R4`, Hậu `M4.1` | Supports |
| code | `Tools/AgentHarness/src/core/data_dir_resolver.mjs:207-227` & `instance_lock.mjs:9,89-120` | Hỗ trợ `.portable` và `HARNESS_DATA_DIR` để tách sạch Production vs Dev/Test; `listenOnDynamicPort` tự thử dải `4790..4799` | Self-Hosting | Supports |
| code | `Tools/AgentHarness/scripts/package_windows.mjs:10-17,77-94` & `clean_room_smoke_test.mjs:30-42` | Launcher gọi `src\server.mjs`; packager copy đệ quy `src` và `scripts` và tính hash mọi đường dẫn vào `RELEASE_MANIFEST.json` | `R2–R4` | Supports |
| docs | `docs/STATUS.md:11` & `research-00-astra-high-architecture-review.md` | Mốc `83/83` chỉ cộng 5 suite, chưa tính `test-m3-1-foundation.mjs` (có dynamic loader `../src/core/<name>.mjs`) | `R0–R4` | Supports |
| docs | `docs/owner-log/2026-11.md` (`OL-2026-11-27-A31`, `OL-2026-11-28-A01`, `OL-2026-11-28-A02`) | Owner duyệt cây 3 gốc MVC của Astra High + Phương án 1 (`R0–R4` trước `M4.1` có self-hosting mở dự án B từ Portable) | Toàn bộ Plan | Supports |

### Owner questions
- Không còn điểm mơ hồ về kiến trúc hay thứ tự thực thi: Owner đã chốt rõ qua `OL-2026-11-27-A31`, `OL-2026-11-28-A01`, và `OL-2026-11-28-A02` (cây 3 gốc MVC + Phương án 1 `R0–R4` trước `M4.1` + yêu cầu self-hosting Portable mở dự án B).
- Điểm duy nhất cần Owner xác nhận khi kích hoạt Pha 2 là **Duyệt Plan & Bảng phân công Pha 2 (`R0 → R4`)** ở cuối tài liệu này.

---

## Gate 1 — Context & Milestone boundary

- **Cỡ task:** **LỚN (`Track 2 — Full Company Track`)**. Giai đoạn 1 có 5 lane tuần tự (`R0 → R4`). Với phần còn lại, áp dụng [chia lane theo module và chức năng](../../.agents/rules/company-workflow.md#chia-lane-theo-module-và-chức-năng) theo `OL-2026-11-30-X46`.
- **Quy tắc `/compact` & ranh giới mốc:**
  - Mốc 1: Hoàn tất **`R0` + `R1` + `R2`** (Luật + Scanner + CDP Fixture + Models Runtime/DB/SSE + HTTP/Remote Controllers) → cập nhật `docs/STATUS.md` + `docs/handoff/` → nhắc Owner `/compact`.
  - Mốc 2: Hoàn tất **`R3` + `R4`** (Views + Browser Controllers tách gọn `app.js` + Kiểm đủ 6 bộ test + Clean-Room + CDP) → bàn giao nghiệm thu Giai đoạn 1 trước khi mở `M4.1`.
- **Nguyên tắc tương thích chuyển tiếp (không làm gãy `company_merge.mjs:266` và `fs_safe.mjs`):**
  - Mỗi module di chuyển trong `R1–R4` **chỉ tồn tại đúng 1 implementation duy nhất** tại đường dẫn đích MVC; đường dẫn cũ (`src/core/*`, `src/db/*`, `src/public/*`) giữ vai trò **re-export chuyển tiếp** để bảo toàn 100% consumer/test hiện có và không vi phạm ràng buộc `Missing granted baseline file` của `company_merge.mjs`.
  - Trạng thái chính thức cuối Giai đoạn 1 là **"đã hoàn tất khung 3 gốc MVC cho toàn bộ luồng Runtime/HTTP/UI, giữ vỏ tương thích cũ chờ đợt thu hồi sau `R5–R9`"** (không tuyên bố "đã xóa sạch `src/core/`" trước khi có cơ chế xóa được kiểm chứng manifest/hash).

### Cây đích 3 gốc MVC (`Tools/AgentHarness/src/`)

```text
Tools/AgentHarness/src/
├── server.mjs                          # Entry point Portable & CLI (mỏng, không đổi hợp đồng launcher)
├── models/                             # Nghiệp vụ + SQLite + Hạ tầng thực thi (R1 tạo lõi; R5–R9 chuyển nốt)
│   ├── harness_engine.mjs              # [R1] Facade + Auth/Session + điều phối vòng đời
│   ├── harness_db.mjs                  # [R1] SQLite WAL (giữ v24), transaction đồng bộ, fencing
│   ├── project_context.mjs             # [R5] Quét dự án, merge Rules/Skills không ghi đè
│   ├── task_lanes.mjs                  # [R5] Task, Voice Draft, Grant, Mailbox, Verdict, Tích hợp
│   ├── review_timeline.mjs             # [R5] Replay Timeline & A-B Shadow Diff
│   ├── account_usage.mjs               # [R6] Account Pool, Quota, Failover, Circuit-Breaker
│   ├── remote_operations.mjs           # [R5] Remote daemon, KeepAwake, Remote Approval
│   ├── orchestration/                  # [R1] runtime.mjs, event_stream.mjs · [R6–R7] 9 module M3.2 còn lại
│   └── workspace/                      # [R8–R9] 8 module M3.1/M3.3 (fs_safe, vcs, stack, three_way, rollback...)
├── views/                              # [R3–R4] Toàn bộ giao diện DOM thuần (0 innerHTML, 0 logic mạng)
│   ├── index.html
│   ├── styles.css
│   ├── app.js                          # Entry mỏng + giữ literal export cho M2 GUARD Ca 6
│   ├── workspace_view.js               # ViewModel & dựng DOM khung chính (Sidebar, Chat, Composer)
│   └── panels.js                       # Dựng các panel/modal (Accounts, Remote QR, Rules, Timeline, Doctor)
└── controllers/                        # [R2 & R4] Tầng tiếp nhận đầu vào HTTP & Trình duyệt
    ├── http.mjs                        # [R2] Route, Auth/Owner guard, body parser, static allowlist, error mapper
    ├── remote_access.mjs               # [R2] Companion listener, Host guard, QR SVG, phát hiện LAN/Tailscale
    └── browser/                        # [R4] Controller chạy trên trình duyệt (chỉ asset trong allowlist được serve)
        ├── workspace_controller.js     # Login, đổi dự án, SSE Last-Event-ID, hủy request, vòng đời panel
        └── chat_controller.js          # Gửi tin, chuyển phiên chat, kéo cạnh .composer (điểm cắm M4.1)
```

### Phân rã chi tiết 5 Lane Giai đoạn 1 (`R0 → R4`)

| Lane | Đường dẫn tệp mới | File sửa | Threat Tier | Mục tiêu & Ràng buộc |
|---|---|---|---|---|
| **`R0`** `lane0-mvc-standards-cdp-baseline` | **(4 mới):** `.agents/rules/coding-convention.md`, `.agents/rules/vietnamese-comment-standard.md`, `Tools/AIControlPlane/scan-js-rules.mjs`, `Tools/AgentHarness/test/test-js-rules-scanner.mjs` | `AGENTS.md`, `.agents/rules/INDEX.md`, `Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs` | `TIER_A` | Ban hành chuẩn `JSCC-01..10` (thuần Node.js ESM, 0 Unity) + `VCS-01..10` (bản JS/Node); scanner hỗ trợ `import ... from`, `export ... from`, `import('...')` literal, bỏ qua comment/string/regex, kiểm static allowlist trên `controllers/http.mjs` (fallback `server.mjs` ở `R0–R1`), chỉ chặn lỗi xác định bằng máy (`node --check`, broken relative import, browser import `node:`, Model import View, thiếu static allowlist, `innerHTML`/`shell: true` thật); sửa `fixtureSourceRoot` trong `test-m3-3-ui-cdp.mjs` chỉ trả thẳng `branchRoot` khi `path.resolve(branchRoot) === path.resolve(mainRoot)`, ngược lại copy `mainRoot` + phủ đệ quy mọi mục có thật trong `['package.json','README.md','src','scripts']` của nhánh (`R-04`); ghi baseline **đủ cả 6 bộ test**. |
| **`R1`** `lane1-mvc-models-runtime` | **(4 mới):** `src/models/harness_engine.mjs`, `src/models/harness_db.mjs`, `src/models/orchestration/runtime.mjs`, `src/models/orchestration/event_stream.mjs` | `src/core/harness_engine.mjs`, `src/db/harness_db.mjs`, `src/core/event_stream.mjs`, `test/test-m3-2-orchestration.mjs` | `TIER_C` | Chuyển lõi Facade/DB/Runtime/SSE sang `models/`; giữ **1 implementation duy nhất** (`src/core/*` & `src/db/*` chỉ re-export); giữ nguyên SQLite **`user_version = 24`** và `withImmediateTransaction` đồng bộ; **mở khóa self-hosting (`R-01`)**: `runtime.mjs` và `orchestrationRequest('doctor')` lấy dự án active động từ `projects (is_active = 1)` (fallback `repoRoot`), chỉ rebind `sessions.orchestrator_project_id = activeProjectId` (đồng thời ngắt SSE cũ) khi `supervisor_state === 'IDLE'` và `0` `worker_runs` sống ở dự án cũ (từ chối rebind `409`/`403` nếu đang có supervisor `ACTIVE`/`HIBERNATED_WAITING_RESET` hoặc worker sống để bảo toàn 4 module M3.2 & lease broker), trả kèm `orchestrationProjectId` trong `POST /api/projects/open`; comment tiếng Việt `VCS-01..10`. |
| **`R2`** `lane2-mvc-controllers-http` | **(2 mới):** `src/controllers/http.mjs`, `src/controllers/remote_access.mjs` | `src/server.mjs`, `src/core/harness_ux_helpers.mjs`, `src/core/model_policy.mjs`, `test/test-m3-3-ux-api.mjs` | `TIER_C` | Tách route, auth/owner/orchestration guard, body parser (`1 MiB`), static allowlist cố định, error mapper sang `controllers/http.mjs`; tách companion Remote server, Host guard, QR SVG, LAN/Tailscale discovery sang `controllers/remote_access.mjs`; chuyển `BUNDLED_DEFAULT_POLICY` về `model_policy.mjs` (giữ nguyên key `do-an-3-default` theo `R-08` để không gãy `validateBuiltinPolicy`); thu gọn `src/server.mjs` còn bootstrap CLI/lock/listen; comment `VCS-01..10` cho thứ tự bảo mật và tắt companion. |
| **`R3`** `lane3-mvc-views-core` | **(4 mới):** `src/views/index.html`, `src/views/styles.css`, `src/views/app.js`, `src/views/workspace_view.js` | `src/controllers/http.mjs`, `src/public/app.js`, `test/test-harness-e2e.mjs`, `test/test-m3-3-ux-api.mjs` | `TIER_A` | Chuyển HTML/CSS/entry JS và tách ViewModel + dựng DOM khung chính sang `src/views/workspace_view.js`; **chốt URL chuẩn (`R-03`)**: `views/index.html` nạp `/views/styles.css` và `/views/app.js` để mọi import tương đối giữa Browser và Node trùng 100%, đồng thời `controllers/http.mjs` giữ bảng `staticFiles` cố định gồm cả alias tương thích (`/`, `/index.html`, `/styles.css`, `/app.js`) lẫn `/views/styles.css`, `/views/app.js`, `/views/workspace_view.js` (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, public pre-auth Remote); giữ khai báo thật **cả `export function buildWorkspaceViewModel` lẫn `export function buildUiActionPayload`** ở `views/app.js` và `public/app.js`; mở rộng kiểm regex `/doan3|m15/i` chỉ cho toàn bộ đồ thị JS trình duyệt public (`R-08`); comment `VCS-01..10`. |
| **`R4`** `lane4-mvc-controllers-browser` | **(3 mới):** `src/controllers/browser/workspace_controller.js`, `src/controllers/browser/chat_controller.js`, `src/views/panels.js` | `src/views/app.js`, `src/controllers/http.mjs`, `test/test-m3-3-ui-cdp.mjs`, `test/test-m3-3-ux-api.mjs` | `TIER_A` | Tách trọn vẹn vòng đời login/đổi dự án/SSE/hủy request sang `workspace_controller.js` (cập nhật `policy.projectId` sau `openProject` theo `R-02`, chỉ rơi về `Standby` khi server từ chối rebind do dự án cũ đang có supervisor/worker chạy), luồng gửi chat/lịch sử/kéo `.composer` sang `chat_controller.js` và dựng panel sang `views/panels.js`; cập nhật bảng static URL cố định thêm `/views/panels.js`, `/controllers/browser/workspace_controller.js`, `/controllers/browser/chat_controller.js` (chứng minh HTTP trả `404` cho `/controllers/http.mjs` và `/controllers/remote_access.mjs`); cập nhật `test-m3-3-ui-cdp.mjs` (`:532`, `:1048`, giữ `:873` `Standby` vì `:821` đang `ACTIVE`) + thêm ca kiểm đổi project A → B khi A còn request & reconnect SSE; chạy đủ **6 bộ test + Clean-Room + CDP + `scan-js-rules` + `scan-secrets`**. |

- **Lộ trình hậu `M4.1`:** Các nhóm dưới đây liệt kê phạm vi dự kiến. Khi giao việc, chia lane theo chức năng của từng module và thứ tự phụ thuộc.
  - `R5` (4 file): `models/project_context.mjs`, `models/task_lanes.mjs`, `models/review_timeline.mjs`, `models/remote_operations.mjs`.
  - `R6` (4 file): `models/account_usage.mjs`, `models/orchestration/{model_policy,profile_broker,usage_probes}.mjs`.
  - `R7` (6 file): `models/orchestration/{worker_supervisor,harness_supervisor,steering_router,integration_receipt_bridge,storage_janitor,startup_doctor}.mjs`.
  - `R8` (4 file): `models/workspace/{fs_safe,workspace_isolation_a31,three_way_sync,rollback_journal}.mjs`.
  - `R9` (4 file): `models/workspace/{data_dir_resolver,instance_lock,vcs_adapter,stack_adapter}.mjs`.
  - **Đợt thu hồi cuối (`R10`):** Sau khi mọi consumer & dynamic loader (`test-m3-1-foundation.mjs:33`) đã chuyển sang `models/`, thực hiện xóa đường dẫn chuyển tiếp cũ qua cơ chế xóa có manifest/hash được Owner duyệt.
- **TUYỆT ĐỐI KHÔNG CHẠM TRONG `R0–R4`:** Schema SQLite `user_version` (giữ `24`), `Tools/AgentHarness/src/core/{fs_safe,rollback_journal,three_way_sync,workspace_isolation_a31,vcs_adapter,stack_adapter,instance_lock,data_dir_resolver}.mjs` (chưa di chuyển ở Giai đoạn 1).

---

## Gate 2 — Current-code evidence

| `file:line` | Symbol / caller | Current behaviour (quoted / verified) | Baseline & refactor note |
|---|---|---|---|
| `src/core/harness_engine.mjs:2722-2735` | `createHarnessEngine` return facade | Trả về object 40+ hàm nghiệp vụ + `beginClose` + `orchestrationSignals` | Giữ nguyên 100% hợp đồng Facade khi chuyển sang `models/harness_engine.mjs` |
| `src/core/harness_engine.mjs:2737-2745,2923-2960` | `createOrchestration`, `ownerSession`, `requireProjectTask` | `const projectId = hashProjectRoot(projectRoot);` và `if (requestedId !== projectId ...) throw fsError('ERR_PROJECT_MISMATCH');` | Tách sang `models/orchestration/runtime.mjs` và mở rộng quản lý dự án đang mở (A → B) có cô lập `projectId` cho self-hosting |
| `src/db/harness_db.mjs:302-312,332-356` | `withImmediateTransaction`, `openHarnessDb` | Giao dịch đồng bộ `BEGIN IMMEDIATE ... COMMIT`, kiểm `version > 24` | Chuyển sang `models/harness_db.mjs`, giữ nguyên `v24`, thêm JSDoc `VCS-04` mức 1 cảnh báo cấm callback `async` |
| `src/server.mjs:35-41,141-207,339-424` | `staticFiles`, `setRemoteWebAccess`, `handle`, `close` | 4 static routes cứng; Remote companion server; thứ tự guard Host → Remote → Login → Static → Auth; `close()` đợi `remoteChange` + `engine.close()` | Tách sang `controllers/http.mjs` & `controllers/remote_access.mjs`, giữ `server.mjs` làm CLI entry |
| `src/server.mjs:429-565` | `BUNDLED_DEFAULT_POLICY` | Hằng JSON fallback 138 dòng cho bản Portable ngoài repo | Chuyển về `model_policy.mjs` để 1 nguồn duy nhất cho cả repo và Portable |
| `src/public/app.js:498-540,1759-1763` | `newWorkspace`, `mount`, DOM auto-mount guard | 1,763 dòng gom tất cả ViewModel, DOM, SSE, Panel, Chat | Tách sạch ở `R3` + `R4` thành 5 tệp (`views/app.js`, `views/workspace_view.js`, `views/panels.js`, `controllers/browser/{workspace,chat}_controller.js`) |
| `test/test-m3-3-ui-cdp.mjs:36-47` | `fixtureSourceRoot` | Chỉ copy `src/public` của nhánh phủ lên `main` khi nhánh không có `package_windows.mjs` | Sửa ngay ở `R0` để dựng gói thử từ baseline + **toàn bộ diff nhánh ứng viên** |

---

## Gate 3 — Reachability & JSCC/VCS fit

- **Chiều phụ thuộc 1 chiều bắt buộc (được `scan-js-rules.mjs` kiểm tự động):**
  ```text
  src/views/*  <──  src/controllers/browser/*  ──(HTTP / SSE)──>  src/controllers/{http,remote_access}.mjs
                                                                          │
                                                                          ▼
                                                                  src/models/*.mjs
                                                                   ├── models/orchestration/*
                                                                   └── models/workspace/*
  ```
- **Ràng buộc cấm tuyệt đối (Machine-Enforced Blockers trong `scan-js-rules.mjs`):**
  1. `src/views/**` và `src/controllers/browser/**` **cấm import `node:*` hoặc `src/models/**` hoặc `src/controllers/http.mjs`**.
  2. `src/models/**` **cấm import `src/views/**` hoặc `src/controllers/**`**.
  3. Mọi URL module trình duyệt trong `src/views/**` và `src/controllers/browser/**` **phải có tên trong bảng static allowlist cố định** của `src/controllers/http.mjs`; ngược lại `controllers/http.mjs` và `controllers/remote_access.mjs` **cấm xuất hiện** trong bảng static allowlist.
  4. Cấm `innerHTML` / `outerHTML` / `insertAdjacentHTML` trong code thực thi trình duyệt và cấm `shell: true` trong code thực thi Node (scanner phải bỏ qua comment, chuỗi literal mô tả và regex test).
- **Advisory cho Reviewer (KHÔNG chặn cứng bằng máy để tránh vòng lặp QA_FAIL):** mốc `35 dòng / 3 tầng lồng / 4 tham số`, chất lượng đặt tên không viết tắt (`JSCC-02`), và độ tự nhiên/chính xác của comment tiếng Việt (`VCS-01..10`).

---

## Gate 4 — Numbers, Clocks, Authority, Serialization, Text, Threat Tier & Data Edge-Case Truth Table

### Edge cases
| Case | Input / State | Rule | Expected |
|---|---|---|---|
| `EC-MVC-01` | Portable khởi động tại `D:\Apps\Harness-Prod` (A), Owner mở dự án `D:\Multi-Agents-Harness` (B) và gọi API orchestration / status / profile / SSE cho B | `runtime.mjs` quản lý context theo dự án đang mở có kiểm tra `realpath` + `hashProjectRoot`; không tái sử dụng workspace của A cho B | Các thao tác trên B hoạt động đúng trên `projectId(B)`; request gửi sai `projectId` khác B vẫn bị từ chối `403 ERR_PROJECT_MISMATCH` |
| `EC-MVC-02` | Song song Production (`HARNESS_DATA_DIR=D:\AH-Prod` hoặc `.portable`, cổng `4790`) và Dev (`HARNESS_DATA_DIR=D:\AH-Dev`, cổng `4890`) | `data_dir_resolver.mjs` + `instance_lock.mjs` khóa theo `dataDir` | 2 tiến trình chạy độc lập 100%, không đụng SQLite WAL, `owner_local_secret.key` hay `instance.lock` |
| `EC-MVC-03` | Điện thoại kết nối Remote (Tailscale/LAN) tải trang đăng nhập trước khi có Bearer token | `controllers/http.mjs` cho phép public route đúng theo bảng static allowlist cố định | Tải trọn vẹn `index.html`, `styles.css`, `app.js`, `workspace_view.js`, `panels.js`, `workspace_controller.js`, `chat_controller.js` (`200 OK`, `no-store`, `nosniff`) |
| `EC-MVC-04` | Kẻ tấn công gọi `GET /controllers/http.mjs`, `GET /../models/harness_db.mjs`, hoặc `GET /views/%2e%2e/server.mjs` | Bảng URL → file cố định + kiểm `request.url.split('?',1)[0] === url.pathname` | Từ chối `404 NOT_FOUND` (hoặc `401/403` trên Remote), 0 byte mã nguồn server bị lộ |
| `EC-MVC-05` | Chạy `Ca 6` của `test-harness-e2e.mjs` sau khi tách `app.js` | `views/app.js` và wrapper `public/app.js` giữ khai báo hàm thật `export function buildWorkspaceViewModel` + kiểm regex `/doan3|m15/i` trên toàn đồ thị JS public | `Ca 6` PASS 100%, toàn bộ module browser không chứa tên dự án cứng hay chuỗi nhạy cảm |
| `EC-MVC-06` | Đổi dự án A → B trên UI trong lúc request/SSE của A vẫn đang chờ phản hồi | `workspace_controller.js` gọi `AbortController.abort()` + đóng reader SSE cũ + đối chiếu workspace đích sau `await` | Dữ liệu trễ của A bị hủy sạch, không ghi đè sang màn hình của B |
| `EC-MVC-07` | Một caller import `src/core/harness_engine.mjs` và một caller khác import `src/models/harness_engine.mjs` trong cùng tiến trình | `src/core/harness_engine.mjs` chỉ là `export * from '../models/harness_engine.mjs'` | Cùng 1 module instance, cùng `LIVE_PROBE_CACHE`, không nhân đôi CLI probe |
| `EC-MVC-08` | Mở DB có `user_version = 25` trong toàn bộ `R0–R4` | Giữ nguyên giới hạn `version > 24` ở `models/harness_db.mjs` | Từ chối `ERR_HARNESS_SCHEMA_TOO_NEW` và giữ nguyên hash DB cũ (đạt test M3.2) |

### Data Edge-Case Truth Table (Static Asset & Project Switch)
| Đường dẫn / Trạng thái | `remoteEnabled=false` (Localhost) | `remoteEnabled=true` (Remote chưa login) | `remoteEnabled=true` (Remote có Bearer Owner) |
|---|---|---|---|
| `/` · `/index.html` · `/styles.css` · `/app.js` · 4 module MVC trong allowlist | `200 OK` (`no-store`, `nosniff`) | `200 OK` (public login assets) | `200 OK` |
| `/controllers/http.mjs` · `/models/harness_db.mjs` · `/views/../server.mjs` | `404 NOT_FOUND` | `401 UNAUTHORIZED` / `404` | `404 NOT_FOUND` |
| `/api/orchestration/status?projectId=<hash(B)>` sau `POST /api/projects/open` B | `200 OK` (đúng context B) | `401 UNAUTHORIZED` | `200 OK` (đúng context B) |
| `/api/orchestration/status?projectId=<hash(C)>` khi đang mở B | `403 ERR_PROJECT_MISMATCH` | `401 UNAUTHORIZED` | `403 ERR_PROJECT_MISMATCH` |

---

## Gate 5 — Tests that must change (6 bộ bắt buộc + Scanner + Clean-Room)

- Dùng các đường dẫn kiểm thử hiện hành dưới đây. Tên tệp và số dòng trong bảng các làn `R0–R4` ghi lại phạm vi của revision đã tích hợp.
- **GUARD (bắt buộc giữ PASS 100% ở mọi revision tích hợp — tổng cộng ĐỦ 6 bộ + Clean-Room):**
  1. `Tools/AgentHarness/test/test_harness_end_to_end.mjs` (luồng đầu-cuối và kiểm tài nguyên trình duyệt công khai)
  2. `Tools/AgentHarness/test/test_foundation.mjs` (hệ thống tệp, crash, hoàn tác và launcher)
  3. `Tools/AgentHarness/test/test_orchestration.mjs` (điều phối và mở dự án B từ Portable)
  4. `Tools/AgentHarness/test/test_project_stacks.mjs` (các stack dự án)
  5. `Tools/AgentHarness/test/test_user_experience_endpoints.mjs` (danh sách tài nguyên được phục vụ qua Remote và từ chối `/controllers/http.mjs`)
  6. `Tools/AgentHarness/test/test_browser_interface.mjs` (giao diện, đổi dự án A → B, kết nối lại SSE và giữ `Standby` khi supervisor cũ đang chạy. Báo số ca PASS và SKIP riêng.)
  7. `Tools/AgentHarness/scripts/clean_room_smoke_test.mjs` (`100% PASS` trên thư mục trống ngoài repo)
  8. `Tools/AIControlPlane/scan_secrets.mjs` (`0/0`) + `Tools/AIControlPlane/scan_javascript_rules.mjs` (`0` blocker)
- **NEW TESTS (`RED -> GREEN`):**
  - `Tools/AgentHarness/test/test_javascript_rules_scanner.mjs` (ở `R0`): kiểm scanner bắt đúng import gãy, browser import `node:`, Model import View, `innerHTML` thật, `shell: true` thật — và **không** bắt nhầm comment/chuỗi/regex hay CSS `* { ... }`.
  - Ca self-hosting A → B (rebind khi `IDLE` thành công + từ chối rebind khi đang `ACTIVE`/có worker sống) trong `test_orchestration.mjs` (ở `R1`).
  - Ca static allowlist (`/views/*`, `/controllers/browser/*`, alias cũ) + chặn server controller `/controllers/http.mjs` qua HTTP trong `test_user_experience_endpoints.mjs` (ở `R3–R4`).
  - Ca đổi dự án A → B + hủy request cũ + reconnect SSE trong `test_browser_interface.mjs` (ở `R4`).

---

## Tiêu chí nghiệm thu đo được (`CE-09`)

| AC | Lane | Hành vi | Đo bằng | Ngưỡng đạt | Cách kiểm |
|---|---|---|---|---|---|
| `AC-MVC-01` | `R0` | Chuẩn `JSCC` & `VCS-01..10` ban hành sạch không dính Unity; `scan-js-rules.mjs` chạy xanh và không false-positive trên comment/chuỗi/CSS; fixture CDP đóng gói từ đúng toàn bộ nhánh ứng viên | `test-js-rules-scanner.mjs` + `scan-js-rules.mjs` + CDP check | `100% PASS`, `0` lỗi false-positive, baseline đủ 6 bộ test được ghi nhận | `node --test` |
| `AC-MVC-02` | `R1` | `models/{harness_engine,harness_db}.mjs` & `models/orchestration/{runtime,event_stream}.mjs` hoạt động với 1 instance duy nhất, giữ nguyên `user_version = 24`, mở dự án B từ Portable A rebind an toàn khi `IDLE` và từ chối rebind khi đang `ACTIVE`/có worker sống | `test-m3-2-orchestration.mjs` + 5 bộ còn lại | `100% PASS`, ca A → B `RED -> GREEN`, 0 rò workspace A | `node --test` |
| `AC-MVC-03` | `R2` | `src/server.mjs` gọn nhẹ chỉ còn CLI/bootstrap; toàn bộ HTTP/Remote chuyển sạch sang `controllers/{http,remote_access}.mjs`; fallback Portable policy gom 1 nguồn giữ key `do-an-3-default` | `test-m3-3-ux-api.mjs` + `test-m3-1-foundation.mjs` + Clean-Room | `100% PASS`, Remote on/off + shutdown khi stream/companion đang chạy sạch | `node --test` + Smoke |
| `AC-MVC-04` | `R3` + `R4` | `app.js` (`1,763` dòng) được tách sạch thành 5 tệp MVC (`views/{app,workspace_view,panels}.js` + `controllers/browser/{workspace,chat}_controller.js`) dùng URL chuẩn `/views/app.js`; bảng static allowlist cố định phục vụ đủ Local & Remote; HTTP từ chối `/controllers/http.mjs`; `Ca 6` kiểm toàn bộ đồ thị JS trình duyệt public; giữ cả `buildWorkspaceViewModel` & `buildUiActionPayload` | 6 bộ test + CDP + Clean-Room + `scan-js-rules.mjs` | `100% PASS` cả 6 bộ + Clean-Room, `0` lỗi scanner, `0` lỗ hổng lộ file server | `node --test` + CDP + Smoke |
| `AC-MVC-05` | `R1–R4` | Mọi tệp mới/được tách đều có JSDoc & comment tiếng Việt chuẩn `VCS-01..10` ở vùng hợp đồng & rủi ro cao (transaction, fencing, auth order, static guard, SSE abort, LAN SHA-256) | Review độc lập `TESTER`/`CTO` theo `VCS-05` | `0` comment sai sự thật, `0` comment thừa rác, Owner đọc hiểu luồng trong 10 giây | Review + `scan-secrets 0/0` |

---

## Các phương án đã so sánh & Phản biện 5 giai đoạn (`CE-03`)

- **Phương án đã chọn (`OL-2026-11-28-A02`):** **Phương án 1 (Astra High khuyên dùng)** — cây **3 gốc MVC (`models/`, `views/`, `controllers/` + `src/server.mjs`)**, chạy `R0–R4` trước `M4.1` (mở đường sạch + self-hosting Portable Production) rồi hoàn tất `R5–R9` & thu hồi đường dẫn cũ sau `M4.1`. *(Đã loại trừ phương án 8 thư mục ngang cấp vì gây rối khi tìm luồng và over-engineering Repository sớm; và phương án chạy liền R0–R9 trước M4.1 vì làm chậm thời điểm Owner có bản Production M4.1 để tự dogfood).*
- **Phản biện 5 giai đoạn (`CE-03`):**
  1. **Biên dịch & phụ thuộc:** 100% Node.js 24 ESM + Browser Native ES Modules (`0 node_modules`, `0` bundler); thống nhất URL `/views/app.js` để Browser & Node resolve cùng 1 đồ thị module (`R-03`).
  2. **Dữ liệu serialize & wiring:** Giữ nguyên SQLite `user_version = 24` và `withImmediateTransaction` đồng bộ trong suốt `R0–R4`; giữ `1` implementation duy nhất cho mỗi module chuyển vị trí (đường dẫn cũ chỉ re-export) tránh nhân đôi cache (`LIVE_PROBE_CACHE`) hay `caseReservations`.
  3. **Runtime & Tài nguyên:** Bảo toàn thứ tự `close()` (HTTP + Remote companion + SSE + workers + supervisor + janitor + broker + DB); chỉ rebind `sessions.orchestrator_project_id` khi `IDLE` và `0` worker sống để không làm mồ côi lease của `profile_broker`.
  4. **Authority & Bảo mật (`TIER_C`):** Bảng `staticFiles` allowlist cố định tuyệt đối không expose `controllers/http.mjs`, `controllers/remote_access.mjs` hay `models/*`; giữ nguyên thứ tự Host/Remote → Login → Static → Bearer Auth; `Ca 6` quét toàn bộ đồ thị JS trình duyệt public.
  5. **Bảo trì & mở rộng:** Phân công theo chức năng của module. Áp dụng khóa CTO sau `QA_PASS` và `Escalation Cap = 2`. `scan-js-rules.mjs` chỉ chặn cứng lỗi máy xác định chắc chắn, không dùng % comment hay độ dài làm cổng chặn gây vòng lặp `QA_FAIL`.

---

## Gate 6 — Plan fix consistency

- `N/A` — Đây là bản Plan nháp lần 1 đã hấp thụ toàn bộ phát hiện Gate 7 (`R-01..R-08`) trước khi kích hoạt Pha 2.

---

## Gate 7 — Independent Plan Scan

- **Báo cáo đã lưu & xác minh:** [`docs/research/2026-11-28-plan-harness-mvc-refactor-r0-r4/research-01-gate7.md`](../research/2026-11-28-plan-harness-mvc-refactor-r0-r4/research-01-gate7.md) (`RESEARCHER`: `Gemini 4 Neon High`, `conversation: 7b66112b-d808-4766-8189-5a0d87ac2f5a`, `read_only_verified: true`).
- **Kết quả xử lý toàn bộ 8 phát hiện (`3 BLOCKER`, `4 RISK`, `1 INFO`):**
  - `R-01` (`BLOCKER` — Rebind `sessions.orchestrator_project_id` & `doctor` động): **XÁC NHẬN & ĐÃ VÁ** vào `R1` + `Gate 4` (chỉ rebind khi `IDLE` + `0` worker sống).
  - `R-02` (`BLOCKER` — UI `policy.projectId` & 3 assertion CDP `:532/:873/:1048`): **XÁC NHẬN & ĐÃ VÁ** vào `R4` + `Gate 5`.
  - `R-03` (`BLOCKER` — Dual-URL `/views/app.js` & giữ `buildUiActionPayload`): **XÁC NHẬN & ĐÃ VÁ** vào `R3` + `R4`.
  - `R-04` (`RISK` — `fixtureSourceRoot` trên nhánh ảo): **XÁC NHẬN & ĐÃ VÁ** vào `R0`.
  - `R-05` (`RISK` — Bootstrap & token hóa `scan-js-rules.mjs`): **XÁC NHẬN & ĐÃ VÁ** vào `R0`.
  - `R-06` (`RISK` — Đồng bộ Plan `M4.1`/`M4.2` & `test-m3-3-ux-api.mjs:693`): **XÁC NHẬN & ĐÃ VÁ** trực tiếp trong `docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md`.
  - `R-07` (`RISK` — `CE-03`, `Gate 6`, bổ sung `C80`): **XÁC NHẬN & ĐÃ VÁ** vào Plan này.
  - `R-08` (`INFO` — Giữ key `do-an-3-default` trong `model_policy.mjs`): **XÁC NHẬN & ĐÃ VÁ** vào `R2` + `R3`.

---

## Recommended model/effort per milestone (Delegation Briefs — `CPG-02` / `.agents/config/model-policy.json`)

| Lane / Slot | Vai trò | Provider / Model / Effort | Fast 1.5x | `maxTurns` | Phạm vi |
|---|---|---|---|---|---|
| `S1` | **ORCHESTRATOR** | `Antigravity` — `Gemini 4 Neon (High)` | — | Phiên chính | Giữ 1 khóa `STATUS`, chạy kiểm thử 6 bộ trên Host Shell, tích hợp & đóng gói |
| `R-G7` | **RESEARCHER (Gate 7)** | `Antigravity` — `Gemini 4 Neon (High)` | — | `1` *(chỉ đọc)* | Rà soát độc lập Plan `R0–R4` trước khi trình Owner duyệt Pha 2 |
| `R0-S3` | **EXECUTOR (`R0`)** | `Codex` — `gpt-6.2-sol (high)` | BẬT | `2` | Luật `JSCC`/`VCS-01..10`, `scan-js-rules.mjs`, test scanner, sửa fixture CDP |
| `R0-S4` | **TESTER (`R0`)** | `Codex` — `gpt-6.2-sol (high)` *(khác `authorLineage`)* | BẬT | `2` | Kiểm scanner + baseline 6 bộ test, ký `company-qa PASS` |
| `R0-S5` | **CTO (`R0`)** | `Codex` — `gpt-6.2-astra (medium)` | BẬT | `2` | Chấm G1–G10, ký `company-cto APPROVE` |
| `R1-S3` | **EXECUTOR (`R1`)** | `Codex` — `gpt-6.2-sol (high)` | BẬT | `3` | `models/{harness_engine,harness_db}.mjs`, `models/orchestration/{runtime,event_stream}.mjs`, fix self-hosting A → B + comment `VCS` |
| `R1-S4` | **TESTER (`R1`)** | `Codex` — `gpt-6.2-sol (high)` *(khác `authorLineage`)* | BẬT | `2` | Kiểm `TIER_C` (DB v24, sync tx, self-hosting A → B, single cache, close order), 6 bộ test |
| `R1-S5` | **CTO (`R1`)** | `Codex` — `gpt-6.2-astra (medium)` | BẬT | `2` | Chấm G1–G10, ký `company-cto APPROVE` |
| `R2-S3` | **EXECUTOR (`R2`)** | `Codex` — `gpt-6.2-sol (high)` | BẬT | `3` | `controllers/{http,remote_access}.mjs`, thu gọn `server.mjs`, fallback policy 1 nguồn + comment `VCS` |
| `R2-S4` | **TESTER (`R2`)** | `Codex` — `gpt-6.2-sol (high)` *(khác `authorLineage`)* | BẬT | `2` | Kiểm `TIER_C` (Host/Remote guard, companion shutdown, Portable fallback), 6 bộ test + Clean-Room |
| `R2-S5` | **CTO (`R2`)** | `Codex` — `gpt-6.2-astra (medium)` | BẬT | `2` | Chấm G1–G10, ký `company-cto APPROVE` |
| `R3-S3` | **EXECUTOR (`R3`)** | `Codex` — `gpt-6.2-sol (high)` | BẬT | `3` | `views/{index.html,styles.css,app.js,workspace_view.js}`, bảng static allowlist, mở rộng `Ca 6` + comment `VCS` |
| `R3-S4` | **TESTER (`R3`)** | `Codex` — `gpt-6.2-sol (high)` *(khác `authorLineage`)* | BẬT | `2` | Kiểm Local & Remote pre-auth assets, `Ca 6` toàn đồ thị JS, 6 bộ test + CDP |
| `R3-S5` | **CTO (`R3`)** | `Codex` — `gpt-6.2-astra (medium)` | BẬT | `2` | Chấm G1–G10, ký `company-cto APPROVE` |
| `R4-S3` | **EXECUTOR (`R4`)** | `Codex` — `gpt-6.2-sol (high)` | BẬT | `3` | `controllers/browser/{workspace,chat}_controller.js`, `views/panels.js`, chặn HTTP vào server controllers + comment `VCS` |
| `R4-S4` | **TESTER (`R4`)** | `Codex` — `gpt-6.2-sol (high)` *(khác `authorLineage`)* | BẬT | `2` | Kiểm đổi dự án A → B, SSE reconnect, chặn `/controllers/http.mjs`, đủ 6 bộ test + CDP + Clean-Room |
| `R4-S5` | **CTO (`R4`)** | `Codex` — `gpt-6.2-astra (medium)` | BẬT | `2` | Chấm G1–G10, ký `company-cto APPROVE` |
