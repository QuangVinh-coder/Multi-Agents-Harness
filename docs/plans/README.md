# Mục lục Plan — Multi-Agents-Harness

Mỗi plan trong thư mục này có banner `TRẠNG THÁI` ở dòng 3. Luôn đối chiếu [`docs/STATUS.md`](../STATUS.md) và [`docs/CONTEXT_CONTINUITY.md`](../CONTEXT_CONTINUITY.md).

## DRAFT — chờ owner chọn phương án

- [Đồ thị kiến trúc hiện hành](2026-12-01-plan-harness-architecture-graph.md) — Hai đồ thị và một danh mục nguồn, có cách cập nhật theo trạng thái thực tế và kiểm tra bằng chứng. Chưa triển khai.
- [Kiểm thử lại các chức năng Harness](2026-12-01-plan-harness-acceptance-retest.md) — X24 tách bảng các mốc đã nghiệm thu còn hiệu lực và bảng các Plan có sai sót cần kiểm lại. Thu bằng chứng trên đúng gói và môi trường.

## ACTIVE — đang thực hiện

- [Master Plan cải tổ toàn diện (Hệ thống A & B)](2026-12-01-plan-harness-reform-master-plan.md) — **PHASE 0 ACTIVE (`OL-2026-12-01-A01`).** Hợp nhất X28, X29-A, phần còn hiệu lực M4.1/M4.2 và 3 Plan ngày 01/12 theo lộ trình `Phase 0 → 1A → 1B → 2 → 3`; chưa đánh dấu `SUPERSEDED` Plan cũ trước khi hoàn tất bảng kiểm chuyển giao.
- [Phân vai và xử lý xung đột](2026-12-01-plan-harness-roles-and-conflicts.md) — X30 mở X29-A (bảo toàn nguyên trạng chờ chuyển giao sang Phase 1A). Các làn X28 được hợp nhất vào Master Plan.
- [Plan M4](2026-11-27-plan-harness-m4-wave2-wave3.md) — **M4.1 ACTIVE.** Theo `OL-2026-11-30-X27`, phạm vi hiện tại gồm Codex và Antigravity, quota Free chỉ có cửa sổ tuần và phạm vi giao việc theo từng phần còn lại. Giữ các tiêu chí xoay tài khoản, chuyển hãng hai chiều, phân vai, khung hỏi, bộ chọn mô hình và Rules & Skills. Xem [trạng thái 2A và việc còn lại](../handoff/2026-11-28-codex-readable-harness.md#current-state). Theo quyết định X38, hoàn tất M4.1 rồi tiếp tục M4.2 khi đạt tiêu chí nghiệm thu.

- [Chuẩn hóa cách viết mã toàn Harness](2026-11-28-codex-readable-harness.md) — Sáu nhóm của X20 đã tích hợp và đang chờ Owner xem kết quả. Xem [trạng thái](../STATUS.md#đang-làm).

- [Refactor MVC 3 gốc](2026-11-28-plan-harness-mvc-refactor-r0-r4.md) — `R0–R4` đã tích hợp và chờ Owner nghiệm thu. `R5–R9` và đợt thu hồi đường dẫn cũ nằm sau `M4.1`, chia lane theo chức năng của module. Lệnh kiểm hiện hành nằm trong Plan.

## COMPLETED — đã nghiệm thu

- [`2026-11-27-plan-fix-harness-m3-3-ux.md`](2026-11-27-plan-fix-harness-m3-3-ux.md) — **Đã nghiệm thu (`OL-2026-11-27-A30`, 2026-11-27 23:42 +07:00):** Đợt 1 UX M3.3 (8 hạng mục UX + Remote Tailscale/QR + Merge Rules/Skills không ghi đè + Trang `Accounts & Usage` + CDP `Ca 20b.6`, `83/83` PASS + Clean-Room `100%`).
- [`2026-11-26-plan-for-harness.md`](2026-11-26-plan-for-harness.md) — **Đã nghiệm thu (`OL-2026-11-27-A12`, `A20`, `A30`):** Toàn bộ Chặng M3 (`M3.1` Foundation + `M3.2` Orchestration + `M3.3` Stacks Unity/Python/Native & Chat-First UI).
- [`2026-11-26-quy-trinh-cong-ty-va-harness-m2.md`](2026-11-26-quy-trinh-cong-ty-va-harness-m2.md) — **Đã nghiệm thu (`OL-2026-11-27-A03`):** Chặng M2 / M2.1 / M2.2 Windows Portable Agent Harness lõi.
