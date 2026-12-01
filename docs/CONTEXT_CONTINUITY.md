# CONTEXT_CONTINUITY — Hồ sơ kế thừa ngữ cảnh liên tục cho Multi-Agents-Harness

> **Mục đích.** Ghi các mốc đã nghiệm thu và dẫn tới nguồn hiện hành khi mở phiên mới. Đọc cùng [STATUS](STATUS.md).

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

1. **Harness dùng chung (`OL-2026-11-27-A30`, `OL-2026-11-30-X44`):** Repo độc lập tại `D:\Multi-Agents-Harness`. Luật và skills dùng chung điều phối đa dự án. Quy định chuyên môn đến từ dự án đích. Hỗ trợ Unity, Node, Python và Native được chọn qua adapter khi có marker tương ứng.
2. **Merge Rules & Skills KHÔNG GHI ĐÈ (`OL-2026-11-27-A26`):** Khi mở bất kỳ dự án nào, `Global Harness Core` và `Project-Local` được merge chỉ đọc trong bộ nhớ — tuyệt đối không ghi đè hay xóa luật của dự án đó; nếu trùng tên giữ nguyên cả 2 nguồn (`core/...` và `project/...`).
3. **Bọc CLI có sẵn, không viết lại LLM agent loop (`OL-2026-11-27-A28`):** Mở rộng bằng cách bọc trực tiếp `agy.exe`, `codex.exe`, `claude.exe` và Custom CLI trên lõi `0 node_modules` đã kiểm chứng.
4. **3 Chốt chống vòng lặp (`OL-2026-11-27-A19` / `A21`, cập nhật theo `OL-2026-11-30-X46`):**
   - Chia lane theo chức năng của module. Mỗi lane gồm các tệp cần để hoàn thành chức năng trong phạm vi đã duyệt.
   - Khóa CTO sau `QA_PASS`: không `CTO_REJECT` vì ca biên `TIER_A` không phá hủy sau khi QA đã ký `QA_PASS` + `100%` `TIER_C` PASS.
   - Tự xử lý / phân xử trong quy trình đến `Escalation Cap = 2`, không hỏi lại Owner lặp đi lặp lại.
5. **Điều phối và kiểm thử trên Windows.** Tra cách khởi chạy và chờ tiến trình trong [skill điều phối](../.agents/skills/agent-orchestrate/SKILL.md) và dùng lệnh kiểm theo Plan đang làm.

---

## 3. Trạng thái Plan hiện tại & Bước tiếp theo ngay khi mở phiên mới

1. Xem khóa ghi và công việc đang mở trong [STATUS](STATUS.md#đang-làm).
2. Mở `Current state` trong handoff được STATUS trỏ tới để lấy revision, tiến trình và bước kế tiếp.
3. Xem [chỉ mục Plan](plans/README.md) để biết Plan áp dụng và [sổ lời Owner](owner-log/) để tra quyết định gốc.
