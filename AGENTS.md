# AGENTS.md — Hợp đồng dự án Multi-Agents-Harness

Hợp đồng **luôn bật** cho mọi AI agent làm việc trong repository độc lập **`D:\Multi-Agents-Harness`** (`https://github.com/QuangVinh-coder/Multi-Agents-Harness`). Dự án đã được tách sạch khỏi dự án Unity `Do an 3` theo quyết định Owner `OL-2026-11-27-A30` để không trộn luật/kỹ năng Unity và không ảnh hưởng nhóm Unity.

---

## 0. Khởi chạy đúng gốc & Khôi phục ngữ cảnh liên tục

- **Thư mục gốc dự án:** `D:\Multi-Agents-Harness` (VCS: **Git**, remote: `https://github.com/QuangVinh-coder/Multi-Agents-Harness`).
- **BẮT BUỘC khi mở phiên mới hoặc sau `/compact`:**
  1. Đọc [`docs/STATUS.md`](docs/STATUS.md) (khóa ghi, ảnh chụp trạng thái mới nhất).
  2. Đọc [`docs/CONTEXT_CONTINUITY.md`](docs/CONTEXT_CONTINUITY.md) (toàn bộ ngữ cảnh kế thừa từ Chặng M2 → M3.1 → M3.2 → M3.3 → Đợt 1 UX M3.3 và lộ trình Đợt 2 `M4.1` / Đợt 3 `M4.2`).
  3. Đọc Plan hiện hành trong [`docs/plans/README.md`](docs/plans/README.md) (trọng tâm: [`docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md`](docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md)).
  4. Tra [`docs/owner-log/2026-11.md`](docs/owner-log/2026-11.md) (10 mục `### OL-` cuối cùng) trước khi hỏi Owner.
- **Sổ lời Owner:** Ghi nguyên văn yêu cầu, quyết định, sửa hướng và nghiệm thu của Owner vào `docs/owner-log/YYYY-MM.md` bằng `node Tools/AIControlPlane/log-owner.mjs` (không chép secret).

---

## 1. Thẩm quyền, Company Mode & 3 Chốt chống lặp (`OL-2026-11-27-A19`/`A21`)

- **Vai trò:** OWNER quyết sản phẩm, kiến trúc, phạm vi và `git push`. ORCHESTRATOR điều phối và giữ 1 khóa ghi trên cây chính (`docs/STATUS.md`). PLANNER lập plan, RESEARCHER chỉ đọc rà Gate 7, EXECUTOR viết code + test trên nhánh ảo `agents/branches/`, TESTER (S4) kiểm định độc lập, CTO (S5) chấm G1–G10 và ký `company-integrate` đúng revision.
- **Cấu hình model/effort/Fast 1.5x:** `.agents/config/model-policy.json`.
- **3 Chốt chống vòng lặp bắt buộc:**
  1. **Lane Size Cap:** mỗi lane tối đa `<= 6` tệp mới (lý tưởng `<= 4` tệp).
  2. **Khóa CTO sau `QA_PASS`:** sau khi QA độc lập đã ký `QA_PASS` và 100% ca `TIER_C` PASS, CTO không `CTO_REJECT` chỉ vì ca biên `TIER_A` không phá hủy (ghi thành `ADVISORY` / `docs/RISK_REGISTER.md`).
  3. **Escalation Cap = 2:** tự phân xử có ghi nhận rủi ro tại `Escalation Cap = 2` mà không làm phiền Owner lặp lại.
- **Độc lập (`TW-02`/`TW-11`):** Tác giả không chấm QA/CTO cho chính diff (kể cả qua `authorLineage`).

---

## 2. Ranh giới ghi, An toàn & Git

- **Công nghệ lõi:** 100% **Node.js 24 ESM** (`node:sqlite`, `WebSocket`, `node:test`) + HTML/CSS/SVG/DOM thuần (**`0` `node_modules` ngoài**).
- **Tuyệt đối không commit secret:** chạy `node Tools/AIControlPlane/scan-secrets.mjs` (`0/0`) trước mỗi lần commit/push; tuyệt đối không commit `owner_local_secret.key`, `*.db`, `.env*`, `agents/branches/**`.
- **Không tự `git push --force`** hay ghi đè lịch sử remote; chỉ `git commit`/`git push` khi Owner yêu cầu rõ ràng.
- **Kỷ luật bằng chứng:** `FILE EXISTS != PRODUCTION BEHAVIOR EXISTS · IT COMPILES != IT IS WIRED · I READ IT != I TESTED IT`.
- **Không điều khiển GUI trên máy Owner** (`.agents/rules/executor-ide-safety.md` IDE-07; ngoại lệ hẹp cho Headless Edge/Chrome CDP test DOM loopback `127.0.0.1`).
- **Không phụ thuộc Unity:** Repo này là **Multi-Agents-Harness độc lập**, hỗ trợ đa dự án (Unity, Node, Python, Native, Plain; Plastic, Git, Plain) nhưng **không chứa bất kỳ luật/skill riêng nào của game Unity `Do an 3`**.

---

## 3. Router luật dùng chung (`.agents/rules/**`)

| Khi làm việc với | Đọc |
|---|---|
| Quy trình Company · phân vai · nhánh ảo · Gates 0–7 · bản dễ đọc `docs/owner_review/` | `company-workflow.md` · `control-plane-governance.md` · `team-workflow.md` · `.agents/config/model-policy.json` |
| Thực thi code · Review/audit · chấm G1–G10 · an toàn IDE | `codex-execution-contract.md` · `code-audit.md` · `review-scorecard.md` · `executor-ide-safety.md` |
| Bảo mật · bằng chứng · rủi ro · sổ lỗi · sổ lời owner | `secure-coding.md` · `control-plane-security.md` · `evidence-and-claims.md` · `risk-register.md` · `error-ledger.md` · `owner-dialogue-log.md` |
