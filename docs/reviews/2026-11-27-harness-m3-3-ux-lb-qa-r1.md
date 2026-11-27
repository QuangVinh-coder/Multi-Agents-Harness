# QA Vòng 1 · LB-S4 · `TIER_A` (`TASK-2026-1127-HARNESS-M3-3-UX-LB`)

- **Ticket:** `TASK-2026-1127-HARNESS-M3-3-UX-LB`
- **Candidate Revision:** `fcec21f904ba8a90fb595d8f8d9e6d6e23c7a034344a431c811a0af7909b0d4c`
- **Tester:** `lb-s4-tester` (`Codex gpt-6.2-sol high`, `--read-only`, `thread: 01a21dc3-a7da-7971-aade-23c36ca14362`)
- **Verdict:** `QA_FAIL` (Frozen Finding Set `F-01..F-03`)

## Frozen Finding Set · Vòng 1
- **F-01 · Required · OPEN (`AC-UX-02/07`):** URL Remote HTTP qua Tailscale/LAN (`http://100.x.y.z:...`) không có `crypto.subtle` nên `connectProject()` thoát trước khi mở SSE → mất thông báo worker/xung đột trên điện thoại (`app.js:961, 1035`, `test-m3-3-ui-cdp.mjs:404, 832`).
- **F-02 · Required · OPEN (`AC-UX-07`):** Mở lại chat nhiều lượt sau khi reload trang chỉ dựng prompt gốc + trạng thái, thiếu các lượt tiếp theo (`app.js:710, 856, 888`, `test-m3-3-ui-cdp.mjs:1003`).
- **F-03 · Required · OPEN (`Ca 20b.6`):** Thiếu 3 assertion trong `Ca 20b.6`: Copy đúng URL, nhánh degrade khi thiếu Web Speech API, và xác nhận từng cửa sổ quota `null` không render thanh `<progress>` phần trăm (`test-m3-3-ui-cdp.mjs:802, 829, 887`).

`QA_VERDICT: QA_FAIL`
