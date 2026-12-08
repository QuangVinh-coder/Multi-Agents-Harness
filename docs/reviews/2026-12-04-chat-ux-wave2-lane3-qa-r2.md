<!-- actor: antigravity:gemini-4-neon-high-qa; subagent: 5ab63f68-b12d-4e09-8f8b-ed34c6dccc88; read_only: true; lane3Revision: e51726eb8dbf785d2494c21efa14d14a9c6cc9e4cc0a1490299ee7d08f014a5b -->
# Báo cáo QA Độc lập Vòng 2 (`R2`) — Wave 2 · Lane 3 (`lane3-live-cli-activity-stream-and-file-viewer-api`)

- **Ticket:** `chat-ux-streaming-viewer-and-provider-rotation`
- **QA Actor:** `antigravity:gemini-4-neon-high-qa` (phiên sạch `5ab63f68...`, 100% chỉ đọc, khác hãng với `codex:gpt-6.2-sol-xhigh-executor`)
- **Threat Tier:** `TIER_C`
- **Candidate Revision (`lane3Revision`):** `e51726eb8dbf785d2494c21efa14d14a9c6cc9e4cc0a1490299ee7d08f014a5b` (**KHỚP 8/8 SHA-256** cây làm việc ↔ nhánh ảo)

## Frozen Finding Set R1 (`F-01..F-03` & `ADV-01`)

| Mã | Mức độ | Trạng thái R2 | Bằng chứng R2 |
|---|---|---|---|
| `F-01` | `Required · TIER_C` | **`CLOSED`** | `project_file_reader.mjs:10` chặn trọn `\.env.*` & `.*\.db[^/]*`; `cli_activity_parser.mjs:15` đồng bộ `\.env\S*`. Đối kháng HTTP thật: `34/34` đường dẫn bí mật trả `403 ERR_FILE_VIEW_FORBIDDEN` (`0` byte rò), `4/4` tệp hợp lệ `200 OK`, `11/11` ca parser ẩn sạch. |
| `F-02` | `Required` | **`CLOSED`** | `scheduleChatUsageWait` lưu `next_check_at_utc = resumeAtUtc` vào SQLite cho cả `WAITING`/`MID_RUN_PAUSED`; `readChatHistoryWait` khôi phục `WATCHDOG_WAIT` cho cả `PAUSED_QUOTA` với `run.profile_reference \|\| wait.requested_profile_id` bền vững qua restart server thật. |
| `F-03` | `Required · TIER_C` | **`CLOSED`** | `viewProjectFile` cho phép `activeProjectIdentifier` và dự án Company `ACTIVE`/`HIBERNATED_WAITING_RESET` của phiên, chặn cứng `403` mọi dự án chưa mở và tách biệt hoàn toàn giữa hai phiên Owner. |
| `ADV-01` | `Advisory` | **`CLOSED`** | `0` dấu vết `chat-activity-reference`; replay trực tiếp 24 bước trên `chatActivityConnections`, `0` slot tiêu tốn trên `/api/events/stream`, `Last-Event-ID` giữ thứ tự tăng chặt, thu hồi tức thì khi logout. |

## Bằng chứng kiểm thử độc lập R2
- `63/63` PASS (`test_live_chat_and_file_difference_endpoints.mjs` `34/34`, `test_phase3_chat_message_deltas.mjs` `7/7`, `test_user_experience_endpoints.mjs` `18/18`, `test_phase3_frontend_distribution.mjs` `4/4`) + `54/54` PASS (`test_phase3_stage32_multi_account_watchdog_and_hardening.mjs`) + `4/4` nhóm đối kháng in-memory PASS.
- `scan_javascript_rules.mjs`: `131` tệp · **`0` blocker** · `0` BR-026 mới; `scan_secrets.mjs`: `487` tệp · **`0/0`**.

VERDICT: QA_PASS
