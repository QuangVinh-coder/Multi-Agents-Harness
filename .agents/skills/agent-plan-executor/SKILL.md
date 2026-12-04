---
name: agent-plan-executor
description: Thực thi Plan theo phạm vi đã cấp, giữ chuẩn mã của dự án, xác minh hành vi và bàn giao theo CE-07.
---

# Agent Plan Executor (Thực thi Plan trên Cây chính hoặc Nhánh ảo `agents/branches/`)

- **Author:** Antigravity (`Gemini 4 Argon`) — viết ngày 2026-11-22 theo quyết định owner `OL-2026-11-22-A01`..`OL-2026-11-22-A12`.
- **SOURCE:** `project-local` · **QUALIFICATION_STATUS:** `PILOT` (kiểm định 4 bước `SG-04` tại `docs/reviews/2026-11-22-agent-skills-sg04-audit.md`).
- **Luật canonical:** `AGENTS.md`, `codex-execution-contract.md`, `team-workflow.md` và chuẩn code của dự án.

Trong Company Mode, nhận ticket từ LEAD, xác minh mandate và revision. Bàn giao diff và unit test thực chạy, trả finding bằng reply-to. TESTER độc lập chạy integration/system/security và CTO hữu quan quyết định theo `.agents/rules/company-workflow.md`.

## 1. Khởi động & Kiểm tra Khóa / Nhánh ảo (`TW-02`, `TW-11`)

1. Đọc `AGENTS.md` → `docs/STATUS.md` (`## Đang làm`) → handoff của task → plan `ACTIVE` trong `docs/plans/` → grep `docs/owner-log/` theo tên plan/handoff (`TW-04`).
2. **Đọc trọn file theo Read depth `C80` (`TW-12`):** Đọc 100% số dòng của mọi file trong phạm vi sẽ sửa và các file caller/callee/shared contract liên quan trước khi sửa dòng code đầu tiên. Ghi danh sách `Files read in full (C80)`.
3. **Xác định nơi được phép ghi:**
   - **Nhánh ảo:** Làm việc trong workspace lane, giữ đường dẫn tương đối của dự án và ghi `BRANCH_HANDOFF.md`. Người giữ khóa cập nhật cây chính.
   - **Cây chính:** Ghi khi giữ khóa được Owner giao tại `docs/STATUS.md`. Chụp revision và trạng thái theo VCS hiện hành vào handoff.

## 2. Quy tắc về chú thích (TW-10)

Executor cập nhật chú thích cùng mã theo chuẩn dự án. Với JavaScript Harness áp dụng JSCC và VCS. Khi Plan giao riêng vai chỉ sửa chú thích, ghi cách kiểm rằng phần thực thi giữ nguyên.

## 3. Thực thi từng bước & Quy tắc dừng `BLOCKED: plan` (`CE-03`, `CE-10`)

1. Rà phụ thuộc, cấu hình và dữ liệu cũ, điểm vào đang dùng, phân quyền và phép kiểm theo CE-03.
2. **Chỉ chạm đúng danh sách Allowed Files / Scope của milestone:**
   - Nếu cần tệp ngoài Allowed Files hoặc yêu cầu mâu thuẫn, dừng ở điểm phát hiện và ghi lý do.
   - Ghi `BLOCKED: plan` kèm bảng mô tả điểm chặn (`Gap | file:line | Bằng chứng | Đề xuất sửa plan`) vào `BRANCH_HANDOFF.md` (hoặc handoff) và báo về cho Orchestrator/owner. **Tuyệt đối không tự ý sửa file ngoài Allowed Files rồi báo cáo sau.**

## 4. Tự kiểm chứng, Xử lý Xung đột & Bàn giao (`G2–G7`, `OL-2026-11-27-A12`)

1. **Chứng minh test mới RED → GREEN (G4):** Chứng minh RED → GREEN ở mức **nhóm hành vi / đợt sửa** trước và sau khi sửa code sản phẩm (không làm hỏng cây đã qua kiểm thử để lấy log RED rời từng micro-test).
2. **Quyền dừng khi gặp mâu thuẫn vật lý (`TRADEOFF_CONFLICT`):** Ở Vòng 2+, nếu yêu cầu QA mới mâu thuẫn trực tiếp với `lockedDecisions` vòng trước hoặc AC gốc (không thể đồng thời thỏa mãn trên Windows/NTFS), **không sửa đảo ngược code** — dừng ngay, ghi ngắn 5 dòng `TRADEOFF_CONFLICT` vào `BRANCH_HANDOFF.md` để Orchestrator chuyển CTO phân xử.

   Áp dụng [vòng sửa theo finding](../../rules/company-workflow.md#vòng-sửa-sau-qa) khi QA phát hiện lỗi trên bản bàn giao.
3. **Chạy máy quét trên phạm vi file đã chạm:**
   - Với dự án đích, dùng build, test và phép kiểm tĩnh do Plan chỉ định.
   - Với Harness, dùng `node --check`, `node --test`, `scan_javascript_rules.mjs` và `scan_secrets.mjs` theo phạm vi.
4. **Bàn giao (`CE-07`, `CE-08` theo Track):**
   - [Track 1](../../rules/company-workflow.md#phạm-vi-áp-dụng--hai-đường-chạy-r-v2-06-ol-2026-11-26-a22-a32): báo cáo rút gọn **6 trường**; Track 2 Vòng 1: đủ **12 trường**; Vòng 2+ vá finding: **Delta Report 4 trường** (`Revision & Diff Hash`, `Findings Fixed`, `Test Output`, `Locked Trade-offs`).
   - **Tệp Markdown hướng dẫn nghiệm thu step-by-step (`OL-2026-12-02-A01`):** Mọi chức năng mới, bản sửa hành vi hoặc chặng bàn giao cho Owner đều phải kèm 1 tệp `docs/owner_review/YYYY-MM-DD-huong-dan-nghiem-thu-<slug>.md` nêu rõ cần bấm nút nào / chạy lệnh nào và tiêu chí PASS đo được cho từng bước (và cập nhật `docs/owner_review/README.md`).
   - **Cấm tuyệt đối** chạy `cm checkin`, `cm undo`, `cm switch` hay các lệnh Git.

## Sửa toàn bộ đường thực thi cùng invariant & Core User Journey Smoke Test

Theo `OL-2026-12-04-A05` và `OL-2026-12-04-A14`, trước khi đổi code, liệt kê điểm vào, đường gọi, helper, regex, early return và fallback cùng quyết định một invariant. Đối chiếu cả dạng đầu vào lồng, lỗi và đường hợp lệ. Chứng minh RED trên revision lỗi rồi GREEN trên revision sửa bằng cùng phép kiểm và ca hợp lệ đối chứng. Với tính năng chạm hành trình người dùng cốt lõi, chạy sớm **Core User Journey Smoke Test** qua đường thực thi thật (không né kiểm thử để tiết kiệm quota, không dùng fixture đi vòng ranh giới thật làm bằng chứng `REAL_RUNTIME`). Ghi revision, lệnh, oracle, `realComponents` vs `mockedComponents` và kết quả theo đường đi trong handoff. Báo điểm chặn phạm vi nếu một đường nằm ngoài grant.
