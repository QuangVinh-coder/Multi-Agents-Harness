---
name: agent-scorecard-repair
description: Sửa finding G1–G10 trong phạm vi được duyệt, chạy ca hồi quy và lưu bằng chứng.
---

# Agent Scorecard Repair (Xử lý & Khắc phục Finding từ Bảng cổng G1–G10)

- **Author:** Antigravity (`Gemini 4 Argon`) — viết ngày 2026-11-22 theo quyết định owner `OL-2026-11-22-A01`..`OL-2026-11-22-A12`.
- **SOURCE:** `project-local` · **QUALIFICATION_STATUS:** `PILOT` (kiểm định 4 bước `SG-04` tại `docs/reviews/2026-11-22-agent-skills-sg04-audit.md`).
- **Luật canonical ràng buộc:** `.agents/rules/review-scorecard.md`, `.agents/rules/error-ledger.md` (`TW-08`), `.agents/rules/team-workflow.md` (`TW-10..12`), `.agents/rules/codex-execution-contract.md` (`CE-07`, `CE-10`).

Company Mode: phản hồi đúng finding ID và reply-to, trả revision sửa và unit log cho Lead. Tester độc lập kiểm lại, mọi CTO liên quan ký lại trên revision mới theo `.agents/rules/company-workflow.md`.

## 1. Phân loại Finding (Triage)

1. Đọc kỹ báo cáo Scorecard `G1–G10` của Reviewer, Plan `ACTIVE` trong `docs/plans/`, dòng khóa trong `docs/STATUS.md`, và handoff của task.
2. **Đọc trọn file theo Read depth `C80`** đối với mọi file có finding và các caller/callee liên quan.
3. Tự chạy lại đúng lệnh mà Reviewer đã dùng để tái hiện cổng `FAIL` hoặc `BLOCKED`. Không tự ý hạ mức severity hay bỏ qua cổng `FAIL`.
4. Nếu việc sửa đòi hỏi phải chạm vào file nằm ngoài Allowed Files của Plan hiện tại → dừng lại và báo `BLOCKED: plan` để Planner lập `## Plan fix N` (`CE-10`).

## 2. Sửa đúng phạm vi (TW-10)

Executor tái hiện lỗi trên baseline rồi kiểm lại bản sửa. Cập nhật chú thích liên quan theo chuẩn dự án. Với finding chỉ thuộc chú thích, đối chiếu phần mã thực thi trước/sau theo phương pháp của Plan.

## 3. Ghi Sổ lỗi (`TW-08`) và Trả bài Review

1. **Bắt buộc ghi bài học vào `.agents/rules/error-ledger.md` Part 2 (`TW-08`):**
   Khi sửa xong một lỗi có bằng chứng thật, thêm một dòng vào cuối bảng Part 2 của `.agents/rules/error-ledger.md` theo đúng 5 cột:
   `| Ngày / agent | Triệu chứng | Nguyên nhân đã chứng minh | Cách phòng | Cách kiểm |`
   *(Nếu `.agents/rules/error-ledger.md` chưa nằm trong phạm vi khóa ghi của subagent thì ghi nguyên văn dòng đề xuất đó vào `BRANCH_HANDOFF.md` để Orchestrator/Maintainer chèn vào `error-ledger.md`)*.
2. Chạy lại các phép kiểm của cổng bị ảnh hưởng theo stack và Plan. Lưu revision, lệnh, kết quả và ca vẫn cần kiểm.
3. Cập nhật handoff / `BRANCH_HANDOFF.md` kèm báo cáo đủ 12 trường `CE-07` và chuyển trạng thái về `READY_FOR_REVIEW` để Reviewer tự chạy lại bảng cổng `G1–G10`.
