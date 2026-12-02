---
trigger: model_decision
description: Mục lục bộ luật dùng chung của Multi-Agents-Harness.
---

# INDEX — Mục lục luật Multi-Agents-Harness

Thứ tự ưu tiên khi mâu thuẫn: **Chỉ thị trực tiếp của Owner (`docs/owner-log/`) > `AGENTS.md` > Luật chi tiết trong `.agents/rules/*.md` > Kế hoạch trong `docs/plans/`**.

| Tệp luật | Phạm vi áp dụng |
|---|---|
| `executor-ide-safety.md` | An toàn workspace `D:\Multi-Agents-Harness`, chống prompt injection, cấm tự điều khiển GUI (IDE-07) và kích hoạt vòng tự học sau sai lầm (IDE-08) |
| `company-workflow.md` | Quy trình Company Mode đa-agent, vai trò, khóa ghi, QA độc lập, CTO duyệt tích hợp và rà xung đột khi Owner đổi yêu cầu |
| `control-plane-governance.md` | Bảng model/effort, `model-policy.json`, [chốt hạn mức khi điều phối](control-plane-governance.md#chốt-hạn-mức-khi-điều-phối) và quyền gọi subagent |
| `control-plane-security.md` | An toàn hook, skill và dữ liệu bên ngoài (`UNTRUSTED THIRD-PARTY INPUT`) |
| `team-workflow.md` | Khóa ghi `docs/STATUS.md`, nhánh ảo `agents/branches/`, Gates 0–7, C80, bàn giao và tách thread Orchestrator, nhịp chờ và gộp kiểm tra |
| `codex-execution-contract.md` | Hợp đồng thực thi CE-00..CE-10 (cổng cỡ task, phản biện 5 giai đoạn, báo cáo CE-07, AC đo được) |
| `coding-convention.md` | Tên đầy đủ, nhóm tệp, thứ tự khai báo, chiều phụ thuộc MVC và cổng scanner (JSCC-01..12) |
| `vietnamese-comment-standard.md` | Chú thích tiếng Việt cho người mới, vị trí chú thích và cách ngắt dòng (VCS-01..10) |
| `code-audit.md` | Quy trình review/audit code, finding contract, verdict |
| `review-scorecard.md` | Bảng chấm G1–G10 cho QA/CTO |
| `evidence-and-claims.md` | Kỷ luật bằng chứng runtime vs đọc tĩnh |
| `secure-coding.md` | Chuẩn lập trình an toàn (input, `shell: false`, chống traversal/XSS, che secret) |
| `risk-register.md` | Sổ rủi ro sống `docs/RISK_REGISTER.md` |
| `error-ledger.md` | Cổng trước khi báo xong, vòng tự học cải thiện tự động sau mỗi sai lầm (`OL-2026-12-02-A06`) và sổ lỗi đã gặp |
| `owner-dialogue-log.md` | Sổ ghi nguyên văn lời Owner `docs/owner-log/` |
| [`documentation-cleanup.md`](documentation-cleanup.md) | Phạm vi Maintainer, phòng lỗi tái diễn và đồng bộ hướng dẫn khi cập nhật, đổi tên hoặc bỏ luật, skill hay tài liệu |
