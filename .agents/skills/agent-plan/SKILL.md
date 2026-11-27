---
name: agent-plan
description: Dùng khi PLANNER (Claude, Codex, hoặc Gemini Neon/Argon) viết mới hoặc sửa Plan / Plan fix trong docs/plans/ cho dự án Do an 3. Bắt buộc đi qua đủ Gates 0–7, Read depth C80, Evidence basis C51, phản biện 5 giai đoạn Unity, bảng tiêu chí nghiệm thu đo được CE-09 và bảng khuyến nghị Model/Effort CPG-02.
---

# Agent Plan (Lập kế hoạch & Plan Fix theo Gates 0–7)

- **Author:** Antigravity (`Gemini 4 Argon`) — viết ngày 2026-11-22, cập nhật M1.5 ngày 2026-11-26 theo quyết định owner `OL-2026-11-22-A01`..`A12` và `OL-2026-11-26-A01`..`A07`.
- **SOURCE:** `project-local` · **QUALIFICATION_STATUS:** `PILOT` (kiểm định 4 bước `SG-04` tại `docs/reviews/2026-11-22-agent-skills-sg04-audit.md`).
- **Luật canonical ràng buộc:** `AGENTS.md` §5, `.agents/rules/team-workflow.md` (`TW-11`, `TW-12`, `TW-13`), `.agents/rules/codex-execution-contract.md` (`CE-03`, `CE-09`, `CE-10`), `.agents/rules/control-plane-governance.md` (`CPG-02`), `.agents/rules/company-workflow.md`.

Một Plan hoặc `Plan fix` trong `docs/plans/` là **CHƯA ĐỦ ĐIỀU KIỆN BÀN GIAO (UNDELIVERABLE)** nếu thiếu bất kỳ mục nào của **Gates 0–7** dưới đây. Máy kiểm `node Tools/AIControlPlane/validate-control-plane.mjs` sẽ báo `FAIL` tự động nếu Plan `ACTIVE` thiếu một trong các chốt này.

Trong Company Mode, chỉ sau khi Owner duyệt **Bảng phân công Pha 1**, `PLANNER` (`Gemini 4 Neon High/XHigh` hoặc `Gemini 4 Argon Medium/High` trước ngày `30/11/2026`) mới được gọi để soạn plan nháp, và `RESEARCHER` độc lập (`Gemini 4 Neon High`) thực hiện Gate 7.

## Các cổng bắt buộc (Gates 0–7)

### Gate 0 — Evidence basis (`C51`), Read depth (`C80`) & Ambiguity
1. **Read depth (`C80`):** Đọc **trọn vẹn 100% file nguồn** ngay trong lượt hiện tại cho mọi file sẽ sửa và các file liên quan trực tiếp (caller, callee, shared state/contract); chỉ lớp UI presentation thuần mới đọc quanh vùng sửa. Liệt kê vào mục `### Files read in full (C80)`.
2. **Evidence basis (`C51`):** Đối chiếu code, `CODEBASE_MAP.md`, `docs/STATUS.md`, `docs/RISK_REGISTER.md`, `.agents/rules/error-ledger.md`, `docs/owner-log/` và các báo cáo đo đạc/research liên quan. Lập bảng `### Evidence basis`:
   `| Kind (code/arch/system/docs/data) | File read | What it says | Step | Supports/contradicts |`
3. **Owner questions:** Trước khi hỏi owner phải grep `docs/owner-log/`. Khi còn điểm mơ hồ thì hỏi owner và ghi nguyên văn câu trả lời vào `docs/owner-log/YYYY-MM.md` trước khi chốt plan. Ghi mục `### Owner questions` (trích mã `OL-` hoặc giải thích vì sao không còn mơ hồ).

### Gate 1 — Context & Milestone boundary (`OL-2026-11-22-A04`)
Ghi mục `### Gate 1 — Context & Milestone boundary`: nêu rõ trạng thái context hiện tại và quy tắc sau mỗi **1–2 milestone lớn** phải cập nhật `docs/STATUS.md` + `docs/handoff/<file>` rồi nhắc owner `/compact` (và dừng báo cáo khi có cổng nghiệm thu giữa chặng như `M1.5 -> M2`).

### Gate 2 — Current-code evidence
Đọc trực tiếp trong lượt này mọi class, hàm, `[Networked]`/`[Rpc]`/`[SerializeField]` hoặc script sẽ chạm. Lập bảng `### Current-code evidence`:
`| file:line | Symbol / caller | Current behaviour (quoted) | UCC/VCS baseline (lines / params / nesting) |`

### Gate 3 — Reachability & UCC fit (`UCC-01..37`, `UR-01..08`, `SC-01..16`)
Ghi mục `### Reachability & UCC fit`: truy vết từ điểm vào hàm, đảm bảo mọi hàm C# viết mới/sửa đạt giới hạn của `Tools/AIControlPlane/scan-csharp-rules.mjs` (hàm ≤ 30 dòng lệnh, ≤ 4 tham số `UCC-35`, độ lồng ≤ 3 tầng `UCC-36`, không viết tắt ngoài `UI`/`ID` `UCC-02`, không magic number `UCC-08`).

### Gate 4 — Numbers, Clocks, Authority, Serialization, Text, Threat Tier & Data Edge-Case Truth Table
Lập bảng `### Edge cases`:
`| Case | Input / State | Expression / Rule | Expected |`
- **Bắt buộc khai báo `Threat Tier` (`TIER_A` / `TIER_B` / `TIER_C`) và `Track` (`Track 1` / `Track 2`)** cho từng lát/luồng dữ liệu cùng quy tắc ưu tiên khi có trade-off (để QA/CTO không áp sai Threat Model hay cãi nhau mâu thuẫn vật lý ở Pha 2, `OL-2026-11-27-A12`).
- Với task liên mảng hoặc có dữ liệu đa trạng thái (`0` vs `null` vs `""`, thứ tự sắp xếp khi phân trang, mã có số `0` đầu, quy đổi tiền tệ...), bắt buộc lập **Bảng Chân Trị Dữ Liệu Biên (`Data Edge-Case Truth Table`)** và định nghĩa **Khung Hợp đồng Liên mảng (`API/Data Contract`)** để các Tech Lead đồng ký trước khi mở lane code.

### Gate 5 — Old tests & New tests (cặp Đỏ → Xanh)
Grep toàn bộ test hiện có (`Assets/Tests/**`, `Assets/Test*/**`, `Tools/**`) cho mọi symbol/hằng/thông báo bị chạm. Ghi mục `### Tests that must change` (nêu rõ test cũ nào là `GUARD` và test mới nào là `RED` trước khi sửa → `GREEN` sau khi sửa).

### Gate 6 — Plan fix consistency (Bắt buộc khi viết `## Plan fix N`)
Khi thêm mục `## Plan fix N` vào một plan, bắt buộc có mục con `### Plan fix consistency` rà soát lại toàn bộ các mục Decisions, Scope, Allowed Files, và bảng Acceptance Criteria trước đó.

### Gate 7 — Independent Plan Scan (`agent-research`)
Ghi mục `### Gate 7 — Independent Plan Scan`: yêu cầu bên điều phối (sau khi Owner duyệt bảng phân công) gọi `RESEARCHER` cố định `Gemini 4 Neon (High)` theo `.agents/skills/agent-research/SKILL.md`, lưu vào `docs/research/<plan-slug>/` và trích dẫn đường dẫn file đó (hoặc dòng ngoại lệ hợp lệ `Bỏ bước rà soát độc lập: <lý do + bằng chứng>`).

## Quy tắc lập Bảng khuyến nghị Model/Effort (`Delegation Briefs` — `OL-2026-11-26-A02..A06`)

Khi viết mục `## Recommended model/effort per milestone (Delegation Briefs)` ở cuối Plan, Planner bắt buộc tuân thủ:
1. **Coding (`EXECUTOR`):** Luôn cố định **`Codex gpt-6.2-sol (high)`** (kể cả khi mở nhiều sub-agent song song `-w1..-w5` trong cùng 1 lane).
2. **Researcher (`RESEARCHER`):** Luôn cố định **`Gemini 4 Neon (High)`**.
3. **Commenter C# (`COMMENTER`):** Luôn cố định **`Gemini 4 Hydrogen (High)`**.
4. **Tầng 1 (Tư duy cốt lõi / Planner / Architect / Chief CTO):** Dùng `Gemini 4 Neon (High / XHigh)` hoặc `Gemini 4 Argon (Medium / High)` (lưu ý `Argon` tự động ngắt từ `2026-11-30T00:00:00+07:00` qua `Argon Sunset Watchdog` để chuyển sang `Neon XHigh`). Tuyệt đối không đưa `Gemini 4 Carbon` vào brief trừ khi Owner đã yêu cầu đích danh (`OWNER-LOCKED`).
5. **Tầng 2 (Reasoning kỹ thuật cao, Tech Lead, Thiết kế hợp đồng & Kiểm định sâu phía Codex):** Dùng **`Codex gpt-6.2-sol (xhigh)`** hoặc **`Codex gpt-6.2-astra (medium)`** (chỉ dùng `gpt-6.2-astra (high)` khi cực kỳ phức tạp).

Sau khi tạo hoặc cập nhật file plan, luôn thêm/cập nhật dòng tương ứng trong `docs/plans/README.md` và chạy `node Tools/AIControlPlane/validate-control-plane.mjs`.
