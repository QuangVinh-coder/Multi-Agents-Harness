# QA R2 · LA-S4 · `TIER_C` (`TASK-2026-1127-HARNESS-M3-3-UX-LA`)

- **Ticket:** `TASK-2026-1127-HARNESS-M3-3-UX-LA`
- **Candidate Revision v2:** `37ce007aff45bb99f13fa894cd6b4242fbe1ca09fe39af4adc5e43e330a63923`
- **Tester:** `la-s4-tester-r2` (`Codex gpt-6.2-sol high`, `--read-only`, `thread: 01a21dac-3a83-7bc3-994f-dc64e7a3952d`)
- **Verdict:** `QA_FAIL` (`F-01..F-05` **CLOSED**; còn 2 điểm nhỏ `F-06`, `F-07` **OPEN**)

| Finding | Trạng thái | Ghi chú |
|---|---|---|
| F-01 | CLOSED | Chặn public host `403`, chỉ cho loopback + Tailscale + Private LAN RFC1918 |
| F-02 | CLOSED | Static UI + `/api/auth/login` mở trên Remote; mọi route khác bắt buộc `requireOwner` |
| F-03 | CLOSED | `pickFolder` bất đồng bộ bằng `spawn`, không chặn tắt Remote |
| F-04 | CLOSED | Auto-create cố định dưới `<dataDir>/profiles`, kiểm `lstatSync` + `realpathSync.native` chống junction |
| F-05 | CLOSED | Discovery đủ workspace + `refresh=1` probe lại toàn bộ profile đăng ký |
| F-06 | OPEN | Task tạo trước bản vá (legacy `project_context_json` có `projectPath` hợp lệ nhưng chưa merge) khi dispatch sau khởi động chưa merge bổ sung trong `launchSpec` |
| F-07 | OPEN | Câu `DELETE FROM remote_approvals` thiếu điều kiện `target_type` (có thể xóa nhầm `CTO_VERDICT` nếu lane của task khác trùng ID với `taskId`) |

`QA_VERDICT: QA_FAIL`
