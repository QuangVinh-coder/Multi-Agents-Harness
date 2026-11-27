# CONTEXT_CONTINUITY — Hồ sơ kế thừa ngữ cảnh liên tục cho Multi-Agents-Harness

> **Cập nhật lúc:** 2026-11-27 23:45:00 +07:00 (`OL-2026-11-27-A30`)
> **Mục đích:** Bất kỳ AI agent nào (Antigravity, Codex, Claude) mở workspace `D:\Multi-Agents-Harness` ở phiên mới PHẢI đọc file này cùng `docs/STATUS.md` để nắm ngay toàn bộ lịch sử, quyết định Owner, luật chống lặp và trạng thái plan mà không bị mất trí nhớ sau khi tách dự án khỏi Unity `Do an 3`.

---

## 1. Lịch sử chặng đã hoàn tất & được Owner nghiệm thu (`ACCEPTED`)

| Chặng | Mã task | Nội dung cốt lõi | Trạng thái | Quyết định Owner |
|---|---|---|---|---|
| **M2 / M2.1 / M2.2** | `TASK-2026-1126-HARNESS-M2` | Ứng dụng Windows Portable Agent Harness lõi, SQLite WAL, 16 ca E2E, Replay/Timeline, Circuit-Breaker `<15%`, A/B Shadow Diff, Remote Bridge, Voice-to-Ticket | `COMPLETED` | `OL-2026-11-27-A03` |
| **M3.1 Foundation** | `TASK-2026-1127-HARNESS-M3-1` | 7 module lõi (`fs_safe`, `data_dir_resolver`, `instance_lock`, `vcs_adapter`, `workspace_isolation_a31`, `three_way_sync`, `rollback_journal`), `73/73` PASS | `COMPLETED` | `OL-2026-11-27-A12` |
| **M3.2 Orchestration** | `TASK-2026-1127-HARNESS-M3-2` | 10 module điều phối (`model_policy`, `usage_probes`, `profile_broker`, `worker_supervisor`, `steering_router`, `harness_supervisor`, `event_stream`, `storage_janitor`, `integration_receipt_bridge`, `startup_doctor`), SQLite `user_version = 24`, đóng `RK-030`, `30/30` PASS | `COMPLETED` | `OL-2026-11-27-A20` |
| **M3.3 Stacks + Chat-First UI** | `TASK-2026-1127-HARNESS-M3-3` | Mở rộng stack Unity (`.meta`/GUID + `Library` riêng)/Python/Native + đa-VCS + đóng `RK-031` (`17/17` PASS) & Giao diện Chat-First + CDP `Ca 20b.1..20b.5` | `COMPLETED` | `OL-2026-11-27-A30` |
| **Đợt 1 — Plan Fix UX M3.3** | `TASK-2026-1127-HARNESS-M3-3-UX` | Đủ 8 hạng mục UX (Browse Windows, Remote Tailscale/LAN + QR SVG + PWA 0 APK, Merge Rules/Skills không ghi đè, Trang `Accounts & Usage`, mở khóa `+ Add account`, kéo cạnh trên `.composer`, `Lịch sử đoạn chat`, `Startup Doctor`, SSE HTTP non-secure SHA-256), **`83/83` PASS** + Clean-Room `100%` | `COMPLETED` | `OL-2026-11-27-A30` |

---

## 2. Những nguyên tắc Owner đã chốt (KHÔNG ĐƯỢC QUÊN)

1. **Tách độc lập khỏi Unity (`OL-2026-11-27-A30`):** Repo này là `D:\Multi-Agents-Harness` (GitHub: `https://github.com/QuangVinh-coder/Multi-Agents-Harness`), **KHÔNG chứa rules/skills của game Unity `Do an 3`**, dù Harness vẫn hỗ trợ quản lý các dự án Unity bên ngoài.
2. **Merge Rules & Skills KHÔNG GHI ĐÈ (`OL-2026-11-27-A26`):** Khi mở bất kỳ dự án nào, `Global Harness Core` và `Project-Local` được merge chỉ đọc trong bộ nhớ — tuyệt đối không ghi đè hay xóa luật của dự án đó; nếu trùng tên giữ nguyên cả 2 nguồn (`core/...` và `project/...`).
3. **Bọc CLI có sẵn, không viết lại LLM agent loop (`OL-2026-11-27-A28`):** Mở rộng bằng cách bọc trực tiếp `agy.exe`, `codex.exe`, `claude.exe` và Custom CLI trên lõi `0 node_modules` đã kiểm chứng.
4. **3 Chốt chống vòng lặp (`OL-2026-11-27-A19` / `A21`):**
   - Trần cỡ lane: `<= 6` tệp mới/lane (ưu tiên `<= 4` tệp).
   - Khóa CTO sau `QA_PASS`: không `CTO_REJECT` vì ca biên `TIER_A` không phá hủy sau khi QA đã ký `QA_PASS` + `100%` `TIER_C` PASS.
   - Tự xử lý / phân xử trong quy trình đến `Escalation Cap = 2`, không hỏi lại Owner lặp đi lặp lại.
5. **Kinh nghiệm kỹ thuật Windows đã xác minh:**
   - Luôn bật `$env:CODEX_ALLOW_USER_CONFIG = "1"` khi gọi `new_codex_thread.mjs`.
   - Luôn dùng `watchdog_runner.mjs run --label <name> --profile llm --interval-ms 600000 --wall-timeout-ms 900000 -- ...`.
   - Executor (S3) chỉ chạy `node --check` trong sandbox; Host Shell chạy full suites & CDP.
   - Với CDP Chromium, gọi `Page.enable` trước `Page.addScriptToEvaluateOnNewDocument`.
   - Lưu ý giữ export `buildWorkspaceViewModel`, `buildUiActionPayload` và không có `/doan3|m15/i` trong `app.js` (M2 GUARD `Ca 6`).

---

## 3. Trạng thái Plan hiện tại & Bước tiếp theo ngay khi mở phiên mới

- **Plan đang chờ Owner duyệt & kích hoạt:**
  - Kỹ thuật (Gates 0–7): [`docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md`](plans/2026-11-27-plan-harness-m4-wave2-wave3.md) (`DRAFT`)
  - Bản dễ đọc cho Owner: [`docs/owner_review/2026-11-27-plan-harness-m4-dot2-dot3.md`](owner_review/2026-11-27-plan-harness-m4-dot2-dot3.md)
- **Hai câu hỏi nhỏ đang mở chờ Owner chốt để chạy Đợt 2:**
  1. Chạy **Đợt 2 (`M4.1`) trước → xuất Portable dùng thử → rồi mới chạy Đợt 3 (`M4.2`)** *(Khuyên dùng)*, hay chạy liền cả Đợt 2 + Đợt 3?
  2. Mức hỏi duyệt lệnh ở Đợt 3: **Cân bằng** *(tự chạy lệnh chỉ đọc/test, hỏi trước lệnh xóa/cài gói/sửa hệ thống)* *(Khuyên dùng)* hay **Hỏi mọi lệnh shell ngoài allowlist**?
- **Backlog rủi ro còn mở:** `RK-032` trong [`docs/RISK_REGISTER.md`](RISK_REGISTER.md) (TOCTOU rất hẹp trên `three_way_sync.mjs` — xử lý trong Đợt 3 `M4.2`).
- **Trình tự chạy Đợt 2 (`M4.1`) sau khi Owner duyệt:**
  1. Ghi `OL-` duyệt vào `docs/owner-log/` → chạy Gate 7 `RESEARCHER` độc lập (`Gemini 4 Neon High`, chỉ đọc).
  2. Chuyển Plan Đợt 2 sang `ACTIVE` → mở 1 khóa `IN_PROGRESS` trong `docs/STATUS.md`.
  3. Chạy tuần tự **Lane 2A** (`chat_stream_runner.mjs`, `diff_rollback_service.mjs`, SQLite `v25`, API `Ctrl+V`/`@file`/Diff/Rollback) → **Lane 2B** (Markdown/Code thuần DOM `0 innerHTML`, F5 persist, `Ctrl+V`/`@file`/`/slash`, Diff Viewer & Rollback 1 chạm, CDP `Ca 21b`).
  4. Kiểm thử sống 100% trên Main → xuất lại bản Windows Portable `FINAL_RELEASE` → bàn giao Owner nghiệm thu Đợt 2!
