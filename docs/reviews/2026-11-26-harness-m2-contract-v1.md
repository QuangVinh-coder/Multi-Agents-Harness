# HARNESS-API-CONTRACT-v1.2 (Mở rộng cho `Plan fix 1` + Chặng M2.1 & M2.2 theo `OL-2026-11-26-A12`, `A13`)

**Đặc tả hợp đồng kỹ thuật cho `TASK-2026-1126-HARNESS-M2` (`M2.1` & `M2.2`).** Mở rộng trên nền `HARNESS-API-CONTRACT-v1` (do Tech Lead `Codex gpt-6.2-sol xhigh` thiết lập tại phiên `01a21544-bcd7-7f80-8466-444cd1b5581f`), đồng bộ đầy đủ với `Plan fix 1` (`OL-2026-11-26-A12`), các finding `G5, G7, G9` của CTO (`Codex gpt-6.2-astra medium`) và 5 nhóm tính năng nâng cấp mới của `Plan fix 2` (`OL-2026-11-26-A13`).

---

## 1. Lược đồ `node:sqlite` (WAL) & Quy tắc Tự động Migration (`G9`)

Mở DB với `PRAGMA journal_mode = WAL`, `PRAGMA busy_timeout = 5000`, `PRAGMA synchronous = NORMAL` và `PRAGMA foreign_keys = ON`.
- **Tự động Migration cho DB cũ (`migrateHarnessSchema(db)` — bắt buộc ở M2.1 theo `G9`)**:
  - Ngay sau `db.exec(SCHEMA)` trong transaction khởi tạo của `openHarnessDb()`, kiểm tra `PRAGMA table_info(tasks)` và `PRAGMA table_info(lanes)`:
    - Nếu bảng `tasks` chưa có cột `project_context_json` $\rightarrow$ chạy `ALTER TABLE tasks ADD COLUMN project_context_json TEXT`.
    - Nếu bảng `tasks` chưa có cột `draft_metadata_json` $\rightarrow$ chạy `ALTER TABLE tasks ADD COLUMN draft_metadata_json TEXT`.
    - Nếu bảng `lanes` chưa có cột `project_context_json` $\rightarrow$ chạy `ALTER TABLE lanes ADD COLUMN project_context_json TEXT`.
    - Nếu bảng `lanes` chưa có cột `circuit_breaker_json` $\rightarrow$ chạy `ALTER TABLE lanes ADD COLUMN circuit_breaker_json TEXT`.
- **Khi shutdown**: Dừng nhận kết nối HTTP mới, chạy `PRAGMA wal_checkpoint(TRUNCATE)` rồi gọi `db.close()` để giải phóng hoàn toàn các tệp `-wal` và `-shm` trên Windows.

| Bảng | Khóa và trường chính | Chặng |
|---|---|---|
| `sessions` | `token` PK, `username`, `role`, `active_workspace`, `active_slot_id`, `created_at` | M2 |
| `projects` | `project_path` PK, `project_name`, `has_agents_md`, `has_claude_md`, `rules_json`, `skills_json`, `is_active`, `auto_loaded_at` | M2.1 (`Plan fix 1`) |
| `tasks` | `task_id` PK, `client_request_id` UNIQUE, `payload_sha256`, `title`, `prompt`, `task_type`, `status` (`DRAFT` \| `CREATED` \| `GRANT_APPROVED` \| `INTEGRATED`), `recommended_slots_json`, `required_cto_domains_json`, `project_context_json`, `draft_metadata_json`, `created_at` | M2 + M2.1 + M2.2 |
| `assignment_grants` | `grant_id` PK, `task_id` FK, `owner_approval_ol_id`, `slots_json`, `approved_at` | M2 |
| `lanes` | `lane_id` PK, `task_id` FK, `role`, `model`, `effort`, `worker_count`, `active_slot_id`, `author_lineage_json`, `candidate_revision`, `diff_summary`, `status`, `continuation_bundle_json`, `integrated_receipt_json`, `project_context_json`, `circuit_breaker_json`, `updated_at` | M2 + M2.1 |
| `messages` | `msg_id` PK, `task_id` FK, `lane_id`, `reply_to`, `msg_type`, `from_actor`, `to_actor`, `candidate_revision`, `body`, `data_payload_json`, `created_at` | M2 |
| `verdicts` | `verdict_id` PK, `task_id` FK, `lane_id` FK, `role`, `domain`, `actor_id`, `candidate_revision`, `decision`, `status` (`VALID` \| `REVOKED_BY_DIFF`), `created_at` | M2 |
| `account_pool` | `slot_id` PK, `provider`, `workspace_type`, `label`, `models_desc`, `used_pct`, `status`, `reset_at` | M2 |
| `audit_events` | `event_id` PK, `action`, `actor_id`, `target_id`, `outcome`, `details_json`, `created_at` | M2 |
| `timeline_events` | `step_id` PK, `task_id` FK, `lane_id`, `step_index`, `role`, `actor_id`, `model`, `effort`, `duration_ms`, `tokens_used`, `tools_called_json`, `event_marker` (`NORMAL` \| `QA_FAIL` \| `BLOCKER` \| `429_FAILOVER` \| `CTO_APPROVE`), `candidate_revision`, `source_ref`, `created_at` | **M2.1 (`#2`)** |
| `shadow_diffs` | `shadow_id` PK, `task_id` FK, `candidate_revision`, `stage` (`GATE_7` \| `CTO`), `gemini_actor_id`, `codex_actor_id`, `consensus_items_json`, `conflict_items_json`, `status` (`PENDING_OWNER` \| `ADJUDICATED_BY_OWNER`), `owner_adjudication_json`, `created_at`, `updated_at` | **M2.1 (`#4`)** |
| `remote_approvals` | `approval_id` PK, `idempotency_key` UNIQUE, `target_type` (`GRANT` \| `PLAN` \| `CTO_VERDICT` \| `SHADOW_DIFF`), `target_id`, `owner_approval_ol_id`, `decision`, `source_device`, `created_at` | **M2.2 (`#1`)** |

---

## 2. Hợp đồng REST API Mở rộng (M2 + M2.1 + M2.2)

Mọi route yêu cầu `Host` thuộc loopback (`127.0.0.1` hoặc `localhost`) và Bearer token hợp lệ (trừ `POST /api/auth/login` và tài nguyên tĩnh `/`, `/index.html`, `/app.js`). Không lưu mật khẩu mặc định dạng literal trong chữ ký hàm `createHarnessEngine` (`G7`).

### 2.1. Các Route Nền M2 & `Plan fix 1` (Hoàn tất tại Chặng M2.1)

| Không gian | Route | Đầu vào → Kết quả & Bất biến hợp đồng |
|---|---|---|
| Phiên | `POST /api/auth/login` | `{username, password, workspaceType?}` → `200 {token, session, activeWorkspace, activeSlotId}` |
| Phiên | `POST /api/auth/logout` | Thu hồi token khỏi bảng `sessions` → `200 {ok: true}` |
| Dự án & Rules/Skills | `GET /api/project/rules-and-skills` | Trả về dự án đang mở cùng `hasAgentsMd`, `hasClaudeMd`, `rulesCount` (29), `skillsCount` (14), `rules`, `skills` |
| Dự án & Rules/Skills | `POST /api/projects/open` | `{projectPath}` → Quét thật thư mục dự án trên đĩa, lưu vào bảng `projects` với `is_active = 1`, trả `200 {project, activeProject}` (`EC-M2-09`) |
| Ticket & Lane | `POST /api/tasks` | `{clientRequestId, title, prompt, taskType}` → `201 {task, deduplicated: false}` (hoặc `200` khi trùng payload, `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH` khi lệch payload). Tự động đính kèm `projectContext` của dự án đang mở vào `task.projectContext`. |
| Ticket & Lane | `POST /api/grants/approve` | `{taskId, ownerApprovalOlId, slots, nowIso?, ownerCarbonApprovalOlId?, autoFallbackSunset?}` → Kiểm tra Hard Pins, Argon Sunset Watchdog `30/11/2026`, Carbon Lock và chặn nếu `task.status === 'DRAFT'` (`409 ERR_VOICE_TICKET_STILL_DRAFT`). |
| Ticket & Lane | `POST /api/lanes/dispatch` | `{taskId, laneId, role, model, effort, workerCount, diffSummary, circuitBreakerPolicy?, safeRemainingThresholdPct?}` → Truyền `projectContext` (kèm `systemInstructionBrief`) xuống `lane.projectContext` (`G5`), kiểm tra **Budget Circuit-Breaker (`<15%`)** (`EC-M2-12`), trả `201 {lane, circuitBreaker}`. |
| Ticket & Lane | `POST /api/lanes/mutate-diff` | `{laneId, newDiffSummary, actorSlotId}` → Đổi `candidateRevision`, thu hồi mọi chữ ký `QA_PASS`/`CTO_APPROVE` cũ trên lane đó thành `REVOKED_BY_DIFF`. |
| Hộp thư & Verdict | `POST /api/mailbox/send` | `{taskId, laneId?, replyTo?, msgType, fromActor, toActor, candidateRevision?, body, dataPayload?}` → Bảo toàn số `0` khác `null` (`EC-M2-04`). |
| Hộp thư & Verdict | `POST /api/verdicts` | `{laneId, role, domain, actorId, candidateRevision, decision}` → Chặn mọi `actorId` thuộc `authorLineage` (`403 ERR_SELF_APPROVAL_FORBIDDEN`), bắt buộc có `QA_PASS` trước `CTO_APPROVE`. |
| Tích hợp | `POST /api/lanes/integrate` | `{laneId, expectedRevision}` → Kiểm đủ `QA_PASS` và mọi miền `CTO_APPROVE` trên đúng `expectedRevision`, sinh `integratedReceipt`. |
| Usage & Live Probe | `GET /api/usage` | Trả snapshot Usage; khi không giả lập offline, `antigravity.sourceStatus = "LIVE_MODELS_ONLY"` và `antigravity.models[].usedPct = null` (trung thực theo `AC-12`, `G5`), trong khi `codex.workspaces` khử trùng lặp theo slot (`deduplicatedByAccountSlot: true`). |
| Usage & Live Probe | `GET /api/live/codex` | Gọi `probeCodexAppServerLive()` tới `codex.exe app-server` (`account/read` & `account/rateLimits/read`) trả phần trăm thật cửa sổ 5 giờ & 7 ngày (`EC-M2-10`). |
| Usage & Live Probe | `GET /api/live/agy-models` | Gọi `probeAgyModelsLive()` tới `agy.exe models` trả danh sách 14 model Gemini 4 thật trên máy (`EC-M2-10`). |

### 2.2. Các Route Mở Rộng Chặng M2.1 (`#2 Replay Timeline`, `#3 Budget Circuit-Breaker`, `#4 A-B Shadow Diff`)

| Tính năng | Route | Đầu vào → Kết quả & Bất biến hợp đồng |
|---|---|---|
| `#2 Replay & Usage Timeline Debugger` | `POST /api/timeline/ingest` | `{taskId, laneId?, steps?: [...], transcriptJsonl?, transcriptPath?, receipts?: [...]}` → Nếu truyền `transcriptPath`, kiểm tra chống path traversal nằm trong thư mục được phép (`403 ERR_PATH_OUTSIDE_ALLOWED_ROOT`); phân tích log `transcript.jsonl` (bỏ qua dòng cắt cụt kèm `skippedMalformedLines`) + biên nhận `company-*` và lưu vào bảng `timeline_events` với khóa chống trùng `UNIQUE(task_id, candidate_revision, step_index)` (`ON CONFLICT DO UPDATE`) để nạp lại idempotent không nhân đôi `tokens_used` hay `duration_ms`. Trả `201 {taskId, ingestedCount, skippedMalformedLines, timeline, runComparison}` (`EC-M2-11`, `R-04`). |
| `#2 Replay & Usage Timeline Debugger` | `GET /api/timeline` | `?taskId=<id>` → Trả về `{ok: true, taskId, steps, summary: {totalTokens, totalDurationMs, qaFailCount, blockerCount, failover429Count}, runComparison}` để dựng thanh thời gian trực quan và so sánh hiệu suất giữa các revision (`EC-M2-11`, `R-04`). |
| `#3 Budget Circuit-Breaker & Auto-Throttle` | `POST /api/usage/circuit-breaker` | `{taskId?, role, model, effort, slotId?, safeRemainingThresholdPct = 15, policy = 'AUTO_ROTATE_OR_THROTTLE'}` (validate `safeRemainingThresholdPct` trong `1..95`; tích hợp trực tiếp trong `POST /api/lanes/dispatch`) → Tính `effectiveRemainingPct = Math.min(remaining5h, remaining7d)` (hoặc `100 - slot.usedPct`):<br>0. Nếu `usedPct === null` hoặc `liveVerified === false` (`Antigravity LIVE_MODELS_ONLY`): trả `action: 'SKIPPED_UNKNOWN_QUOTA'` kèm audit (`R-01`).<br>1. Nếu `effectiveRemainingPct >= safeRemainingThresholdPct` hoặc `effort === 'medium'`: cho chạy bình thường (`action: 'ALLOW'`).<br>2. Nếu `effectiveRemainingPct < safeRemainingThresholdPct` và `policy` cho phép xoay slot khi có slot dự phòng không ở `COOLDOWN_429` và còn `>= safeRemainingThresholdPct`: tự động xoay slot (`Business <-> Personal`), nối slot mới vào `author_lineage_json`, sinh `CONTINUATION_BUNDLE` sạch (`action: 'AUTO_ROTATED'`).<br>3. Nếu `policy === 'THROTTLE_EFFORT'`: chỉ hạ 1 bậc effort (`xhigh -> high` hoặc `high -> medium`) cho các vai **không bị Hard Pin** (`action: 'THROTTLED'`); với 3 **Hard Pins** (`EXECUTOR`, `RESEARCHER`, `COMMENTER`), **cấm hạ effort** và trả `429 ERR_CIRCUIT_BREAKER_TRIPPED` (`hardPinProtected: true`) nếu không còn slot dự phòng đủ quota (`EC-M2-12`, `R-01`). |
| `#4 A-B Shadow Diff Gate 7 / CTO` | `POST /api/reviews/shadow-diff` | `{taskId, candidateRevision, stage = 'CTO', geminiReview: {provider: 'gemini', actorId, candidateRevision, items: [{gateOrTopic, decision, severity, sourceLine, summary}]}, codexReview: {provider: 'codex', actorId, candidateRevision, items: [{gateOrTopic, decision, severity, sourceLine, summary}]}}` → Từ chối (`400`/`409`) nếu 2 luồng trùng provider/actorId hoặc lệch `candidateRevision`. Đối chiếu **outer-join** từng `gateOrTopic` và tách thành **2 cột**:<br>- Cột 1 (`consensusItems`): 2 bên đồng thuận 100% (`decision` và `severity` khớp).<br>- Cột 2 (`conflictItems`): 2 bên mâu thuẫn/bất đồng hoặc chỉ 1 bên phát hiện (bên kia ghi `OMITTED`, kèm `geminiView`, `codexView`, trích dẫn `sourceLine` và `severity`).<br>Lưu vào bảng `shadow_diffs`, trả `201 {shadowDiff}` (`EC-M2-13`, `R-05`). |
| `#4 A-B Shadow Diff Gate 7 / CTO` | `GET /api/reviews/shadow-diff` | `?taskId=<id>&candidateRevision=<rev>` → Trả về danh sách `shadowDiffs` của ticket/revision. |
| `#4 A-B Shadow Diff Gate 7 / CTO` | `POST /api/reviews/shadow-diff/adjudicate` | `{shadowId, ownerApprovalOlId, resolutions, notes?}` → Kiểm tra `ownerApprovalOlId` (`/^OL-\S+$/`), Owner chốt quyết định nhanh cho các mục ở Cột 2 (`conflictItems`), cập nhật `status = 'ADJUDICATED_BY_OWNER'` (tự động chuyển sang `'STALE_BY_DIFF'` nếu lane đổi `candidateRevision` sau đó) và ghi `audit_events` (`EC-M2-13`, `R-05`). |

### 2.3. Các Route Mở Rộng Chặng M2.2 (`#1 Remote Control Bridge agy remote-control + SmartKeepAwake`, `#5 Voice-to-Ticket Tiếng Việt`)

| Tính năng | Route | Đầu vào → Kết quả & Bất biến hợp đồng |
|---|---|---|
| `#1 Remote Control Bridge` | `GET /api/remote/status` | HTTP server giữ nguyên Loopback Guard `127.0.0.1` (`EC-M2-08`); gọi `agy.exe remote-control status` (`shell: false`, `windowsHide: true`, timeout `2500ms`) và đọc chỉ-đọc `keepAwakeStatePath` (tham số hóa để chạy sạch trong `clean_room_smoke_test.mjs`, mặc định trỏ `keepawake_state.json` của `SmartKeepAwake_Worker.ps1`). Trả `200 {hostName, daemonStatus, instanceName, keepAwake: {status, active, mode, remSec, busyNames, mechanism: 'SetThreadExecutionState', powerPlanModified: false}, pendingApprovalsCount}` (`EC-M2-14`, `R-02`). |
| `#1 Remote Control Bridge` | `GET /api/remote/pending-approvals` | Liệt kê toàn bộ mục đang chờ Owner duyệt từ xa: `draftVoiceTickets` (`status === 'DRAFT'`), `ungrantedTasks` (`status === 'CREATED'`), `pendingShadowDiffs` (`status === 'PENDING_OWNER'`), và `qaPassedLanesAwaitingCto`. |
| `#1 Remote Control Bridge` | `POST /api/remote/approve` | `{idempotencyKey, targetType: 'GRANT' \| 'PLAN' \| 'CTO_VERDICT' \| 'SHADOW_DIFF', targetId, expectedRevision?, ownerApprovalOlId, decision = 'APPROVE' \| 'REJECT', sourceDevice = 'phone-remote'}` → Kiểm tra `ownerApprovalOlId` (`/^OL-\S+$/`), trả `200 deduplicated: true` nếu trùng `idempotencyKey` + cùng payload, trả `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH` nếu trùng `idempotencyKey` nhưng khác payload, trả `409` nếu target đang ở `DRAFT` hoặc đã trôi `candidateRevision`, thực thi lệnh duyệt/từ chối và ghi `audit_events` (`EC-M2-14`, `R-02`). |
| `#5 Voice-to-Ticket Tiếng Việt` | `POST /api/tickets/voice-draft` | `{clientRequestId, transcriptText, audioMeta?: {durationSec, mimeType, sizeBytes}, locale = 'vi-VN', taskType?}` → Nếu gửi gói âm thanh không kèm `transcriptText` và chưa có STT CLI cục bộ thì trả `422 ERR_STT_TRANSCRIPT_REQUIRED`; nếu transcript rỗng trả `400 INVALID_VOICE_TRANSCRIPT`. Bộ chuẩn hóa `normalizeVietnameseVoiceToTicketDraft()` hỗ trợ tiếng Việt có dấu và không dấu, bóc tách thành 5 trường chuẩn công ty (`context`, `scope`, `constraints`, `verification`, `riskSignals`), tạo bản ghi trong bảng `tasks` với **`status = 'DRAFT'`**. Trả `201 {task, draftMetadata}` (`EC-M2-15`, `R-03`). |
| `#5 Voice-to-Ticket Tiếng Việt` | `POST /api/tickets/confirm-draft` | `{taskId, ownerApprovalOlId?, title?, prompt?, context?, scope?, constraints?, verification?}` → Nếu `task.status !== 'DRAFT'` trả `409 ERR_TASK_NOT_IN_DRAFT`; khi hợp lệ chuyển `task.status` từ `'DRAFT'` sang `'CREATED'` để sẵn sàng cấp `Assignment Grant` (`EC-M2-15`, `R-03`). |
| `#5 Voice-to-Ticket Tiếng Việt` | `POST /api/tickets/discard-draft` | `{taskId, reason?}` → Hủy bản nháp giọng nói đang ở `DRAFT`, chuyển `task.status` sang `'DISCARDED'` (`EC-M2-15`, `R-03`). |
