---
trigger: model_decision
description: Mục lục bộ luật trung lập của Multi-Agents-Harness (không chứa luật Unity).
---

# INDEX — Mục lục luật Multi-Agents-Harness

Thứ tự ưu tiên khi mâu thuẫn: **Chỉ thị trực tiếp của Owner (`docs/owner-log/`) > `AGENTS.md` > Luật chi tiết trong `.agents/rules/*.md` > Kế hoạch trong `docs/plans/`**.

| Tệp luật | Phạm vi áp dụng |
|---|---|
| `executor-ide-safety.md` | An toàn workspace `D:\Multi-Agents-Harness`, chống prompt injection, cấm tự điều khiển GUI (IDE-07) |
| `company-workflow.md` | Quy trình Company Mode đa-agent, vai trò, khóa ghi, QA độc lập, CTO duyệt tích hợp |
| `control-plane-governance.md` | Bảng model/effort chuẩn, `model-policy.json`, điều phối subagent, 3 chốt chống lặp |
| `control-plane-security.md` | An toàn hook, skill và dữ liệu bên ngoài (`UNTRUSTED THIRD-PARTY INPUT`) |
| `team-workflow.md` | Khóa ghi `docs/STATUS.md`, nhánh ảo `agents/branches/`, Gates 0–7, C80, bản dễ đọc `TW-09` |
| `codex-execution-contract.md` | Hợp đồng thực thi CE-00..CE-10 (cổng cỡ task, phản biện 5 giai đoạn, báo cáo CE-07, AC đo được) |
| `code-audit.md` | Quy trình review/audit code, finding contract, verdict |
| `review-scorecard.md` | Bảng chấm G1–G10 cho QA/CTO |
| `evidence-and-claims.md` | Kỷ luật bằng chứng runtime vs đọc tĩnh |
| `secure-coding.md` | Chuẩn lập trình an toàn (input, `shell: false`, chống traversal/XSS, che secret) |
| `risk-register.md` | Sổ rủi ro sống `docs/RISK_REGISTER.md` |
| `error-ledger.md` | Sổ lỗi và cổng kiểm trước khi báo xong |
| `owner-dialogue-log.md` | Sổ ghi nguyên văn lời Owner `docs/owner-log/` |
