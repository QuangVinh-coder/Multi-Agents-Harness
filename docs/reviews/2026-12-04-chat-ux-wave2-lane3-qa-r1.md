<!-- actor: antigravity:gemini-4-neon-high-qa; subagent: f652a147-71fd-4850-b56e-32c58717826a; read_only: true; lane3Revision: 9996a0cbf337c08faf4d0fca7c238beb7c2c20a9c9d54cf4f6e0b5757dd1676a -->
# Báo cáo QA Độc lập Vòng 1 (`R1`) — Wave 2 · Lane 3 (`lane3-live-cli-activity-stream-and-file-viewer-api`)

- **Ticket:** `chat-ux-streaming-viewer-and-provider-rotation`
- **QA Actor:** `antigravity:gemini-4-neon-high-qa` (khác hãng với `codex:gpt-6.2-sol-xhigh-executor`, 100% chỉ đọc)
- **Threat Tier:** `TIER_C`
- **Candidate Revision (`lane3Revision`):** `9996a0cbf337c08faf4d0fca7c238beb7c2c20a9c9d54cf4f6e0b5757dd1676a` (khớp 8/8 SHA-256 trên cây làm việc và nhánh ảo; `62/62` test PASS; `0` blocker JSCC; `0/0` secret)

## Frozen Finding Set (`R1`)

1. **`F-01` (`Required · TIER_C · OPEN`):** `project_file_reader.mjs:10` — Regex denylist `\.env(?:\..*)?` và `.*\.(?:...|db|db-wal|db-shm)` bỏ lọt `.envrc`, `.env_local`, `.env-prod`, `.env2`, `*.db-journal`, `*.db3`, `*.db.bak` (`200 OK` thay vì `403 ERR_FILE_VIEW_FORBIDDEN`). Đồng bộ luôn `\.env\S*` trong `cli_activity_parser.mjs:15`.
2. **`F-02` (`Required · OPEN`):** `orchestration_runtime.mjs:3515-3555, 5467-5499` — `scheduleChatUsageWait` không ghi `next_check_at_utc = resumeAtUtc` vào `chat_usage_waits` khi `PAUSED_QUOTA` rơi vào Watchdog wait, và `readChatHistoryWait` bỏ quên `WATCHDOG_WAIT` cho `PAUSED_QUOTA` (nên dùng `run.profile_reference ?? wait.requested_profile_id`).
3. **`F-03` (`Required · TIER_C · OPEN`):** `orchestration_runtime.mjs:3482-3488` — `viewProjectFile` ưu tiên `session.orchestrator_project_id` trước `activeRoot`, chặn `403` chính dự án đang mở B khi phiên có Company `ACTIVE` ở dự án A.

## Advisory
- **`ADV-01` (`orchestration_runtime.mjs:3960-3965, 5644-5677`):** Không phát `chat-activity-reference` vào vòng đệm SSE dùng chung của `/api/events/stream`; ghi trực tiếp replay `chat-activity` vào response khi attach `/api/chat/events`.

VERDICT: QA_FAIL
