<!-- actor: codex:gpt-6.2-astra-high-qa; session: 01a24232-c9ed-7a72-905e-6a5920e2901d; read_only: true; lane4Revision: 16112d05a463ae299b05bfd2d53bd527b8ff9582c64980c02b8f5a8c7b5ecbb3 -->
# QA Independent Review R1 — Wave 2 · Lane 4 (`lane4-live-timeline-accounts-ux-and-e2e`)

**Lane 4 chưa đạt QA vòng 1.** SHA-256 11/11 tệp khớp `16112d05a463ae299b05bfd2d53bd527b8ff9582c64980c02b8f5a8c7b5ecbb3` trên cả cây làm việc lẫn nhánh ảo. Phiên QA chỉ đọc, độc lập với `antigravity:gemini-4-neon-high-executor`.

## Frozen Finding Set · R1 (`F-01..F-06`)

1. **`F-01` (`TIER_C · OPEN`):** `accounts_and_usage.tsx:170, 312` — Race condition khi `GET /api/account-profiles/rotation-policy` lúc mở trang về sau `POST` bật công tắc ghi đè ngược `true → false`; đồng thời `POST` trả `{ ok: true }` thiếu `policy` hợp lệ vẫn báo đã lưu.
2. **`F-02` (`TIER_B · OPEN`):** `execution_timeline.tsx:68, 132` — `PAUSED_QUOTA` có `ROTATION_JITTER_COOLDOWN`/`WATCHDOG_WAIT` không hiển thị đếm ngược và dừng ticker (trong khi `orchestration_runtime.mjs:3579` phát jitter ở chính `PAUSED_QUOTA`); sau khi timeline rỗi 5 phút, lượt mới chưa có `startedAtUtc` lấy nhầm mốc `nowMilliseconds` cũ nên nhảy ngay `05:00`.
3. **`F-03` (`TIER_B · OPEN`):** `control_center.tsx:127`, `accounts_and_usage.tsx:244, 533` — Khi hồ sơ đã có số đo live trong bộ nhớ (`84%`) rồi chuyển sang `windows: { '5h': null, '7d': null }` + `quotaStale: true` + `staleWindows`, cả Sidebar lẫn Trang Tài khoản vẫn hiển thị như số đo live (`stale: false`) mà không hiện nhãn vàng `Số liệu cũ lúc HH:mm` ngay khi màn hình đang mở.
4. **`F-04` (`TIER_B · OPEN`):** `chat_events.ts:278, 302`, `chat_reducer.ts:102` — Guard SSE & history chấp nhận `nextCheckAtUtc` chuỗi ngày hỏng, history nhận `startedAtUtc` kiểu số; `activitiesByRunId[event.runId]` không kiểm `Object.hasOwn` gây lỗi nếu `runId` trùng thuộc tính `Object.prototype`.
5. **`F-05` (`TIER_B · OPEN`):** `test_phase3_desktop_playwright.mjs:893`, `test_phase3_mobile_and_approval_banner_playwright.mjs:191` — Thiếu bằng chứng restart sau reorder & bật Opt-in, Portable `404` trên `/viewer`, đo cuộn/clamp thu gọn, khẳng định nhãn bước `chat-activity` thực (`Đang đọc tệp kiểm thử…`), bấm thật `rescan-model-catalog` (`forceCatalogRescan: true`), chuyển live → stale không reload, ma trận viewport `1440×900` + `390×844` Dark/Light, và bằng chứng `REAL_RUNTIME` GUI → CLI thật (Codex & Antigravity WSL2).
6. **`F-06` (`TIER_B · OPEN`):** `test_phase3_desktop_playwright.mjs:945, 344`, `test_phase3_mobile_and_approval_banner_playwright.mjs:51` — Suite Desktop chưa gắn collector `console.error`, `pageerror`, HTTP `>= 400`, `requestfailed` trên trang chính và popup `/viewer`; bộ Mobile lọc quá rộng mọi `net::ERR_ABORTED`.

VERDICT: QA_FAIL
