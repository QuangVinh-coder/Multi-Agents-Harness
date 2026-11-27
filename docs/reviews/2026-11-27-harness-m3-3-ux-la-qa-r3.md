# QA Vòng 3 · LA-S4 · `TIER_C` (`TASK-2026-1127-HARNESS-M3-3-UX-LA`)

- **Ticket:** `TASK-2026-1127-HARNESS-M3-3-UX-LA`
- **Candidate Revision v3:** `b3ca235a288e058900498e452b13d5f5bb202dcff27c777e76884d4b002a324b`
- **Tester:** `la-s4-tester-r3` (`Codex gpt-6.2-sol high`, `--read-only`, `thread: 01a21db4-710f-7e43-ac7a-4be9fbcebdaa`)
- **Kết quả:** **7/7 CLOSED** · **`QA_VERDICT: QA_PASS`**

| Finding | Trạng thái | Căn cứ |
|---|---|---|
| F-01 | CLOSED | Allowlist khóa cứng loopback + Tailscale `100.64.0.0/10` + Private LAN RFC1918; từ chối `machine.example` `403` |
| F-02 | CLOSED | Static UI + `POST /api/auth/login` mở trên Remote khi bật; mọi route Remote khác bắt buộc `requireOwner` |
| F-03 | CLOSED | `pickFolder` chạy `spawn` bất đồng bộ, không chặn event loop / tắt Remote |
| F-04 | CLOSED | Auto-create cố định dưới `<dataDir>/profiles`, kiểm `lstatSync` + `realpathSync.native` chống junction |
| F-05 | CLOSED | Discovery đủ workspace + `refresh=1` probe lại cả profile đăng ký kể cả khi cache còn hạn/hết hạn |
| F-06 | CLOSED | Worker nhận brief theo `inheritGlobalCore` kể cả với task legacy sau khởi động lại |
| F-07 | CLOSED | Xóa session dọn `remote_approvals` đúng theo `(target_type, target_id)`, bảo toàn `CTO_VERDICT` của task khác |

## Bằng chứng Host Shell trên đúng revision `b3ca235a288e058900498e452b13d5f5bb202dcff27c777e76884d4b002a324b`
- `test/test-m3-3-ux-api.mjs`: **13/13 PASS**
- `test/test-m3-3-stacks.mjs`: **17/17 PASS**
- `test/test-m3-2-orchestration.mjs`: **30/30 PASS**
- `test/test-m3-3-ui-cdp.mjs`: **6/6 PASS**
- `test/test-harness-e2e.mjs` (M2 GUARD): **16/16 PASS**
- `scripts/clean_room_smoke_test.mjs`: **100% PASS** (`packageSha256: 14abbaff9b0e40af05fe5b3d5e4ab4ab5e8430444085aae6f34a97adc3c4dcf8`)

`QA_VERDICT: QA_PASS`
