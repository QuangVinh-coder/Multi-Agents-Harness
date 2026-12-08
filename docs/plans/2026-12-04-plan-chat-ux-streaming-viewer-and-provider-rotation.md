# Plan nâng cấp Chat UX (Markdown, `/viewer`, Thu gọn hai đầu, Tiến trình sống), Tối ưu hạn mức Antigravity & Xoay tài khoản cùng hãng theo thứ tự ưu tiên riêng

| Thuộc tính | Giá trị |
|---|---|
| Ticket / Task ID | `chat-ux-streaming-viewer-and-provider-rotation` |
| Trạng thái | `READY_FOR_OWNER_UAT` (`candidateRevision: 860b9f6c…` · Antigravity CTO `CTO_APPROVE` · Codex CTO R2 `G2/G6/G7/G9 PASS`, `0` lỗi sản phẩm, trình Chốt 3 môi trường/quy trình · `AC-UXR-09` `UAT_PENDING · OWNER-ONLY` · chưa `git commit`/`git push`) |
| Ngày | 2026-12-04 |
| Track | `Track 2` |
| Threat Tier | `TIER_C` |
| Owner Approval OL-ID | `OL-2026-12-04-A18`, `OL-2026-12-04-A19` (ghi đè có kiểm soát `OL-2026-12-02-A31` cho công tắc Opt-in xoay cùng hãng) |
| Cấu trúc Lane | **4 lane độc lập · 2 sóng song song cân bằng 50/50** (`Lane 1 Codex \|\| Lane 2 Antigravity` → `Lane 3 Codex \|\| Lane 4 Antigravity`) |
| Nền đối chiếu (`HEAD`) | `eb4da0a` (`OL-2026-12-04-A12..A17` đã commit cục bộ, chưa `git push`) |
| Business Graph SHA-256 | `5b04082739788267fa54fe38c0fd3ca6c8daebaee0a24e80f5d1f39d06bb5f4c` |
| Chính sách tài nguyên | `BALANCED 50/50 CODEX + ANTIGRAVITY` (QA/CTO kiểm định chéo khác hãng theo `OL-2026-12-03-A14`) |

Gói nâng cấp xử lý đồng bộ 5 điểm đau thực tế Owner gặp khi vận hành **Đồ án 3/4** trên Harness: (1) tách thứ tự ưu tiên **riêng theo từng hãng** (`Codex #1, #2...` độc lập với `Antigravity #1, #2...`) kèm **1 công tắc Opt-in duy nhất** bật tự xoay tài khoản trả phí cùng hãng ở ngưỡng `<= 10%` + jitter `20–45s` + Watchdog tự quay lại acc hồi sớm nhất; (2) render **Markdown an toàn có màu nhấn kiểu Antigravity** (0 `dangerouslySetInnerHTML`) + nút **Thu gọn/Mở rộng ở cả đầu và cuối** cho tin `>= 6` dòng trên cả Prompt Owner & Phản hồi Orchestrator + hướng dẫn súc tích kiểu CLI; (3) bấm link tệp mở **tab trình duyệt mới `/viewer`** hiển thị Markdown đẹp hoặc Code có số dòng & tô sáng dòng đích (không lộ token trên URL, khóa trong dự án); (4) **hiệu ứng đang chạy & stream tiến trình sống** (`pulse/spinner`, đồng hồ chạy giây, bước thật từ `agy --output-format stream-json` & `codex exec --json`); và (5) **tối ưu tốc độ + độ ổn định hạn mức Antigravity** (gộp `verify + agy usage` thành 1 lần gọi WSL2, bỏ gọi thừa `agy models` trong hạn 15 phút, hiện `Đang làm mới (1/3)…`, giữ `staleSnapshot` kèm mốc giờ `Số liệu cũ lúc HH:mm` và sửa lỗi `discovery?.windows` đè rỗng). [Quyết định A18](../owner-log/2026-12.md#ol-2026-12-04-a18--chot-7-quyet-dinh-grill-me-xoay-acc-cung-hang-theo-thu-tu-uu-tien-rieng-tung-hang-1-cong-tac-opt-in-10--jitter-20-45s-markdown--tab-viewer-doc-tep-nut-thu-gon-hai-dau-stream-tien-trinh-song-toi-uu-load-han-muc-antigravity-va-plan-4-lane-50-50-codexantigravity)

---

## Gate 0 — Evidence basis (`C51`), Read depth (`C80`) & Ambiguity

### Evidence basis

| Kind | File read | What it says | Step | Supports/contradicts |
|---|---|---|---|---|
| Owner | `docs/owner-log/2026-12.md` (`OL-2026-12-02-A29`, `A31`, `OL-2026-12-04-A14..A18`) | `A31` khóa `same_provider_quota_auto_rotation = PROHIBITED` (`UNVERIFIED_GRAY_AREA`); `A18` ghi đè có kiểm soát `A31` bằng đúng **1 công tắc Opt-in duy nhất** (mặc định TẮT), tách thứ tự ưu tiên theo từng hãng, chốt jitter `20–45s`, Markdown + `/viewer`, thu gọn hai đầu, stream CLI thật và tối ưu WSL2 usage. | Rà xung đột & chốt nghiệp vụ | Đã công bố xung đột `A31` ↔ `A18` và được Owner phê duyệt tường minh. |
| Code (Backend) | `provider_compliance_gate.mjs`, `usage_probes.mjs`, `antigravity_windows_subsystem_transport.mjs`, `global_account_pool_service.mjs`, `chat_stream_runner.mjs`, `orchestration_runtime.mjs`, `frontend_distribution.mjs`, `hypertext_transfer_protocol_controller.mjs` | (a) `DEFAULT_COMPLIANCE_REGISTRY:119-131` đặt `PROHIBITED` cứng; (b) `reorderProfiles:782` ghi chung 1 trục `priority`; (c) `orchestration_runtime.mjs:2787-2804, 2983, 3556, 3727` chỉ tự xoay khi `allowSameProviderAutomaticRotation === true` và mới viết handoff cho Codex `workspace_write`, chưa có jitter/Antigravity; (d) `antigravity_windows_subsystem_transport.mjs:759-769, 928-948` dùng `--output-format text` và chạy 2–4 lệnh WSL2 nối tiếp khi làm mới; (e) `usage_probes.mjs:291-315` cất `staleSnapshot` nhưng `global_account_pool_service.mjs:588` không trả ra; (f) `frontend_distribution.mjs:150-151` chỉ mở `/` và `/index.html`. | Thiết kế kỹ thuật | Khớp 100% triệu chứng trên 5 ảnh chụp Owner gửi. |
| Code (Frontend) | `main.tsx`, `desktop_workspace.tsx`, `control_center.tsx`, `accounts_and_usage.tsx`, `account_usage.ts`, `chat_session.tsx`, `chat_reducer.ts`, `chat_events.ts`, `orchestrator_response.tsx`, `execution_timeline.tsx`, `harness_client.ts`, `theme.css`, `desktop.css` | (a) `orchestrator_response.tsx:12-28` chỉ tách ` ``` ` còn lại render `<span>` thô; (b) `execution_timeline.tsx:11-22` chỉ hiện `<details>` tĩnh không pulse/timer/steps; (c) `accounts_and_usage.tsx:208, 353` gộp rank chung mọi hãng và dùng `discovery?.windows ?? profile.windows` nên `{ '5h': null, '7d': null }` đè rỗng số liệu cũ; (d) `harness_client.ts` giữ Bearer trong RAM (không đưa vào URL/localStorage). | Thiết kế giao diện & bảo mật `/viewer` | Khẳng định cần `postMessage` handshake cùng origin thay vì truyền token trên URL `/viewer`. |
| System / CLI | `agy.exe --help` (kiểm chứng trực tiếp trên host Windows) | `agy 1.5.24` hỗ trợ `--output-format (text, json, stream-json)` và `--input-format (text, stream-json)`. | Thiết kế Lane 3 | Xác nhận `stream-json` khả dụng thật trên CLI đã cài, vẫn cần kiểm thực nghiệm format NDJSON trước khi khóa parser và giữ fallback sạch. |
| Architecture | `build_architecture_graph.mjs --impact` trên `eb4da0a` (`31` tệp kế hoạch) | `businessGraphSha256 = 5b04082739788267fa54fe38c0fd3ca6c8daebaee0a24e80f5d1f39d06bb5f4c`; trả đúng **29 REQ đang hiệu lực**, 4 ràng buộc tương lai (`REQ-HIST-MVC-R5R9`, `REQ-MP-33`, `REQ-MP-34`, `REQ-MP-UNITY-LIVE`), 3 mục superseded. | Khóa bao phủ & chống thoái lui | Bảo toàn toàn bộ 26 REQ không đổi và khóa rõ 3 REQ sửa đổi (`REQ-CORE-CHAT`, `REQ-M4-12`, `REQ-M4-18`) theo `OL-2026-12-04-A18`. |
| Risk & Ledger | `docs/RISK_REGISTER.md`, `.agents/rules/error-ledger.md` (`EL-026`, `EL-027`, `EL-030`, `EL-031`, `EL-033`) | Nhắc giữ `0` vi phạm mới `BR-026`, `0` drift `docs/architecture/`, cấm `dangerouslySetInnerHTML`, cấm mock bypass cho `REAL_RUNTIME`, kiểm bấm thật trên GUI + server thật + CLI thật. | Chốt Gate 4 & Gate 5 | Khóa thẳng vào tiêu chí nghiệm thu của cả 4 lane. |

### Files read in full (C80)

Đã đọc trọn 100% các tệp nguồn dưới 1000 dòng và trọn vùng hàm/caller/callee của tệp monolith trên nền `eb4da0a`:
- **Đọc trọn 100%:** `Tools/AgentHarness/src/core/provider_compliance_gate.mjs` (405 dòng), `Tools/AgentHarness/src/core/usage_probes.mjs` (846 dòng), `Tools/AgentHarness/src/controllers/frontend_distribution.mjs` (181 dòng), `Tools/AgentHarness/frontend/src/main.tsx` (9 dòng), `Tools/AgentHarness/frontend/src/chat/orchestrator_response.tsx` (51 dòng), `Tools/AgentHarness/frontend/src/chat/execution_timeline.tsx` (23 dòng), `Tools/AgentHarness/frontend/src/chat/chat_reducer.ts` (125 dòng), `Tools/AgentHarness/frontend/src/contracts/chat_events.ts` (230 dòng), `Tools/AgentHarness/frontend/src/panels/accounts_and_usage.tsx` (532 dòng), `Tools/AgentHarness/frontend/src/services/harness_client.ts` (92 dòng), `Tools/AgentHarness/frontend/src/styles/theme.css` (56 dòng), `Tools/AgentHarness/frontend/src/styles/desktop.css` (442 dòng), `.agents/skills/agent-plan/SKILL.md`, `docs/plans/README.md`, `docs/RISK_REGISTER.md`.
- **Đọc trọn 100% phân hệ mục tiêu & caller/callee (tệp lớn >450 dòng, tuân `OL-2026-12-01-X33`):** `Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs` (500–986), `Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs` (1–350, 450–1050), `Tools/AgentHarness/src/models/orchestration/chat_stream_runner.mjs` (1–650), `Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs` (2200–2255, 2702–3450, 3545–3630, 3720–3830), `Tools/AgentHarness/frontend/src/chat/chat_session.tsx` (1–450), `Tools/AgentHarness/frontend/src/application/desktop_workspace.tsx` (1–350), `Tools/AgentHarness/frontend/src/application/control_center.tsx` (1–160), `Tools/AgentHarness/frontend/src/contracts/account_usage.ts` (1–300), `Tools/AgentHarness/scripts/package_windows.mjs` (1–120).
- **Tệp mới sẽ tạo:**
  - Backend (Lane 3): `Tools/AgentHarness/src/core/project_file_reader.mjs`, `Tools/AgentHarness/src/core/cli_activity_parser.mjs`.
  - Frontend (Lane 2): `Tools/AgentHarness/frontend/src/chat/markdown_renderer.tsx`, `Tools/AgentHarness/frontend/src/chat/collapsible_message.tsx`, `Tools/AgentHarness/frontend/src/viewer/file_viewer_page.tsx`.
- **Lưu ý thực thi:** Mỗi Executor khi nhận grant bắt buộc đọc trọn 100% tệp trong Allowlist của lane mình trước khi ghi dòng mã đầu tiên (`IDE-05` / `CE-03`).

### Owner questions

Toàn bộ 7 quyết định thiết kế đã được chốt tường minh qua `/grill-me` và lưu nguyên văn tại **`OL-2026-12-04-A18`** (`docs/owner-log/2026-12.md`). Không còn điểm mơ hồ nào; xung đột với `OL-2026-12-02-A31` đã được giải quyết rõ ràng theo hướng **1 công tắc Opt-in duy nhất mặc định TẮT**.

---

## Gate 1 — Context & Milestone boundary (`OL-2026-11-22-A04`)

- **Phân loại:** **`Track 2 · TIER_C`**. Lý do `TIER_C`: (a) thay đổi cổng tuân thủ xoay tài khoản cùng hãng (`provider_compliance_gate.mjs` + `orchestration_runtime.mjs`), (b) mở mới endpoint đọc tệp dự án `/api/project/file-content` cho `/viewer` (ranh giới đường dẫn vật lý & chặn rò bí mật `.env`/`auth.json`/`*.key`/`*.db`), (c) render Markdown người dùng/AI (bắt buộc 0 `dangerouslySetInnerHTML`, 0 `javascript:` URI, 0 XSS).
- **Quy tắc ưu tiên khi có trade-off:** An toàn ranh giới tệp/bí mật, chống XSS và giữ nguyên fail-closed mặc định (`Opt-in = OFF`) luôn được ưu tiên cao hơn tiện ích hiển thị hoặc tốc độ làm mới.
- **Chiến lược chia 4 lane cân bằng 50/50 giữa Codex và Antigravity (2 sóng song song, 0 trùng tệp trong mỗi sóng):**

| Sóng | Lane | Tác giả (Executor) | Miền chức năng | QA độc lập (khác hãng) | CTO mảng (khác hãng & khác QA) |
|---|---|---|---|---|---|
| **Wave 1** | `lane1-per-provider-rotation-and-agy-usage` | **Codex** (`GPT-6.2 Sol XHigh`) | Backend/Core: tách thứ tự ưu tiên theo từng hãng, lưu bền vững 1 công tắc Opt-in xoay cùng hãng (`owner-rotation-policy.json`), tách công tắc auto-dispatch khỏi phép đánh giá registry cũ, logic xoay `<= 10%` + jitter `20–45s` + kiểm lại sau jitter + Watchdog thức lại trên **bất kỳ acc trả phí cùng hãng nào hồi trước** (`harness_supervisor.mjs` + `orchestration_runtime.mjs`, hỗ trợ `STANDARD: BUSINESS ↔ PERSONAL` và chặn `WORK_CONFIDENTIAL → PERSONAL`); tối ưu WSL2 usage (1-spawn `verify + agy usage` giữ cả 2 biến thể `usage`/`--print /usage` + ánh xạ mã `77`/`78`, skip `agy models` trong hạn 15 phút khi catalog v2 khớp `identityRevision` + tách riêng nút quét lại catalog, trả `staleWindows`/`staleObservedAtUtc` chỉ hiển thị). | **Antigravity** (`Gemini 4 Neon High`) | **Antigravity** (`Gemini 4 Neon XHigh`, khác phiên/mức) |
| **Wave 1** | `lane2-chat-markdown-collapse-and-viewer-ui` | **Antigravity** (`Gemini 4 Neon High`) | Frontend UI thuần: `markdown_renderer.tsx` (0 `dangerouslySetInnerHTML`, bảng màu nhấn kiểu Antigravity Dark/Light, thẻ link tệp xanh có icon `M↓`/`TS`/`JS`/`CS`...), `collapsible_message.tsx` (thu gọn hai đầu cho tin `>= 6` dòng, xem trước 2–3 dòng, cuộn về đầu tin khi bấm đáy), `orchestrator_response.tsx`, `file_viewer_page.tsx` (`/viewer`), `main.tsx`, `theme.css`, `desktop.css`, unit tests `test_phase3_desktop_contracts.mjs`. | **Codex** (`GPT-6.2 Astra High`) | **Codex** (`GPT-6.2 Sol XHigh`, khác model với QA) |
| **Wave 2** | `lane3-live-cli-activity-stream-and-file-viewer-api` | **Codex** (`GPT-6.2 Sol XHigh`) | Backend HTTP, CLI Stream & Multi-Provider Checkpoint Resume: `GET /viewer` kèm CSP/`frame-ancestors 'none'`/`Referrer-Policy: no-referrer` (`frontend_distribution.mjs` + HTTP controller), `POST /api/project/file-content` (`project_file_reader.mjs` ràng buộc đúng dự án đang mở + kiểm từng thành phần/descriptor chống TOCTOU + chặn UNC/device/ADS/secret + `413` quá `512 KiB`), `GET/POST /api/account-profiles/rotation-policy` & reorder theo `provider`, `cli_activity_parser.mjs` (`agy --output-format stream-json` + `codex exec --json`, chọn fallback `text` trước khi gửi prompt để không chạy đúp lượt ghi), SSE `chat-activity` + đếm văn bản trợ lý thực phát chống rỗng + mở rộng lưu/nối checkpoint `PAUSED_QUOTA` đa hãng/đa chế độ (`chat_stream_runner.mjs` + `orchestration_runtime.mjs`), chỉ dẫn súc tích kiểu CLI trong `buildChatStandardInput`. | **Antigravity** (`Gemini 4 Neon High`) | **Antigravity** (`Gemini 4 Neon XHigh`) |
| **Wave 2** | `lane4-live-timeline-accounts-ux-and-e2e` | **Antigravity** (`Gemini 4 Neon High`) | Frontend Integration & E2E: nối `CollapsibleMessage` cho Prompt Owner, nối `/viewer` `postMessage` auth handshake trong `chat_session.tsx`, nâng `execution_timeline.tsx` + `chat_reducer.ts` + `chat_events.ts` thành hộp tiến trình sống (pulse/spinner + đồng hồ chạy giây + bước CLI + đếm ngược jitter/Watchdog), cập nhật `accounts_and_usage.tsx` + `control_center.tsx` + `desktop_workspace.tsx` (rank `#1, #2...` riêng theo hãng, 1 công tắc Opt-in duy nhất, `Đang làm mới (1/3)…`, `staleWindows` kèm nhãn vàng `Số liệu cũ lúc HH:mm`, sửa lỗi `discovery?.windows` đè rỗng), build `dist/` + Playwright Edge E2E. | **Codex** (`GPT-6.2 Astra High`) | **Codex** (`GPT-6.2 Sol XHigh`) |

### Các mốc kiểm soát & tách phiên Orchestrator (`TW-04`)

| Mốc | Đầu ra & điều kiện chuyển | Cập nhật hồ sơ |
|---|---|---|
| **M0 · Duyệt Plan & Gate 7** | Owner duyệt Plan này; chạy `build_architecture_graph.mjs --verify-plan` (`exit 0`); Researcher độc lập ký Gate 7 trên đúng `planSha256`; đóng băng Cross-Lane API Contract trước khi mở nhánh ảo. | `docs/STATUS.md`, `docs/plans/README.md`, tạo handoff `docs/handoff/2026-12-04-chat-ux-streaming-viewer-and-provider-rotation.md`. |
| **M1 · Wave 1 (`Lane 1 \|\| Lane 2`)** | Hai lane chạy song song trên nhánh ảo tách biệt (`0` trùng tệp) → Orchestrator kiểm chứng RED→GREEN trên host → QA khác hãng ký `QA_PASS` từng lane → tích hợp Wave 1 qua `company_merge.mjs`. | Cập nhật `docs/STATUS.md` + handoff (mốc an toàn tách thread Orchestrator nếu cần). |
| **M2 · Wave 2 (`Lane 3 \|\| Lane 4`)** | Mở trên nền Wave 1 đã tích hợp (`0` trùng tệp) → `Lane 3` làm thực nghiệm 0-cost/1-turn xác nhận schema NDJSON của `agy --output-format stream-json` trước khi khóa parser → `Lane 4` build `frontend/dist/` + Playwright Microsoft Edge (Desktop/Mobile, Dark/Light, Source + Portable) → QA khác hãng ký `QA_PASS`. | Cập nhật `docs/STATUS.md` + handoff. |
| **M3 · Pre-CTO Sync, CTO S5 & Real User Journey Audit** | Maintainer đồng bộ `docs/architecture/` (`build_architecture_graph.mjs --check` = `exit 0`), `scan_javascript_rules.mjs` (`0` blocker / `0` BR-026 mới), `scan_secrets.mjs` (`0/0`), Clean-Room Portable (`0 node_modules`), chạy hành trình người dùng thật không mock trên GUI Microsoft Edge + server thật + CLI thật (Codex & Antigravity) → CTO S5 chấm G1–G10 → tích hợp cuối → xuất Hướng dẫn nghiệm thu Markdown (`OL-2026-12-02-A01`). | Cập nhật `docs/STATUS.md`, `docs/CONTEXT_CONTINUITY.md`, `docs/owner_review/2026-12-04-huong-dan-nghiem-thu-chat-ux-va-xoay-tai-khoan.md`. |

---

## Gate 2 — Current-code evidence (trên `eb4da0a`)

Đường dẫn tính từ `Tools/AgentHarness/`.

| File:line | Symbol / caller | Current behaviour (trích thực tế) | Quy tắc code của stack |
|---|---|---|---|
| `src/core/provider_compliance_gate.mjs:119-131, 332-371` | `DEFAULT_COMPLIANCE_REGISTRY`, `evaluateQuotaPolicy`, `selectNextPaidProfileByPriority` | Cả 3 khóa `same_provider_quota_auto_rotation` đặt `PROHIBITED` (`UNVERIFIED_GRAY_AREA`); `selectNextPaidProfileByPriority` đã lọc `> 10%` trên `5h` & `7d` và sắp theo `priority DESC`. | JSCC/ESM, fail-closed mặc định; không cho phép Owner bypass acc `FREE` hoặc `WORK_CONFIDENTIAL → PERSONAL`. |
| `src/models/orchestration/global_account_pool_service.mjs:588, 782-800, 848-948` | `formatGlobalProfileView`, `reorderProfiles`, `refreshProfileCapabilities` | Trả `windows: latestUsage?.windows ?? { '5h': null, '7d': null }` (bỏ qua `staleSnapshot`); `reorderProfiles` gán `priority` trên danh sách gộp mọi hãng; `refreshProfileCapabilities` luôn gọi `probeAntigravityCapabilitiesLive` (`agy models`) ngay cả khi catalog còn hạn 15 phút. | JSCC/ESM, atomic SQLite transaction, giữ 0 SQLite migration (`v30`). |
| `src/core/antigravity_windows_subsystem_transport.mjs:759-769, 928-948` | `buildAntigravityWindowsSubsystemChatLaunch`, `collectVerifiedAntigravityQuota`, `listModels` | Chat WSL truyền `--input-format text --output-format text`; đo quota chạy 2 tiến trình `wsl.exe` nối tiếp (`verifyIdentity` rồi `agy usage`) chung timeout `20s`. | `shell: false`, giữ nguyên `PACKAGED_*_IDENTITY_GATE` (`POL-02`/`POL-03`), không fallback `agy.exe`. |
| `src/models/orchestration/orchestration_runtime.mjs:376, 2744-2836, 2983-2994, 3226, 3554-3565, 3726-3772` | `allowSameProviderAutomaticRotation`, `buildChatStandardInput`, `selectChatProfileForQuota`, `executeWindowsNativeChat`, `createCoordinatorAuthoredHandoff` | Cờ xoay đọc tĩnh từ `m32.allowSameProviderAutomaticRotation === true`; ngưỡng kiểm mềm đang là `20%` trên `5h` và `> 0%` trên `7d`; handoff chỉ viết cho `codex` + `workspace_write` và chưa có jitter `20–45s`; `codex` chỉ bật `--json` khi có `onProviderEvent` (chỉ gắn cho `workspace_write`). | Giữ bất biến `POL-02..05`, `User message (unmodified):` giữ nguyên văn, mọi timer hủy sạch khi `close()`. |
| `src/models/orchestration/chat_stream_runner.mjs:124-139, 384-403` | `publishRunStatus`, `runReservedChat` | Mới phát `chat-run`, `chat-delta`, `chat-message`; chưa có kênh `chat-activity` ghi nhận bước đang làm (suy luận, đọc tệp, chạy lệnh). | Không ghi nhầm log công cụ vào nội dung `ASSISTANT` cuối cùng; bảo đảm giới hạn kích thước frame SSE. |
| `src/controllers/frontend_distribution.mjs:149-151` & `src/controllers/hypertext_transfer_protocol_controller.mjs:856-920` | `loadFrontendDistribution`, HTTP router | Chỉ ánh xạ `/` và `/index.html` tới `dist/index.html`; chỉ có `/api/project/files` (gợi ý tên tệp), chưa có `/api/project/file-content` hay `/api/account-profiles/rotation-policy`. | `verifyFrontendDistributionTree` cho phép alias nhiều URL vào cùng `index.html`; mọi API đọc tệp bắt buộc Bearer + kiểm `realpathSync.native` + `Cache-Control: no-store`. |
| `frontend/src/chat/orchestrator_response.tsx:12-50` & `frontend/src/chat/chat_session.tsx:402-425` | `OrchestratorResponse`, `ChatSession` | `OrchestratorResponse` không parse Markdown (chỉ tách ` ``` `); nút thu gọn chỉ nằm ở header trên, không có ở đáy; tin nhắn của Owner (`role === 'USER'`) chưa có nút thu gọn ở cả đầu và cuối. | React thuần, `0` `dangerouslySetInnerHTML`, giữ ổn định `data-testid="stream-response"` và `toggle-orchestrator-response-<id>`. |
| `frontend/src/chat/execution_timeline.tsx:11-23` | `ExecutionTimeline` | Chỉ render `<details><summary><strong>Đang chạy</strong></summary>Lượt <id></details>`, chưa có animation pulse/spinner, chưa có bộ đếm thời gian, chưa hiện bước hoạt động hay đếm ngược jitter. | Giữ `data-testid="execution-timeline"` và `timeline-step-<runId>`. |
| `frontend/src/panels/accounts_and_usage.tsx:204-229, 288-312, 350-415` & `frontend/src/application/control_center.tsx:107-122` | `AccountsAndUsage`, `AccountQuotaPanel` | `rank = profileOrder.indexOf(profileId)` gộp chung mọi hãng (`Antigravity` hiện `#1` và `#4`); `windows: discovery?.windows ?? profile.windows` khiến object `{ '5h': null, '7d': null }` đè trắng số đo cũ; nút `Làm mới` không hiện tiến độ `(1/3)`. | Type guard nghiêm ngặt (`contracts/account_usage.ts`), giữ `data-testid="profile-priority-rank-*"`, `profile-move-up-*`, `profile-move-down-*`. |

---

## Gate 3 — Reachability, Implementation Decisions & Cross-Lane Contracts

### Các quyết định triển khai cốt lõi (`D1`–`D7`)

1. **`D1` — 1 công tắc Opt-in duy nhất (tách khỏi registry cũ) & Tách thứ tự ưu tiên theo từng hãng (`Lane 1` + `Lane 3` + `Lane 4`):**
   - Lưu trạng thái công tắc tại tệp `owner-rotation-policy.json` trong `physicalDataDirectory` (`{ schemaVersion: 1, sameProviderPaidAutoRotationEnabled: false, thresholdPercent: 10, jitterMinSeconds: 20, jitterMaxSeconds: 45, updatedAtUtc }`, ghi atomic `mode: 0o600`, **0 SQLite migration**, lỗi/thiếu tệp fail-closed về `false`).
   - **Tương thích tuyệt đối với `evaluateQuotaPolicy` cũ và hòa giải đúng 1 công tắc duy nhất (Gate 7 R-02):** Không ép `evaluateQuotaPolicy` từ chối các test cũ truyền registry `PRO + VERIFIED_COMPLIANT` khi thiếu cờ mới. Thay `const allowSameProviderAutomaticRotation` tĩnh ở `orchestration_runtime.mjs:376` bằng hàm động `isSameProviderAutomaticRotationEnabled()`:
     - Ở **production** (`server.mjs`, nơi `m32.allowSameProviderAutomaticRotation` không được đặt), trạng thái tự xoay phụ thuộc **duy nhất** vào công tắc `owner-rotation-policy.json` (`sameProviderPaidAutoRotationEnabled`, mặc định `false`); bật công tắc trên UI có hiệu lực ngay lập tức tại mọi điểm tự chọn, đánh thức Watchdog và dispatch, tắt công tắc khóa ngay lập tức.
     - Với **fixture test cũ** truyền tường minh `m32.allowSameProviderAutomaticRotation: true`, hàm trả `true` (và `false` nếu fixture truyền tường minh `false`) để giữ tương thích ngược 100% mà không tạo hai công tắc song song ở production.
     - Khi công tắc **BẬT** (`ownerOptInSameProviderPaidRotation: true`), `evaluateQuotaPolicy` chấp nhận ngoại lệ `OL-2026-12-04-A18` chỉ cho đúng khóa `same_provider_quota_auto_rotation` cùng hãng trả phí sau khi kiểm **cả hồ sơ nguồn lẫn hồ sơ đích** đều là `PAID`, không có thu hồi (`revocations`), quota `LIVE`, hỗ trợ model/effort và hợp lệ `evaluateDataBoundaryPolicy`.
   - **Ranh giới dữ liệu `F-24` khi xoay:** Gỡ điều kiện ép `workspace_type = ?` trong bộ chọn ứng viên/handoff khi `dataClassification === 'STANDARD'` để cho phép `STANDARD: BUSINESS ↔ PERSONAL` (theo `OL-2026-12-02-A31` & `E-04`), đồng thời giữ chặn cứng `WORK_CONFIDENTIAL: BUSINESS → PERSONAL` (`403 ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED`).
   - **Thứ tự ưu tiên theo từng hãng:** `reorderProfiles(orderedProfileIds, actor, { provider })` chỉ sắp xếp và cấp lại `priority` trong đúng tập hồ sơ của `provider` tương ứng (tương thích ngược khi caller cũ không truyền `provider` bằng cách tự nhóm theo `row.provider` của từng hồ sơ). `formatGlobalProfileView` trả thêm `providerPriorityRank` (`1, 2, 3...` riêng trong nhóm `codex` và riêng trong nhóm `antigravity`). Trên UI `accounts_and_usage.tsx`, mỗi nhóm hãng có bảng thứ tự `Ưu tiên #1, #2, #3...` độc lập; nút `↑ / ↓` và kéo/thả bị chặn kéo chéo sang hãng khác.

2. **`D2` — Ngưỡng `<= 10%`, Jitter `20–45 giây` có kiểm lại sau jitter, Nối checkpoint `PAUSED_QUOTA` & Watchdog tự hồi (`Lane 1` + `Lane 3` + `Lane 4`):**
   - **Ngưỡng mềm `<= 10%` (`5h <= 10` HOẶC `7d <= 10`):**
     - Đang chạy lượt trên acc `#1`: **không cắt ngang lượt đang chạy**; sau khi lượt hoàn tất, nếu số đo live mới nhất cho thấy `5h <= 10%` hoặc `7d <= 10%`, Harness đặt trạng thái chờ chuyển với thời gian nghỉ jitter ngẫu nhiên trong **`[20_000, 45_000] ms`** (tiêm `jitterMs` được trong unit test tất định) rồi tự chuyển sang acc trả phí ưu tiên kế tiếp (`#2`) còn `> 10%` cả `5h` lẫn `7d`.
     - **Tái kiểm tra ngay sau jitter (Gate 7 R-02):** Trước khi spawn lượt trên acc `#2` sau khi hết jitter, bắt buộc đọc lại công tắc Opt-in, trạng thái `ACTIVE`/thu hồi, phân loại dự án (`STANDARD`/`WORK_CONFIDENTIAL`) và quota LIVE; nếu Owner đã tắt công tắc hoặc đổi phân loại sang `WORK_CONFIDENTIAL` trong lúc chờ jitter thì dừng an toàn, không xoay.
     - Khi bắt đầu lượt mới nếu acc đang chọn đã `<= 10%` và có acc kế tiếp khả dụng `> 10%`: áp jitter `20–45s`, hiển thị `WAITING_USAGE` kèm đếm ngược `nextCheckAtUtc` và lý do `ROTATION_JITTER_COOLDOWN` trên `ExecutionTimeline`, rồi tự chạy trên acc kế tiếp.
   - **Ngưỡng cứng `429` / `PAUSED_QUOTA` giữa lượt (mốc GREEN hoàn tất ở Wave 2 sau khi `Lane 3` nâng `chat_stream_runner.mjs`):** Mở rộng lưu và nối checkpoint từ `PAUSED_QUOTA` sang acc ưu tiên kế tiếp cho **cả Codex lẫn Antigravity** (hỗ trợ `plan_only`, `auto_orchestrate` và `workspace_write` trên đúng lane cách ly, nghỉ jitter `20–45s` + tái kiểm sau jitter, bảo toàn `checkpointAuthority` và `remediation_attempt_ledger`).
   - **Hết mọi acc khả dụng cùng hãng (`harness_supervisor.mjs` + `orchestration_runtime.mjs`):** Watchdog theo dõi toàn bộ acc trả phí cùng hãng (không chỉ `[original]`), tính `earliestRefillAt`, hiện đếm ngược trên UI; khi **bất kỳ acc trả phí cùng hãng nào hồi trước** (gồm ca **acc `#2` hồi trước `#1`**), tái kiểm điều kiện tuân thủ/dữ liệu rồi tự đánh thức và tiếp tục.

3. **`D3` — Render Markdown an toàn chống XSS & chống treo DoS (`Lane 2`):**
   - Xây dựng `markdown_renderer.tsx` bằng React AST thuần (**tuyệt đối không** dùng `dangerouslySetInnerHTML`, `innerHTML`, `eval`, hay thư viện parse HTML ngoài; giữ **0 `node_modules`** ở Portable).
   - Hỗ trợ đầy đủ: tiêu đề `#`–`####` (phân cấp màu), đoạn văn, `**đậm**`, `*nghiêng*`, `~~gạch ngang~~`, inline `` `code` `` (pill màu vàng/hổ phách nổi bật trên Dark & Light), fenced code blocks ```` ```lang ```` (thanh tiêu đề ghi ngôn ngữ + nút `Sao chép mã`), bảng GFM `| ... |` trong `.table-scroll`, danh sách gạch đầu dòng & đánh số lồng nhau, blockquote `>` (viền trái `--accent`), đường kẻ ngang `---`, huy hiệu màu trạng thái (`PASS`/`GREEN`/`OK`, `FAIL`/`BLOCKER`/`RED`, `HOLD_WRITE`/`WARNING`/`PENDING`), và **thẻ link tệp màu xanh dương có biểu tượng loại tệp (`M↓`, `TS`, `JS`, `CS`, `JSON`, `LOG`...)** cho link `[label](file:///...)` hoặc đường dẫn tệp hợp lệ `[label](docs/...)`.
   - **Bảo mật & giới hạn chống DoS (Gate 7 R-02):** Mọi thẻ HTML thô render thành text node; chuẩn hóa URI (trim/loại ký tự điều khiển) trước khi phân loại — chỉ cho `http:`, `https:` (`rel="noopener noreferrer"`), định tuyến `file:`/đường dẫn nội bộ qua `/viewer`, vô hiệu hóa mọi URI mơ hồ/nguy hiểm (`javascript:`, `data:`, `vbscript:`) và tài nguyên ảnh/nhúng bên ngoài; áp trần độ sâu lồng (`MAX_MARKDOWN_DEPTH = 6`) và tổng số nút AST (`MAX_MARKDOWN_NODES = 4000`), phần vượt trần tự hạ cấp an toàn về khối văn bản thuần không treo trình duyệt hay tràn stack.

4. **`D4` — Nút Thu gọn hai đầu & Phong cách súc tích kiểu CLI (`Lane 2` + `Lane 3` + `Lane 4`):**
   - Component `collapsible_message.tsx` bọc nội dung của **cả Prompt Owner (`USER`) lẫn Phản hồi Orchestrator (`ASSISTANT`)**.
   - Quy tắc ngưỡng: đo số dòng thực (`text.split(/\r?\n/).length >= 6` hoặc `text.length >= 420`). Khi đạt ngưỡng, hiển thị nút **`Thu gọn`** ở **cả thanh đầu lẫn thanh cuối** khung tin nhắn (trên Orchestrator giữ nguyên `data-testid="toggle-orchestrator-response-<id>"` ở nút đầu và bổ sung `data-testid="toggle-orchestrator-response-bottom-<id>"` ở đáy; trên Owner thêm `toggle-user-message-top-<id>` và `toggle-user-message-bottom-<id>`).
   - Khi thu gọn: giữ **2–3 dòng xem trước** (clamp gọn + nút `Mở rộng (<N> dòng)` rõ ràng), và khi bấm **`Thu gọn` ở đáy**, gọi `articleElement.scrollIntoView({ block: 'nearest', behavior: 'smooth' })` để không lạc vị trí cuộn.
   - **Chỉ dẫn súc tích kiểu CLI (`Lane 3`):** `buildChatStandardInput` bổ sung 1 đoạn chỉ dẫn ngắn gọn trước `User message (unmodified):` cho lượt chat tương tác (không đổi nguyên văn câu hỏi Owner và không phá `digestRequest`).

5. **`D5` — Tab trình duyệt mới `/viewer` đọc tệp an toàn (`Lane 2` + `Lane 3` + `Lane 4`):**
   - `frontend_distribution.mjs` ánh xạ `GET /viewer` tới cùng `dist/index.html`; HTTP controller gắn bộ header bảo mật cho `/viewer`: `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`.
   - **Xác thực hai chiều cùng origin KHÔNG LỘ TOKEN trên URL (Gate 7 R-02):**
     - Tab Chat mở `const viewerWindow = window.open('/viewer?projectId=...&path=...&line=...', '_blank')` (không chứa token trong URL hay `localStorage`/`sessionStorage`).
     - `FileViewerPage` sinh `nonce` một lần có TTL `15 giây`, gửi `window.opener?.postMessage({ type: 'harness-viewer-auth-request', nonce }, window.location.origin)` và **chỉ chấp nhận phản hồi** có `event.origin === window.location.origin && event.source === window.opener && event.data?.type === 'harness-viewer-auth-grant' && event.data.nonce === nonce` trong thời hạn TTL (hủy listener ngay sau khi nhận 1 lần).
     - Tab Chat xác minh `event.origin === window.location.origin && event.source === viewerWindow` trước khi gửi `postMessage` tới đúng `viewerWindow` với `targetOrigin = window.location.origin`. Nếu mở `/viewer` độc lập không có `opener`, hiện màn hình đăng nhập Harness gọn ngay trên trang.
   - **Backend `POST /api/project/file-content` (`project_file_reader.mjs`):**
     - Bắt buộc Bearer token Owner hợp lệ + `Cache-Control: no-store` + **ràng buộc `projectId` đúng với dự án đang mở / được cấp quyền của phiên hiện tại** (không cho đọc chéo dự án khác chưa mở).
     - Chuẩn hóa đường dẫn (chặn tuyệt đối đường dẫn UNC `\\server\...`, device `\\.\`/`\\?\`, Alternate Data Stream `:`, ký tự điều khiển); quy đổi `/mnt/<drive>/...` sang `<DRIVE>:\...` khi hợp lệ.
     - Tái dùng kiểm từng thành phần đường dẫn, mở file descriptor và kiểm lại danh tính vật lý sau đọc (chống TOCTOU đổi symlink/junction giữa lúc kiểm và đọc).
     - Ranh giới gốc tin cậy: cho đọc tệp trong `physicalProjectRoot` của dự án đang mở; với bản chạy từ mã nguồn (`!isPortable`), cho đọc thêm tài liệu chỉ đọc trong `docs/` và `.agents/` của `Multi-Agents-Harness`; với bản **Windows Portable sạch** (không chứa `docs/`/`.agents/` của repo Harness), chỉ đọc tệp trong dự án đang mở và trả rõ `404 ERR_FILE_NOT_FOUND` nếu link trỏ tài liệu ngoài gói.
     - Kiểm denylist bí mật trên đường dẫn chuẩn hóa (trả `403 ERR_FILE_VIEW_FORBIDDEN`): `.env*`, `*.key`, `*.pem`, `*.pfx`, `*.p12`, `*secret*`, `auth.json`, `credentials*`, `*.db`, `*.db-wal`, `*.db-shm`, `owner_local_secret.key`, `antigravity-wsl-ui-cache.json`, `antigravity-wsl-profiles.json`; chặn tệp nhị phân (`0x00`); chốt thống nhất **`413 ERR_FILE_TOO_LARGE`** khi dung lượng `> 512 KiB`.

6. **`D6` — Hiệu ứng đang chạy & Stream tiến trình sống từ CLI (`Lane 3` + `Lane 4`):**
   - **Chọn fallback `text` TRƯỚC KHI gửi prompt (Gate 7 R-03):** `discoverAntigravityChatCapabilities` kiểm tra `--help` của đúng binary native/WSL xem có quảng cáo `--output-format` hỗ trợ `stream-json` hay không; quyết định dùng `stream-json` hay fallback `text` **trước khi spawn**, tuyệt đối không chạy lại lượt ghi hai lần.
   - **Parser chuẩn hóa `cli_activity_parser.mjs` (`Lane 3`):**
     - Hỗ trợ ghép chunk UTF-8 (`StringDecoder`), xử lý dòng cuối thiếu `\n`, tách hoàn toàn sự kiện `chat-activity` / `checkpoint` khỏi **văn bản trợ lý thực phát**, và khử trùng giữa các mảnh `delta` với tin `final` (không nhân đôi chữ).
     - **Codex (`codex exec --json`):** bật `--json` cho mọi lượt chat native, trích đồng thời văn bản trợ lý, checkpoint `file_change`/`thread_id` và `chat-activity` (`THINKING`, `READING_FILE`, `RUNNING_COMMAND`, `WRITING_FILE`, `COMPOSING`).
     - **Antigravity (`agy --output-format stream-json`):** kiểm chứng thực nghiệm trực tiếp schema NDJSON của `agy 1.5.24` trên WSL2 trước khi khóa parser; lọc bí mật trong `detail`; giữ bộ đếm `emittedAssistantChars`: nếu tiến trình thoát mã `0` mà chỉ có `chat-activity` (`emittedAssistantChars === 0`) thì **bắt buộc** chốt `FAILED` với `ERR_CHAT_PROVIDER_NO_OUTPUT` (không bao giờ biến lượt rỗng thành `COMPLETED`!).
   - **SSE `chat-activity` & UI sống (`Lane 3` + `Lane 4`):** `chat_stream_runner.mjs` phát SSE `chat-activity` (giới hạn `24` bước gần nhất trong RAM mỗi lượt, không ghi đè tin `ASSISTANT`); `ExecutionTimeline` hiện pulse/spinner (tôn trọng `prefers-reduced-motion`), đồng hồ chạy giây thực, bước hoạt động hiện tại và đếm ngược jitter/Watchdog.

7. **`D7` — Tối ưu tốc độ & độ ổn định load hạn mức Antigravity (`Lane 1` + `Lane 4`):**
   - **Gộp 1 lệnh WSL2 giữ trọn mã lỗi `77`/`78` (Gate 7 R-03):** `PACKAGED_QUOTA_IDENTITY_GATE` (và bản helper legacy `--print /usage`) chạy trong **đúng 1 tiến trình `wsl.exe`**: kiểm tra `accountDigest` nội bộ bằng Python → sai digest thoát mã `77`, lỗi probe/chưa đăng nhập thoát mã `78` (không chạy `agy`, không xuất OAuth thô), khớp digest mới `exec` thẳng `agy usage --output-format json` (hoặc `--print /usage --output-format json` với binding legacy). `runBoundedCli` trả thêm `exitCode` khi `code !== 0` để `antigravity_windows_subsystem_transport.mjs` ánh xạ chính xác `77 → ERROR_ANTIGRAVITY_ACCOUNT_IDENTITY_NOT_VERIFIED` và `78 → ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_SIGN_IN_REQUIRED` thay vì gom vào `EXIT_NONZERO`.
   - **Tách refresh quota thường vs quét lại catalog model:** Khi `refreshProfile` gọi với `refreshCapabilities: true` (và `forceCatalogRescan !== true`), chỉ bỏ gọi `agy models` khi `capabilities_json` là schema v2 có `catalog.completeness === 'COMPLETE'`, còn hạn `validUntilUtc > now`, khớp `identityRevision`, và quyền mới đến từ `LIVE + VERIFIED entitlementGroups` (vẫn kiểm lại `identityRevision` trong giao dịch trước khi commit). Khi cần quét lại danh mục model tường minh (`forceCatalogRescan: true`) hoặc catalog hết hạn/lỗi thì vẫn gọi `agy models`.
   - **Giữ số liệu gần nhất chỉ phục vụ hiển thị & Sửa ghi đè rỗng:** `formatGlobalProfileView` xuất `staleWindows` + `staleObservedAtUtc` + `quotaStale: true` từ `latestUsage?.staleSnapshot` (tuyệt đối **không** dùng `staleSnapshot` để cấp quyền xoay hay vượt cổng quota `LIVE`). `accounts_and_usage.tsx` chỉ ghi đè `windows` từ `discovery` khi có ít nhất 1 cửa sổ hợp lệ; khi `windows` hiện tại rỗng nhưng có `staleWindows`, hiển thị thanh `%` kèm nhãn vàng `Số liệu cũ lúc HH:mm`; nút Làm mới hiển thị tiến độ `Đang làm mới (1/3)…`.

### Khung Hợp đồng Liên mảng (`Cross-Lane API / Data Contract` — chốt trước khi mở Wave 1)

| Endpoint / Event | Đầu vào / Payload | Đầu ra & Bảo đảm tương thích |
|---|---|---|
| `GET /api/account-profiles/rotation-policy` | Bearer Owner | `200 { ok: true, policy: { sameProviderPaidAutoRotationEnabled: boolean, thresholdPercent: 10, jitterMinSeconds: 20, jitterMaxSeconds: 45, updatedAtUtc: string \| null } }`, `Cache-Control: no-store`. |
| `POST /api/account-profiles/rotation-policy` | `{ sameProviderPaidAutoRotationEnabled: boolean }` | `200 { ok: true, policy: ... }` sau atomic write `0o600`; sai kiểu trả `400 ERR_INVALID_PROFILE_PAYLOAD`. |
| `POST /api/account-profiles/reorder` | `{ orderedProfileIds: string[], provider?: 'codex' \| 'antigravity' }` | `200 { ok: true, profiles }`; cập nhật `priority` độc lập trong từng `provider`, giữ nguyên thứ tự hãng khác; trả `providerPriorityRank` (`1..N`) trên từng hồ sơ. |
| `GET /api/account-profiles` & `GET /api/accounts/discovered` | Query hiện hành | Bổ sung không phá vỡ: `providerPriorityRank: number`, `staleWindows?: { '5h': QuotaWindow \| null, '7d': QuotaWindow \| null }`, `staleObservedAtUtc?: string \| null`, `quotaStale?: boolean`, `rotationPolicy` (trên `/api/account-profiles`). |
| `GET /viewer` | Query `projectId`, `path`, `line?` | `200 text/html` phục vụ `dist/index.html` (chỉ đọc, 0 token trong URL). |
| `POST /api/project/file-content` | Bearer Owner + `{ projectId: string, path: string }` | `200 { ok: true, path: string, relativePath: string, fileName: string, language: string, isMarkdown: boolean, content: string, lineCount: number, truncated: boolean }`; từ chối traversal/symlink/secret bằng `403 ERR_FILE_VIEW_FORBIDDEN`, tệp quá cỡ bằng `413 ERR_FILE_TOO_LARGE`, không tìm thấy bằng `404 ERR_FILE_NOT_FOUND`. |
| SSE `chat-activity` | `{ taskId, runId, sequence, phase: 'PREPARING' \| 'THINKING' \| 'READING_FILE' \| 'RUNNING_COMMAND' \| 'WRITING_FILE' \| 'COMPOSING' \| 'ROTATING', label: string, detail?: string, startedAtUtc: string, timestampUtc: string }` | Phát song song `chat-run` / `chat-delta`; `chat_events.ts` kiểm type guard nghiêm ngặt; sự kiện cũ/lạ bị bỏ qua an toàn không gây crash Resync loop. |
| SSE `chat-run` (mở rộng tùy chọn) | Giữ toàn bộ trường cũ + `startedAtUtc?: string`, `rotationNotice?: { reason: string, fromProfileId: string, toProfileId?: string, resumeAtUtc?: string }` | Tương thích ngược 100% với `isChatRunEvent` hiện hành. |

---

## Gate 4 — Data Edge-Case Truth Table & UX Parity Matrix

### Bảng Chân Trị Dữ Liệu Biên (`Data Edge-Case Truth Table`)

| Mã | Input / State | Rule | Expected |
|---|---|---|---|
| `E-01` | Công tắc Opt-in chưa từng bật / tệp `owner-rotation-policy.json` thiếu hoặc JSON hỏng | Fail-closed mặc định | `sameProviderPaidAutoRotationEnabled === false`; `evaluateQuotaPolicy` trả `PROHIBITED`; 0 tự xoay. |
| `E-02` | Công tắc Opt-in = `true`, acc `#1` (Codex Business) còn `<= 10%`, acc `#2` là tài khoản `FREE` | Khóa cứng cấm acc Free | Bị từ chối (`ERROR_FREE_ACCOUNT_AUTO_ROTATION_FORBIDDEN`), không bao giờ xoay sang acc Free. |
| `E-03` | Công tắc Opt-in = `true`, dự án `WORK_CONFIDENTIAL`, acc `#1` (`BUSINESS` `<= 10%`), acc `#2` (`PERSONAL` `95%`) | Ranh giới dữ liệu `F-24` | Chặn cứng (`ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED`), không xoay sang `PERSONAL`. |
| `E-04` | Công tắc Opt-in = `true`, dự án `STANDARD`, acc `#1` (`BUSINESS` `<= 10%`), acc `#2` (`PERSONAL` `80%`) cùng hãng; và ca tắt công tắc/đổi sang `WORK_CONFIDENTIAL` giữa lúc chờ jitter | Xoay cùng hãng trả phí + tái kiểm sau jitter | Khi giữ nguyên `STANDARD + ON`: nghỉ jitter `20–45s` → chuyển sang `#2`; nếu tắt công tắc hoặc đổi sang `WORK_CONFIDENTIAL` trong lúc chờ jitter: hủy xoay an toàn trước khi spawn. |
| `E-05` | Công tắc Opt-in = `true`, cả acc `#1` và `#2` cùng hãng đều `<= 10%`, sau đó **acc `#2` hồi trước `#1`** | Watchdog đa ứng viên (`harness_supervisor.mjs` + runtime) | Vào `WAITING_USAGE` / `PAUSED_QUOTA`, theo dõi cả `#1` và `#2`, hiện đếm ngược, tự thức và chạy tiếp trên `#2` ngay khi `#2` hồi `> 10%`. |
| `E-06` | Reorder `Antigravity` (`#2` lên `#1`) khi trong bể có 2 `Codex` và 3 `Antigravity` | Tách rank theo từng hãng | `Codex` giữ nguyên `#1, #2`; `Antigravity` cập nhật `#1, #2, #3` bền vững qua F5 & restart. |
| `E-07` | Phản hồi chứa `<script>`, `<img onerror>`, `[x](javascript:...)`, delimiter chưa đóng, danh sách lồng 20 tầng, bảng lớn sát `512 KiB` | Zero-HTML React AST + trần độ sâu/số nút | Render vô hại (`0` script/img/javascript URI), không treo UI/tràn stack, phần vượt trần chuyển văn bản thuần. |
| `E-08` | Link tệp dạng `[STATUS.md](file:///mnt/d/Multi-Agents-Harness/docs/STATUS.md#L7-L15)` hoặc `[App.cs](Assets/Scripts/App.cs#L42)` trên Source & Portable | Chuẩn hóa đường dẫn + ranh giới nguồn | Source: mở `/viewer` cuộn & tô sáng dòng đích; Portable: đọc đúng tệp trong dự án đang mở, trả `404 ERR_FILE_NOT_FOUND` sạch cho tài liệu ngoài gói. |
| `E-09` | Gọi `POST /api/project/file-content` với `../../...`, UNC `\\host\share`, `\\.\pipe\x`, `file.txt:ads`, `.env`, `auth.json`, `*.db`, symlink thoát gốc, dự án khác chưa mở, hoặc tệp `> 512 KiB` | Ranh giới dự án đang mở + descriptor + denylist + `413` | Từ chối `403 ERR_FILE_VIEW_FORBIDDEN` (`0` byte rò rỉ), riêng quá `512 KiB` trả thống nhất `413 ERR_FILE_TOO_LARGE`. |
| `E-10` | Mở `/viewer` từ tab Chat vs mở độc lập vs `postMessage` từ `origin`/`source` giả hoặc `nonce` hết hạn | Xác thực hai chiều + CSP/`frame-ancestors 'none'`/`no-referrer` | Từ Chat: nhận phiên 1 lần không lộ token trên URL; origin/source/nonce sai bị từ chối tuyệt đối; mở độc lập hiện form đăng nhập. |
| `E-11` | Tin nhắn Owner 5 dòng vs 6 dòng; Phản hồi Orchestrator 5 dòng vs 30 dòng | Ngưỡng `>= 6` dòng (hoặc `>= 420` ký tự) | 5 dòng ngắn: không hiện nút thừa; `>= 6` dòng: hiện nút `Thu gọn` ở cả đầu & cuối, bấm ở đáy thu gọn còn 2–3 dòng xem trước & cuộn về đầu tin. |
| `E-12` | `agy` chỉ xuất `chat-activity` rồi `exit 0` (0 chữ trợ lý), hoặc chunk UTF-8 cắt giữa dòng/thiếu `\n`, hoặc binary thiếu cờ `stream-json` | Đếm chữ trợ lý thực phát + fallback chọn trước khi gửi | Chỉ có activity (0 chữ) → `FAILED` (`ERR_CHAT_PROVIDER_NO_OUTPUT`); UTF-8/dòng cuối vẹn nguyên không trùng lặp; binary không hỗ trợ `stream-json` chọn `text` trước khi spawn (0 chạy đúp lượt ghi). |
| `E-13` | `Antigravity (Ô #2)` đang chạy lượt chat hoặc WSL2 trả mã `77` (sai digest) / `78` (chưa đăng nhập) / timeout | Ánh xạ mã thoát `77`/`78` + `staleWindows` chỉ hiển thị | Sai digest → `ERROR_ANTIGRAVITY_ACCOUNT_IDENTITY_NOT_VERIFIED` (`0` lần chạy `agy`); bận/timeout giữ thanh `%` từ `staleWindows` kèm nhãn vàng `Số liệu cũ lúc HH:mm` (không dùng để vượt cổng quota `LIVE`, không bị `discovery?.windows` đè rỗng). |
| `E-14` | Làm mới Antigravity khi catalog v2 còn hạn `< 15 phút` vs `forceCatalogRescan` / hết hạn | 1-spawn WSL2 (`usage` & `--print /usage`) + skip `agy models` có điều kiện | Còn hạn + đúng `identityRevision` + `LIVE VERIFIED entitlementGroups`: đúng **1 lần `wsl.exe`**; hết hạn hoặc yêu cầu quét lại catalog: gọi thêm `agy models`. |

### UX Parity Matrix (Desktop `1440×900` & Mobile `390×844` · Dark & Light)

| Vùng giao diện | Yêu cầu hiển thị & tương tác đo được |
|---|---|
| **Phản hồi Orchestrator** | Tiêu đề phân cấp màu rõ ràng, chữ đậm nổi, bảng cuộn ngang không vỡ layout mobile, inline code màu nhấn vàng/hổ phách, code block có nhãn ngôn ngữ & nút `Sao chép mã`, link tệp hiển thị dạng thẻ xanh có biểu tượng loại tệp (`M↓`, `TS`, `CS`...) bấm mở tab `/viewer`. |
| **Thu gọn hai đầu (Owner + Orchestrator)** | Với tin dài (`>= 6` dòng), nút `Thu gọn` hiện ở cả phía trên và phía dưới khung tin; khi thu gọn hiện bản xem trước 2–3 dòng và nút `Mở rộng`; bấm `Thu gọn` ở đáy cuộn về đầu tin mượt. |
| **Hộp tiến trình sống (`ExecutionTimeline`)** | Khi `RUNNING`/`PENDING`/`WAITING_USAGE`: hiện chỉ báo chuyển động (pulse/spinner), đồng hồ đếm giây thực (`00:01`, `00:02`…), tên bước đang làm thực tế (`Đang suy luận…`, `Đang đọc tệp…`, `Đang chạy lệnh…`, `Đang soạn phản hồi…`) hoặc đếm ngược jitter chuyển acc, đóng/mở được không làm mất chữ đang stream. |
| **Trang `/viewer`** | Thanh đầu hiển thị tên tệp, đường dẫn tương đối, nút sao chép đường dẫn/nội dung, nút chuyển theme khớp preference; tệp `.md` render bằng `MarkdownRenderer` đẹp mắt; tệp code hiển thị số dòng cố định + tô sáng dòng `#L...`. |
| **Trang `Tài khoản và hạn mức`** | Đúng **1 công tắc Opt-in duy nhất** ở đầu trang (mặc định TẮT); mỗi nhóm hãng đánh số riêng **`Ưu tiên #1, #2, #3...`** (`Codex` độc lập với `Antigravity`); nút `Làm mới hạn mức` hiện tiến độ **`Đang làm mới (1/3)…`**; thẻ bị bận/timeout giữ thanh `%` kèm nhãn vàng **`Số liệu cũ lúc HH:mm`**. |

---

## Gate 5 — Business-Driven Testing, 5-Level Separation (`EV-08`), & Mandatory ACs (`CE-09`)

Tuân thủ tuyệt đối `OL-2026-12-04-A14`: không thay thế hành trình `REAL_RUNTIME` bằng mock/fixture, không bỏ qua kiểm thử runtime để tiết kiệm quota, và tách bạch rõ 5 cấp độ bằng chứng (`L1 Static/Unit`, `L2 Integration`, `L3 Real Runtime`, `L4 Visual/Playwright Desktop+Mobile Source+Portable`, `L5 Owner UAT`).

| AC | `requiredEnvironment` | `requireRealUserJourney` | `requiredVerifierKinds` | `evidenceClass` | Điều kiện đạt đo được & Bằng chứng bắt buộc |
|---|---|---|---|---|---|
| `AC-UXR-01` | `REAL_RUNTIME` | `true` | `BACKEND_INTEGRATION`, `WEB_BROWSER_E2E` | `RUNTIME_SYSTEM_VERIFICATION` | Thứ tự ưu tiên tách riêng từng hãng (`Codex #1, #2...` và `Antigravity #1, #2...`); bấm `↑ / ↓` trên UI đổi đúng hạng trong cùng hãng và giữ nguyên hãng khác sau F5 & restart server. |
| `AC-UXR-02` | `REAL_RUNTIME` | `true` | `BACKEND_INTEGRATION`, `WEB_BROWSER_E2E` | `RUNTIME_SYSTEM_VERIFICATION` | Đúng **1 công tắc Opt-in duy nhất** ở đầu trang `Tài khoản và hạn mức` (mặc định TẮT → bảo toàn 100% test chặn `A31` & `PRO + VERIFIED_COMPLIANT`); khi gạt BẬT và bền vững qua restart: acc `#1` trả phí chạm `<= 10%` đợi xong lượt → nghỉ jitter (kiểm đếm ngược + tái kiểm ngay sau jitter, hủy xoay nếu tắt công tắc hoặc đổi sang `WORK_CONFIDENTIAL`) → chuyển sang acc `#2` cùng hãng trả phí (gồm `STANDARD: BUSINESS ↔ PERSONAL`); sau Wave 2 tự nối checkpoint `PAUSED_QUOTA` đa hãng/đa chế độ; Watchdog tự thức khi **acc `#2` hồi trước `#1`**; vẫn chặn cứng acc `FREE` và `WORK_CONFIDENTIAL → PERSONAL`. |
| `AC-UXR-03` | `REAL_RUNTIME` | `true` | `WEB_BROWSER_E2E`, `VISUAL_PARITY` | `RUNTIME_SYSTEM_VERIFICATION` | Phản hồi Orchestrator render Markdown thật bằng nút React (`0` `dangerouslySetInnerHTML`, `0` XSS/treo trên `E-07` gồm HTML/javascript URI/delimiter chưa đóng/list 20 tầng/bảng sát `512 KiB`): tiêu đề, bảng, danh sách, blockquote, inline code màu nhấn, code block có nút Copy, thẻ link tệp xanh kiểu Antigravity; xác minh ảnh chụp trên Dark & Light, Desktop `1440×900` & Mobile `390×844`. |
| `AC-UXR-04` | `REAL_RUNTIME` | `true` | `WEB_BROWSER_E2E`, `BACKEND_INTEGRATION` | `RUNTIME_SYSTEM_VERIFICATION` | Bấm link tệp mở **tab trình duyệt mới `/viewer`** (có header CSP/`frame-ancestors 'none'`/`Referrer-Policy: no-referrer`, xác thực hai chiều `nonce` TTL + `origin` + `source`, `0` token trong URL/localStorage); `POST /api/project/file-content` ràng buộc đúng dự án đang mở, chống TOCTOU descriptor, chặn `403` cho traversal/UNC/ADS/symlink/`.env`/`auth.json`/`*.key`/`*.db`, trả `413` cho tệp `> 512 KiB`, và trả `404` sạch trên Portable cho tài liệu ngoài gói. |
| `AC-UXR-05` | `REAL_RUNTIME` | `true` | `WEB_BROWSER_E2E` | `RUNTIME_SYSTEM_VERIFICATION` | Prompt Owner dài (`>= 6` dòng) và Phản hồi Orchestrator dài (`>= 6` dòng) đều có nút `Thu gọn` ở **cả đầu và cuối**; bấm `Thu gọn` ở đáy giữ 2–3 dòng xem trước và cuộn về đầu tin; bấm `Mở rộng` hiện lại đầy đủ; tin ngắn `< 6` dòng không hiện nút thừa; `buildChatStandardInput` gắn chỉ dẫn súc tích kiểu CLI trong khi giữ nguyên văn `User message (unmodified):`. |
| `AC-UXR-06` | `REAL_RUNTIME` | `true` | `WEB_BROWSER_E2E`, `CLI_PROCESS_E2E`, `BACKEND_INTEGRATION` | `RUNTIME_SYSTEM_VERIFICATION` | Bấm **Gửi** thật trên GUI + `server.mjs` thật + CLI thật (**Codex** và **Antigravity WSL2**): ngay lúc chạy thấy pulse/spinner + đồng hồ chạy giây + bước hoạt động từ `codex --json` / `agy --output-format stream-json`; kiểm đủ 3 ca stream (`activity-only` 0 chữ → `FAILED ERR_CHAT_PROVIDER_NO_OUTPUT`, câu trả lời thường lưu đúng 1 lần qua F5, `PAUSED_QUOTA`/stop giữ checkpoint) và chọn fallback `text` trước khi spawn (0 chạy đúp lượt ghi). |
| `AC-UXR-07` | `REAL_RUNTIME` | `true` | `WEB_BROWSER_E2E`, `BACKEND_INTEGRATION`, `CLI_PROCESS_E2E` | `RUNTIME_SYSTEM_VERIFICATION` | Làm mới Antigravity hiện `Đang làm mới (1/N)…`, giảm xuống **1 tiến trình `wsl.exe`** cho `verify + agy usage` (giữ cả 2 biến thể `usage`/`--print /usage` và ánh xạ đúng mã thoát `77` sai digest / `78` chưa đăng nhập với `0` lần chạy `agy`), bỏ qua `agy models` khi catalog v2 còn hạn 15 phút & khớp `identityRevision` (tách riêng `forceCatalogRescan`), giữ thanh `%` từ `staleWindows` kèm nhãn vàng `Số liệu cũ lúc HH:mm` chỉ hiển thị (`0` đè rỗng bởi `discovery?.windows`). |
| `AC-UXR-08` | `REAL_RUNTIME` | `true` | `BACKEND_INTEGRATION`, `WEB_BROWSER_E2E` | `RUNTIME_SYSTEM_VERIFICATION` | Đóng gói **Windows Portable** (`clean_room_smoke_test.mjs`: `ok: true`, `0 node_modules`, `0` bước build runtime, `/viewer` hoạt động trên bản Portable) + `tsc --noEmit` `exit 0` + `build_architecture_graph.mjs --check` `0` drift + `scan_javascript_rules.mjs` `0` blocker / `0` BR-026 mới + `scan_secrets.mjs` `0/0` + toàn bộ hồi quy 26 REQ bảo toàn PASS. |
| `AC-UXR-09` | `REAL_RUNTIME` | `true` | `WEB_BROWSER_E2E`, `DESKTOP_OS_INTERACTION` | `OWNER_UAT_PENDING` | Owner nghiệm thu trực tiếp trên trình duyệt thật với dự án **Đồ án 3/4**: kiểm cảm giác đọc Markdown & mở tab `/viewer`, thu gọn hai đầu, hiệu ứng đang chạy, tải hạn mức Antigravity, và gạt thử 1 công tắc tự xoay acc. Giữ trạng thái `UAT_PENDING` cho đến khi Owner xác nhận. |

### Ma trận kiểm thử RED → GREEN & Hồi quy

| Lane / Bộ test | RED cần xác lập trên `eb4da0a` | GREEN cần đạt trên ứng viên |
|---|---|---|
| **Lane 1** (`test_phase3_stage32_multi_account_watchdog_and_hardening.mjs`, `test_phase2_usage_parser_and_watchdog.mjs`) | Reorder vẫn gộp 1 trục chung; bật Opt-in chưa có storage; `harness_supervisor.mjs` chỉ đánh thức `[original]`; `collectVerifiedAntigravityQuota` gọi 2 lệnh `wsl.exe` và làm mất mã `77`/`78`; `formatGlobalProfileView` mất `staleWindows` khi lần đo sau `UNKNOWN`. | Toàn bộ test cũ (`Opt-in = OFF` và `PRO + VERIFIED_COMPLIANT`) giữ XANH; test mới RED→GREEN cho tách rank từng hãng, 1 công tắc Opt-in (`STANDARD: BUSINESS ↔ PERSONAL`, chặn `FREE` & `WORK_CONFIDENTIAL → PERSONAL`, tái kiểm sau jitter, Watchdog thức khi **acc `#2` hồi trước `#1`**), 1-spawn WSL2 giữ mã `77`/`78`, skip `agy models` trong 15 phút + tách `forceCatalogRescan`, và trả `staleWindows` chỉ hiển thị. |
| **Lane 2** (`test_phase3_desktop_contracts.mjs`) | `OrchestratorResponse` đổ thô `#`, `|---|`, `**`; không có thẻ link tệp hay `/viewer`; không có nút thu gọn hai đầu. | Unit test AST Markdown (tiêu đề, bảng, code block, inline code, link tệp, chặn XSS + giới hạn độ sâu/số nút `E-07`), logic thu gọn `>= 6` dòng, và xác thực hai chiều `nonce`/`origin`/`source` trên `FileViewerPage`. |
| **Lane 3** (`test_live_chat_and_file_difference_endpoints.mjs`) | `/viewer` trả `404`; `/api/project/file-content` & `/api/account-profiles/rotation-policy` chưa tồn tại; `agy` chạy `--output-format text` không phát `chat-activity`; nối checkpoint `PAUSED_QUOTA` mới hỗ trợ Codex `workspace_write`; `buildChatStandardInput` chưa có chỉ dẫn CLI. | Đủ test `E-08/09/10` (CSP/no-referrer, khóa dự án đang mở, chống TOCTOU/UNC/ADS/secret `403`, `413` quá `512 KiB`, Portable `404` tài liệu ngoài gói), parser NDJSON `agy stream-json` + `codex --json` + 3 ca stream (`activity-only -> ERR_CHAT_PROVIDER_NO_OUTPUT`, lưu 1 lần qua F5, `PAUSED_QUOTA`/stop giữ checkpoint) + chọn fallback `text` trước khi spawn, nối checkpoint đa hãng/đa chế độ, và chỉ dẫn CLI giữ nguyên văn prompt Owner. |
| **Lane 4** (`test_phase3_desktop_playwright.mjs`, `test_phase3_mobile_and_approval_banner_playwright.mjs`) | Chưa có nút thu gọn đáy/Owner, chưa có tab `/viewer`, chưa có pulse/timer/activity trên `ExecutionTimeline`, chưa có 1 công tắc Opt-in & `Ưu tiên #1, #2` tách theo hãng & `Số liệu cũ lúc HH:mm`. | Playwright Microsoft Edge (Desktop `1440×900` + Mobile `390×844`, Dark + Light, Source + Portable) bấm thật toàn bộ 7 hành trình `AC-UXR-01..07`, `0` console/page/HTTP error. |

---

## Danh sách Allowed Files phân bổ rạch ròi cho 4 Lane (0 chồng lấn trong mỗi sóng)

### Wave 1 — Lane 1 (`Codex` · `8` tệp)
1. `Tools/AgentHarness/src/core/provider_compliance_gate.mjs`
2. `Tools/AgentHarness/src/core/usage_probes.mjs`
3. `Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs`
4. `Tools/AgentHarness/src/core/harness_supervisor.mjs`
5. `Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs`
6. `Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs`
7. `Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs`
8. `Tools/AgentHarness/test/test_phase2_usage_parser_and_watchdog.mjs`

### Wave 1 — Lane 2 (`Antigravity` · `8` tệp)
8. `Tools/AgentHarness/frontend/src/chat/markdown_renderer.tsx` *(tạo mới)*
9. `Tools/AgentHarness/frontend/src/chat/collapsible_message.tsx` *(tạo mới)*
10. `Tools/AgentHarness/frontend/src/chat/orchestrator_response.tsx`
11. `Tools/AgentHarness/frontend/src/viewer/file_viewer_page.tsx` *(tạo mới)*
12. `Tools/AgentHarness/frontend/src/main.tsx`
13. `Tools/AgentHarness/frontend/src/styles/theme.css`
14. `Tools/AgentHarness/frontend/src/styles/desktop.css`
15. `Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs`

### Wave 2 — Lane 3 (`Codex` · `8` tệp — mở sau khi Wave 1 tích hợp)
16. `Tools/AgentHarness/src/controllers/frontend_distribution.mjs`
17. `Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs`
18. `Tools/AgentHarness/src/core/project_file_reader.mjs` *(tạo mới)*
19. `Tools/AgentHarness/src/core/cli_activity_parser.mjs` *(tạo mới)*
20. `Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs` *(cập nhật `stream-json` cho chat)*
21. `Tools/AgentHarness/src/models/orchestration/chat_stream_runner.mjs`
22. `Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs` *(nối `cli_activity_parser`, chỉ dẫn CLI, handler `file-content` & `rotation-policy`)*
23. `Tools/AgentHarness/test/test_live_chat_and_file_difference_endpoints.mjs`

### Wave 2 — Lane 4 (`Antigravity` · `11` tệp — mở sau khi Wave 1 tích hợp, song song Lane 3)
24. `Tools/AgentHarness/frontend/src/contracts/chat_events.ts`
25. `Tools/AgentHarness/frontend/src/contracts/account_usage.ts`
26. `Tools/AgentHarness/frontend/src/chat/chat_reducer.ts`
27. `Tools/AgentHarness/frontend/src/chat/chat_session.tsx`
28. `Tools/AgentHarness/frontend/src/chat/execution_timeline.tsx`
29. `Tools/AgentHarness/frontend/src/panels/accounts_and_usage.tsx`
30. `Tools/AgentHarness/frontend/src/application/control_center.tsx`
31. `Tools/AgentHarness/frontend/src/application/desktop_workspace.tsx`
32. `Tools/AgentHarness/frontend/src/styles/desktop.css` *(bổ sung style pulse/switch/stale nếu cần)*
33. `Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs`
34. `Tools/AgentHarness/test/test_phase3_mobile_and_approval_banner_playwright.mjs`

*(Lưu ý hậu tích hợp Wave 2: Orchestrator/Maintainer chạy `npm run build:frontend` cập nhật `Tools/AgentHarness/frontend/dist/` và `node Tools/AIControlPlane/build_architecture_graph.mjs` cập nhật `docs/architecture/*.json` trước Pre-CTO Sync Gate; tuyệt đối không cài gói npm mới vào Portable.)*

---

## Recommended model/effort per milestone (Delegation Briefs — Cân bằng 50/50 Codex & Antigravity)

| Vai / Mốc | Provider / Model / Effort đề xuất | Độ khó | Nhiệm vụ, ranh giới ghi & nguồn hạn mức |
|---|---|---|---|
| **Orchestrator** (`M0–M3`) | **Antigravity** (`Gemini 4 Neon High/XHigh`) — phiên giữ khóa chính | Cao | Giữ khóa `docs/STATUS.md`, đo live usage/capability trước mỗi lượt dispatch (`CPG-02`), điều phối 2 sóng song song, chạy mọi lệnh Playwright Microsoft Edge / Clean-Room / Real User Journey ngoài sandbox trên host Windows, tổng hợp biên bản tích hợp. |
| **Researcher Gate 7** (`M0`) | **Codex** (`GPT-6.2 Astra High`, chỉ đọc) | Trung bình | Rà độc lập bản Plan nháp, kiểm tra đối chiếu `planSha256`, 31 đường dẫn (29 tệp duy nhất), xung đột `A31 ↔ A18`, bảo mật `/viewer` và `stream-json` của `agy 1.5.24`. |
| **Executor Lane 1** (`M1 · Wave 1`) | **Codex** (`GPT-6.2 Sol XHigh`) — nhánh ảo `lane1-per-provider-rotation-and-agy-usage` | Cao | Triển khai 8 tệp Backend Rotation + Per-Provider Priority + `harness_supervisor.mjs` Watchdog + Antigravity WSL2 Usage Optimization; nộp RED→GREEN. |
| **Executor Lane 2** (`M1 · Wave 1`, song song Lane 1) | **Antigravity** (`Gemini 4 Neon High`) — nhánh ảo `lane2-chat-markdown-collapse-and-viewer-ui` | Cao | Triển khai 8 tệp Frontend Markdown AST + Antigravity Palette + Dual Collapse + `/viewer` Page; nộp `tsc --noEmit` + `test_phase3_desktop_contracts.mjs` RED→GREEN. |
| **QA độc lập Wave 1** (`M1`) | **Lane 1:** Antigravity (`Gemini 4 Neon High`, chỉ đọc) · **Lane 2:** Codex (`GPT-6.2 Astra High`, chỉ đọc) | Cao | Kiểm định chéo khác hãng trên đúng revision ứng viên; giữ Frozen Finding Set và Escalation Cap = 2. |
| **Executor Lane 3** (`M2 · Wave 2`) | **Codex** (`GPT-6.2 Sol XHigh`) — nhánh ảo `lane3-live-cli-activity-stream-and-file-viewer-api` | Cao | Triển khai 8 tệp Backend `/viewer` File Reader API + CLI `stream-json`/JSONL Activity Parser + Multi-Provider `PAUSED_QUOTA` Checkpoint Resume + CLI-Concise Hint + HTTP Rotation Route; kiểm thực nghiệm `agy --output-format stream-json`; nộp RED→GREEN. |
| **Executor Lane 4** (`M2 · Wave 2`, song song Lane 3) | **Antigravity** (`Gemini 4 Neon High`) — nhánh ảo `lane4-live-timeline-accounts-ux-and-e2e` | Cao | Triển khai 11 tệp Frontend Integration (Live Timeline + Timer + Owner Collapse + `/viewer` Auth Handshake + Per-Provider Priority UI + 1 Opt-in Switch + Antigravity Stale Quota & Loading Progress + Playwright tests); không tự chạy Edge trong sandbox (Orchestrator chạy Playwright ngoài sandbox). |
| **QA độc lập Wave 2** (`M2`) | **Lane 3:** Antigravity (`Gemini 4 Neon High`, chỉ đọc) · **Lane 4:** Codex (`GPT-6.2 Astra High`, chỉ đọc) | Cao | Kiểm định chéo khác hãng trên từng ứng viên + đối chiếu bằng chứng host Playwright/Clean-Room/Real User Journey thật. |
| **Maintainer** (`M3`) | **Codex** (`GPT-6.2 Sol High`) hoặc script tất định do Orchestrator chạy | Thấp | Build `frontend/dist/`, chạy `build_architecture_graph.mjs` (`--check` = `exit 0`), `scan_javascript_rules.mjs` (`0` blocker / `0` BR-026 mới), `scan_secrets.mjs` (`0/0`), hoàn tất Pre-CTO Sync Gate. |
| **CTO độc lập S5** (`M3`) | **Miền Codex (`Lane 1 + 3`):** Antigravity (`Gemini 4 Neon XHigh`, phiên sạch) · **Miền Antigravity (`Lane 2 + 4`):** Codex (`GPT-6.2 Sol XHigh`, phiên sạch, khác model với QA `Astra`) | Cao | Đúng 1 lượt review cuối chấm đủ G1–G10 trên cùng `candidateRevision` sau khi có `QA_PASS` + Pre-CTO Sync Gate + bằng chứng `REAL_RUNTIME` đầy đủ. |
| **Owner** (`M3`) | Tài khoản thật của Owner | — | Nghiệm thu trực quan `AC-UXR-09` theo Hướng dẫn nghiệm thu Markdown xuất kèm. |

- **Tỷ lệ phân bổ thực tế:** Executor **2 lane Codex / 2 lane Antigravity (50/50)**; QA **2 lane Antigravity / 2 lane Codex (50/50)**; CTO **1 miền Antigravity / 1 miền Codex (50/50)** — bảo đảm cân bằng hạn mức giữa cả 2 hãng và thỏa mãn 100% tính độc lập `author != qa != cto` (`OL-2026-12-03-A14`).

---

## Gate 7 — Independent Plan Scan

- **Gate 7 R1 (`codex:gpt-6.2-astra-high`, phiên `01a241b7-68e9-75a2-bbb2-167793709913`, chỉ đọc):** Báo cáo lưu tại [gate7-r1.md](../research/chat-ux-streaming-viewer-and-provider-rotation/gate7-r1.md) (`planSha256: f48ed52e...`) trả `GATE7_BLOCK` với 3 nhóm điểm chặn (`R-01` mốc checkpoint + `harness_supervisor.mjs` + ranh giới Portable, `R-02` tách công tắc auto-dispatch khỏi registry cũ + tái kiểm sau jitter + bảo mật CSP/nonce/TOCTOU `/viewer` + giới hạn độ sâu Markdown, `R-03` ánh xạ mã thoát `77`/`78` WSL2 + chọn fallback `text` trước spawn + đếm văn bản trợ lý chống stream rỗng).
- **Gate 7 R2 (`01a241b7-68e9-75a2-bbb2-167793709913`, chỉ đọc):** Báo cáo lưu tại [gate7-r2.md](../research/chat-ux-streaming-viewer-and-provider-rotation/gate7-r2.md) xác nhận toàn bộ các điểm kỹ thuật `R-01`, `R-02` và `R-03` đã đóng, chỉ yêu cầu đồng bộ số tệp Lane 1 (`7` → `8`) và chốt rõ hàm động `isSameProviderAutomaticRotationEnabled()` hòa giải công tắc Owner với `m32.allowSameProviderAutomaticRotation` — cả 2 đã cập nhật xong ngay trước khi mở Grant Wave 1.
- Lệnh xác minh bao phủ nghiệp vụ bắt buộc trước khi cấp Grant:
  ```text
  node Tools/AIControlPlane/build_architecture_graph.mjs --verify-plan docs/plans/2026-12-04-plan-chat-ux-streaming-viewer-and-provider-rotation.md
  ```
- Kỳ vọng: `exit 0`, `verified: true`, `businessGraphSha256` khớp `5b04082739788267fa54fe38c0fd3ca6c8daebaee0a24e80f5d1f39d06bb5f4c`, `29` covered REQs (`3` `MODIFY` gắn `OL-2026-12-04-A18`, `26` `PRESERVED_UNCHANGED` có `baselineRef: HEAD:eb4da0a` & `regressionCommand`).

```json plan-coverage
{
  "businessGraphSha256": "5b04082739788267fa54fe38c0fd3ca6c8daebaee0a24e80f5d1f39d06bb5f4c",
  "plannedFiles": [
    "Tools/AgentHarness/src/core/provider_compliance_gate.mjs",
    "Tools/AgentHarness/src/core/usage_probes.mjs",
    "Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs",
    "Tools/AgentHarness/src/core/harness_supervisor.mjs",
    "Tools/AgentHarness/src/core/project_file_reader.mjs",
    "Tools/AgentHarness/src/core/cli_activity_parser.mjs",
    "Tools/AgentHarness/src/controllers/frontend_distribution.mjs",
    "Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs",
    "Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs",
    "Tools/AgentHarness/src/models/orchestration/chat_stream_runner.mjs",
    "Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs",
    "Tools/AgentHarness/frontend/src/main.tsx",
    "Tools/AgentHarness/frontend/src/contracts/chat_events.ts",
    "Tools/AgentHarness/frontend/src/contracts/account_usage.ts",
    "Tools/AgentHarness/frontend/src/chat/markdown_renderer.tsx",
    "Tools/AgentHarness/frontend/src/chat/collapsible_message.tsx",
    "Tools/AgentHarness/frontend/src/chat/orchestrator_response.tsx",
    "Tools/AgentHarness/frontend/src/chat/chat_reducer.ts",
    "Tools/AgentHarness/frontend/src/chat/chat_session.tsx",
    "Tools/AgentHarness/frontend/src/chat/execution_timeline.tsx",
    "Tools/AgentHarness/frontend/src/viewer/file_viewer_page.tsx",
    "Tools/AgentHarness/frontend/src/panels/accounts_and_usage.tsx",
    "Tools/AgentHarness/frontend/src/application/control_center.tsx",
    "Tools/AgentHarness/frontend/src/application/desktop_workspace.tsx",
    "Tools/AgentHarness/frontend/src/styles/theme.css",
    "Tools/AgentHarness/frontend/src/styles/desktop.css",
    "Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs",
    "Tools/AgentHarness/test/test_phase2_usage_parser_and_watchdog.mjs",
    "Tools/AgentHarness/test/test_live_chat_and_file_difference_endpoints.mjs",
    "Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs",
    "Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs",
    "Tools/AgentHarness/test/test_phase3_mobile_and_approval_banner_playwright.mjs"
  ],
  "requirements": [
    { "reqId": "REQ-ARCH-01", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node Tools/AIControlPlane/build_architecture_graph.mjs --check" },
    { "reqId": "REQ-CORE-CHAT", "disposition": "MODIFY", "acIds": ["AC-UXR-03", "AC-UXR-04", "AC-UXR-05", "AC-UXR-06"], "ownerOlId": "OL-2026-12-04-A18" },
    { "reqId": "REQ-GOV-01", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs" },
    { "reqId": "REQ-GOV-02", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs" },
    { "reqId": "REQ-GOV-03", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase2_usage_parser_and_watchdog.mjs" },
    { "reqId": "REQ-GOV-04", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase2_architecture_graph.mjs" },
    { "reqId": "REQ-GOV-05", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_governance_business_graph_and_verify_plan.mjs" },
    { "reqId": "REQ-GOV-06", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs" },
    { "reqId": "REQ-GOV-07", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs" },
    { "reqId": "REQ-GOV-08", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1b_sqlite_performance_portable.mjs" },
    { "reqId": "REQ-GOV-09", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1b_sqlite_performance_portable.mjs" },
    { "reqId": "REQ-GOV-10", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs" },
    { "reqId": "REQ-HIST-JSCC-BR026", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node Tools/AIControlPlane/scan_javascript_rules.mjs" },
    { "reqId": "REQ-HIST-M2", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs" },
    { "reqId": "REQ-HIST-M3-FOUNDATION", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_foundation.mjs" },
    { "reqId": "REQ-HIST-M3-UX", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_user_experience_endpoints.mjs" },
    { "reqId": "REQ-HIST-MERGE-RULES", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs" },
    { "reqId": "REQ-HIST-MVC-R0R4", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_browser_interface.mjs" },
    { "reqId": "REQ-HIST-X29A", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs" },
    { "reqId": "REQ-LEARN-PROACTIVE", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase2_architecture_graph.mjs" },
    { "reqId": "REQ-M4-12", "disposition": "MODIFY", "acIds": ["AC-UXR-02", "AC-UXR-07"], "ownerOlId": "OL-2026-12-04-A18" },
    { "reqId": "REQ-M4-14", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_dynamic_model_entitlement_and_dispatch.mjs" },
    { "reqId": "REQ-M4-18", "disposition": "MODIFY", "acIds": ["AC-UXR-01", "AC-UXR-02", "AC-UXR-08", "AC-UXR-09"], "ownerOlId": "OL-2026-12-04-A18" },
    { "reqId": "REQ-QA-01", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs" },
    { "reqId": "REQ-QA-02", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs" },
    { "reqId": "REQ-REL-01", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node Tools/AgentHarness/scripts/clean_room_smoke_test.mjs" },
    { "reqId": "REQ-REMOTE-V29", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs" },
    { "reqId": "REQ-UNITY-READY", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_governance_business_graph_and_verify_plan.mjs" },
    { "reqId": "REQ-WSL-LIFE", "disposition": "PRESERVED_UNCHANGED", "baselineRef": "HEAD:eb4da0a", "regressionCommand": "node --test Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs" }
  ]
}
```
