# QA Vòng 2 · LB-S4 · `TIER_A` (`TASK-2026-1127-HARNESS-M3-3-UX-LB`)

- **Ticket:** `TASK-2026-1127-HARNESS-M3-3-UX-LB`
- **Candidate Revision v3:** `a2aca0a2f0d7cab1171e740579ba0e0fcd00be5c8a413255769ab2aa2bf753f2`
- **Tester:** `lb-s4-tester-r2` (`Codex gpt-6.2-sol high`, `--read-only`, `thread: 01a21dd4-9958-71a3-aeb7-63912318cff8`)
- **Kết quả:** **3/3 CLOSED** · **`QA_VERDICT: QA_PASS`**

| Finding | Trạng thái | Bằng chứng đối chiếu |
|---|---|---|
| F-01 | CLOSED | `connectProject()` tính SHA-256 thuần JS khi `crypto.subtle === undefined`; `Ca 20b.6` gọi `Page.enable`, xác nhận SSE `Live` với đúng `projectId` và cập nhật `document.title` khi worker kết thúc (`app.js:1056`, `test-m3-3-ui-cdp.mjs:761`) |
| F-02 | CLOSED | Cả steering và Standby đều lưu lượt tiếp theo theo `taskId`; sau `Page.reload`, mở lại lịch sử khớp đúng nội dung & thứ tự từng lượt (`app.js:943`, `test-m3-3-ui-cdp.mjs:1171`) |
| F-03 | CLOSED | `Ca 20b.6` xác nhận Copy đúng `preferredUrl`, nhập bàn phím tạo `DRAFT` không lỗi khi thiếu Web Speech API, và từng cửa sổ quota `null` có `0` `<progress>` & không hiện `%` (`test-m3-3-ui-cdp.mjs:914`) |

## Bằng chứng Host Shell trên đúng revision `a2aca0a2f0d7cab1171e740579ba0e0fcd00be5c8a413255769ab2aa2bf753f2`
- `test/test-m3-3-ui-cdp.mjs`: **7/7 PASS** (`Ca 20b.1..20b.6`)
- `test/test-m3-3-ux-api.mjs`: **13/13 PASS**
- `test/test-m3-3-stacks.mjs`: **17/17 PASS**
- `test/test-m3-2-orchestration.mjs`: **30/30 PASS**
- `scripts/clean_room_smoke_test.mjs`: **100% PASS** (`packageSha256: ff3c4116c2d3dbb34df9fb9368f735b471741e0ca0e8b8dd4cb775b39e4ea35d`)
- `test/test-harness-e2e.mjs`: **15/16 PASS** (`Ca 13` chờ xác minh lại 16/16 trên Main sau mốc reset quota 5h của Codex lúc `2026-11-27T16:32:36Z` = `23:32:36 +07:00`)

`QA_VERDICT: QA_PASS`
