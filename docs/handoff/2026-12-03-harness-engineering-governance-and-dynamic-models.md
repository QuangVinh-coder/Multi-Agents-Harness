# Handoff — Cải tổ Quản trị Hệ thống Agent & Khả dụng Model Động (`OL-2026-12-03-A08..A11`)

- **Task:** `TASK-2026-1203-HARNESS-ENGINEERING-REFORM`
- **Orchestrator:** Antigravity (`Gemini 4 Neon XHigh` theo `OL-2026-12-04-A02`)
- **Trạng thái hiện tại:** `PAUSED_QUOTA_WAIT · WAVE_2_CODEX_CREDITS_DEPLETED` (`2026-12-04 09:29:00 +07:00` — 7/7 vé Pre-H1 đã `INTEGRATED`, `H1-MAINT` đã NIÊM PHONG VĨNH VIỄN `businessGraphSha256: ae06a6d4...`; Wave 2 `Lane 2B` `ae611717...` đạt 100% Host Verify chờ `QA-2B-R1`, `Lane 2A` `98ac6221...` đã ghi `QA-2A-R1` `F-01..F-06` & đăng ký Strategy #1 `1/5` chờ `W2-2A-R2`; dừng đúng luật do Codex Business `C:\Users\Vinh\.codex` chạm `5h = 0%` `workspace_owner_credits_depleted`, mốc hồi **`2026-12-04 13:18:27 +07:00`**, `7d = 71%`; `G-Ultra` bảo toàn **`7d = 38.47%`** cho Đồ án 4 Unity & CTO S5; `0` tiến trình nền, `4/4` tệp khóa nguyên vẹn, `scan_secrets 0/0`, chưa `git commit`/`git push`).
- **Quyết định Owner ràng buộc:** `OL-2026-12-03-A08`..`OL-2026-12-03-A15`, `OL-2026-12-04-A01`, `OL-2026-12-02-A31`, `Plan M4` (`2026-11-27-plan-harness-m4-wave2-wave3.md`), `Master Plan` (`2026-12-01-plan-harness-reform-master-plan.md`), và tài liệu phương pháp `d:\Vinh\ENGINEERING_KNOWLEDGE_FOR_AGENT_HARNESS.md`.

## Allowed Files đã ghi trong Pha 1 (Chỉ hồ sơ nghiên cứu & kế hoạch)
- `docs/STATUS.md`
- `docs/handoff/2026-12-03-harness-engineering-governance-and-dynamic-models.md`
- `docs/research/2026-12-03-harness-engineering-reform/research-01-gemini-neon-governance-and-knowledge.md`
- `docs/research/2026-12-03-harness-engineering-reform/research-02-codex-sol-runtime-and-model-availability.md`
- `docs/research/2026-12-03-harness-engineering-reform/gate7-codex-sol-plan-critique.md`
- `docs/research/2026-12-03-harness-engineering-reform/gate7-r2-codex-sol-rescan.md`
- `docs/research/2026-12-03-harness-engineering-reform/gate7-r3-codex-sol-final.md`
- `docs/research/2026-12-03-harness-engineering-reform/gate7-r4-codex-sol-pass.md`
- `docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md`
- `docs/plans/README.md`
- `docs/owner_review/2026-12-03-ke-hoach-cai-to-he-thong-agent-va-model-dong.md`
- `docs/owner_review/README.md`

## Current state (`2026-12-03 08:25:00 +07:00`)
1. **Live Telemetry & Entitlement (Orchestrator trực tiếp đo chỉ đọc, `0` đốt inference):**
   - `Antigravity Windows (agy.exe)` & WSL2 `Harness-Antigravity-Test-X38-D`: cùng tài khoản `dquangvinh2005@gmail.com` (`Google AI Ultra`), dùng chung 1 nguồn quota (`5h: 84.77%`, `7d: 93.44%`), giữ sàn `>= 20%` (`CPG-02`).
   - WSL2 `Harness-Antigravity-Test-A` (`G-Pro-A`): `bito148pro@gmail.com` (`Google AI Pro`, `5h: 100%`, `7d: 14.06%`), `command.data.groups` có `Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen, Orchestrator (Neon/Carbon/Argon)` — giữ sạch `0` dòng code ở mọi Wave để làm `QA (S4 · TESTER)` độc lập.
   - WSL2 `Harness-Antigravity-Test-B`: `bito146pro@gmail.com` (`Antigravity Starter Quota` FREE, `7d: 100%`), `agy models` trả 8 model nhưng `command.data.groups` chỉ trả `Gemini 4 Hydrogen` -> đối chứng thực nghiệm cho `ENTITLEMENT_UNVERIFIED` (`MISSING_FROM_USAGE_QUOTA_GROUP`).
   - WSL2 `Harness-Antigravity-Test-C`: `bitopronhatkaka@gmail.com` (`Google AI Pro`, `5h: 47.03%`, `7d: 5.35%` — nghỉ tuyệt đối `<= 10%`).
   - `Codex Windows (C:\Users\Vinh\.codex)` (`C-Biz`): Workspace `Ctuet` (`BUSINESS / team`, `bito148pro@gmail.com`), `5h: 63%` (**hồi `100%` lúc `09:10:53 +07:00`**), `7d: 63%`, `model/list` trả 8 model live (`gpt-6.2-sol..gpt-5.6-luna`), effort `low..ultra`, `fastSupported: true`.
2. **Chuỗi Subagent Pha 1 đã hoàn tất & truy vết đầy đủ (`readOnlyVerified: true`):**
   - **Stream R1 (`Gemini 4 Neon XHigh`):** `conversationId: 41e79570-e81e-4665-9ff9-9a0db7f1e400` (`437s`) + Phụ lục C80 của Orchestrator.
   - **Stream R2 (`Codex GPT-6.2 Sol XHigh` · Fast `1.5x`):** `threadId: 01a23947-e194-7f50-abce-cec8fe49937c` (`425s`).
   - **Planner (`Gemini 4 Neon High`):** `conversationId: 708f7270-8696-493f-9364-64b3209e8bf1` (`346s`).
   - **Gate 7 Independent Critic (`Codex GPT-6.2 Sol XHigh` · Fast `1.5x`):** R1 (`01a2395c-30bf-78a3-bc79-e045cc5e3240`, `286s`) -> R2 (`01a23966-7f35-7b21-a4f2-939060f09c2a`, `193s`) -> R3 (`01a23974-774d-7a02-bfd2-355d4eba6c71`, `194s`) -> R4 (`01a2397b-66c8-7c51-9641-1eb1d14ca11b`, `134s`, ký **`GATE_7_VERDICT: GATE_7_PASS`**).
3. **Bước tiếp theo ngay khi Owner duyệt 1 lần (`DEC-01..03` + Plan):**
   - Ghi lời phê duyệt của Owner vào `docs/owner-log/2026-12.md`, chuyển banner Plan sang `ACTIVE`, nhận khóa thực thi Pha 2 và chạy tự chủ `Wave 0 -> Wave 1 (1B ∥ 1A->1C->1D + H1-MAINT) -> Wave 2 (2A ∥ 2B + H2-MAINT) -> Wave 3 (3A Host + 3B QA S4 + 3C-1/3C-2 Domain CTO S5 + UAT Guide)`.

## Cập nhật Pha 2 — Wave 0, `reform-w1-reviewer-reassign` R16 & Hotfix `reform-w0-gemini-turn-fix2` R5
- Wave 0 (`ea31cc423cc3203adbf4b5f5522489dcb2fb7c16a82c4b6b1e1d8b67e118e8a7`) và Lane 1B (`9f70399a1004b4560d75320d77d976756aaaf8196c88d3187d4eb0d055550337`) đã tích hợp lên cây chính.
- `reform-w1-reviewer-reassign` R16 (`42075eab3ca3aaa4485ba42847d650d12702bbff05e4247381e2b019107bc8ba`) đã đạt `QA_PASS` R16 (`01a23c61-5819-79e0-90d9-407eb7b6e8b0`) + `CTO_APPROVE` R16 (`01a23c63-a988-7521-96ad-f5f7e6af861e`, `G1–G10` 10/10 PASS) và `company-integrate` thành công lên cây chính; đã chuyển giao reviewer độc lập theo `OL-2026-12-03-A14..A15` cho toàn bộ 4 nhánh Gemini (`reform-w0-gemini-turn-fix2`, `reform-w1-lane1a`, `reform-w1-lane1c`, `reform-w1-lane1d`).
- Chuỗi tiến hóa `reform-w0-gemini-turn-fix2` (`gemini_turn.mjs`):
  - R2 (`bbc2ed38...`) -> R3 (`32e37bb8...`, `stream-json` + `rawVariants` + `--map-user`, `QA_FAIL` R3 `01a23c68...` do dùng chung `/tmp/.ah-resolv-$`) -> R4 (`0b1045fa...`, tách `.ah-resolv.conf` theo lượt, `QA_PASS` R4 `01a23ca6...`, `CTO_REJECT` R4 `01a23ca8...` yêu cầu cô lập ghi giữa 2 lượt cùng UID Linux).
  - **R5 (`1f68b8db026e98d18ff63acf53575a039779e305fac437c409d234fb1a75624e`) — ĐÃ `CTO_APPROVE` (`01a23cc2-75cc-7391-bd61-5a342787c40d`, `G1–G10` 10/10 PASS) & `company-integrate` LÊN CÂY CHÍNH.**

## Mốc PAUSED_HANDOFF an toàn trước khi khởi động lại Windows (`2026-12-04 01:08 +07:00` · `OL-2026-12-04-A01`)

### 1. Các hạng mục ĐÃ TÍCH HỢP (`INTEGRATED`) trên cây chính (`D:\Multi-Agents-Harness`, chưa `git commit`/`git push`)
1. `reform-w0-bootstrap` (`ea31cc423cc3203adbf4b5f5522489dcb2fb7c16a82c4b6b1e1d8b67e118e8a7`) — `QA_PASS` + `CTO_APPROVE` + `INTEGRATED`.
2. `reform-w1-lane1b` (`9f70399a1004b4560d75320d77d976756aaaf8196c88d3187d4eb0d055550337`, `13` tệp: SQLite `v30`, 2-phase JSON↔SQLite ledger, 5 `evidenceClass`, `reliability_analytics`, `WAIT_DEPENDENCY`, `assignment_grant`, `company_merge`) — `QA_PASS` + `CTO_APPROVE` + `INTEGRATED`.
3. `reform-w1-reviewer-reassign` R16 (`42075eab3ca3aaa4485ba42847d650d12702bbff05e4247381e2b019107bc8ba`, `company_merge.mjs`) — `QA_PASS` (`01a23c61...`) + `CTO_APPROVE` (`01a23c63...`, `10/10`) + `INTEGRATED`.
4. `reform-w0-gemini-turn-fix2` R5 (`1f68b8db026e98d18ff63acf53575a039779e305fac437c409d234fb1a75624e`, `gemini_turn.mjs` cô lập mount namespace `/tmp` + `$HOME` theo từng lượt cùng UID) — `QA_PASS` (`01a23cb8...`) + `CTO_APPROVE` (`01a23cc2...`, `10/10`) + `INTEGRATED`.

### 2. Các nhánh ảo đang mở (`OPEN` · `incompleteIntent: false` · bảo toàn 100% không xóa/rollback)
| Ticket / Nhánh ảo | Revision / Trạng thái | AssignmentGrant (`consumed/max`) | QA / Remediation Ledger |
|---|---|---|---|
| `reform-w1-lane1a` (`agents/branches/feature/lane2-w1-lane1a-business-graph/gemini-4-neon-xhigh`) | **R2 `b4270060e1ba0e63915eecf586b1b2823226fd157a1603ed1df587427e39f0cd`** (`BUSINESS_SPECIFICATION.md` 1683 dòng / 36 nguồn / 36 REQ + `build_architecture_graph.mjs` 592 dòng, Host `GRAPH-01..05` PASS, `0` new `BR-026`) | `w1-1a-s3=4/4` · `w1-1a-s4-codex=2/4` · `w1-1a-s5=0/4` · **`consecutiveQaFails=2` · `escalationLocked=true`** | **QA R1 `QA_FAIL`** (`01a23d04...`, [`qa-s4-r1.md`](../reviews/2026-12-03-reform-w1-lane1a-qa-s4-r1.md)) -> Ledger `W1-1A-QA-R1-F01-F04` (`strategy-1-4cd56bf0: QA_FAIL`) -> **QA R2 `QA_FAIL`** (`01a23d11...`, [`qa-s4-r2.md`](../reviews/2026-12-03-reform-w1-lane1a-qa-s4-r2.md)): **`F-03 CLOSED`**, còn 3 ca biên mở **`F-01`** (`acIds: [null]` bị `String(null)->"null"` ở dòng 500), **`F-02`** (`OL-2026-12-01-A01` Phase 0 mở nhầm `REQ-MP-33` ở dòng 511), **`F-04`** (`gate7AuditRef: "AGENTS.md"` vượt qua kiểm tra bằng chứng Gate 7 ở dòng 551). **Chạm `Escalation Cap = 2` -> chuyển Domain CTO S5 (`wave1_gemini_1a`, `codex:gpt-6.2-sol-xhigh-cto`) phân xử (`company-arbitrate`).** |
| `reform-w1-lane1c` (`agents/branches/feature/lane3-w1-lane1c-capability-pool/gemini-4-neon-high`) | Chưa harvest (lượt `W1-1C-turn1` đang chạy trong `tmpfs` cô lập WSL2 đã dừng an toàn ở ~150s, không chạm cây nguồn hay nhánh) | `w1-1c-s3=2/4` · `w1-1c-s4-codex=0/4` · `w1-1c-s5=0/4` (`qaFails=0`) | Chưa vào QA; chờ chạy 1 lượt hoàn chỉnh `w1-1c-s3` sau khi khởi động lại. |
| `reform-w1-lane1d` (`agents/branches/feature/lane4-w1-lane1d-react-ui/gemini-4-neon-high`) | Khởi tạo sạch, chưa chạy Executor | `w1-1d-s3=0/4` · `w1-1d-s4-codex=0/4` · `w1-1d-s5=0/4` (`qaFails=0`) | Chưa vào QA; chờ chạy sau/nối tiếp `1C`. |

### 3. Trạng thái phụ thuộc, tài nguyên & bảo toàn
- **Neo khóa Pre-H1 (`H1-MAINT`):** CHƯA niêm phong (`docs/architecture/business-graph.json` và `agents/branches/.control/h1_governance_sealed.json` chưa tồn tại — đúng thứ tự để hoàn tất 3 nhánh pre-H1 `1A`, `1C`, `1D` trước khi đóng niêm phong `H1-MAINT` và mở post-H1 `Wave 2 (2A ∥ 2B) -> H2-MAINT -> Wave 3`).
- **Credential & Script điều phối đã lưu bền vững:** `C:\Users\Vinh\.gemini\antigravity\brain\61a798f5-522b-40ff-8f1f-d6aa78ff86e9\scratch\w1_company_credentials.json` & `run_wave1_pipeline_and_h1.mjs`.
- **Quota gần nhất trước khi dừng (`2026-12-04 01:01 +07:00`):** `G-Ultra` `5h = 68.95%` / `7d = 45.79%`; `Codex Business` `5h = 53%` (hồi `100%` lúc `04:04:52 +07:00`) / `7d = 93%`.
- **Xác minh tài sản bất biến (`4/4 MATCH`):** `br026_legacy_baseline.json` (`6BF581DF...`), `2026-12-02-phase3-hybrid-ux-prototype.html` (`9141A46C...`), 2 tệp `X29-A` (`852D0B7B...`, `D8F7AC40...`).

### 4. Thứ tự nối việc CHÍNH XÁC sau khi khởi động lại Windows
1. Đọc lại `docs/STATUS.md`, `docs/CONTEXT_CONTINUITY.md`, tệp handoff này và đo nhanh live quota (`G-Ultra` & `Codex Business`, sàn `>= 20%`).
2. **Xử lý `reform-w1-lane1a` theo Chốt 3 (`Escalation Cap = 2`):** Chạy **Domain CTO S5 (`wave1_gemini_1a`, `codex:gpt-6.2-sol-xhigh-cto`, `w1-1a-s5` `0/4`)** phân xử 3 ca biên còn mở `F-01`, `F-02`, `F-04` trên R2 (`b4270060...`) bằng `company-arbitrate` (`RETURN_TO_FIX`, mở thêm 1 lượt sửa + ghi nhận RCA Checkpoint vào Remediation Ledger, sửa dứt điểm `F-01/F-02/F-04` trên `build_architecture_graph.mjs` < 600 dòng, QA R3 -> CTO Approve -> `company-integrate`).
3. Hoàn tất **`reform-w1-lane1c`** (`w1-1c-s3` còn `2` lượt -> Host verify -> `QA S4` -> `Domain CTO S5` -> `company-integrate`) và **`reform-w1-lane1d`** (`w1-1d-s3` còn `4` lượt -> `tsc`/`vite`/JSCC -> `QA S4` -> `Domain CTO S5` -> `company-integrate`) — song song hóa chỉ đọc `QA S4` với lượt Gemini kế tiếp (không ghi lên `ROOT` trong lúc `gemini_turn.mjs` đang chạy).
4. Chạy **`H1-MAINT`**: sinh 4 đồ thị (`code-graph`, `domain-graph`, `source-catalog`, `business-graph`), ghi `agents/branches/.control/h1_governance_sealed.json`, kiểm chứng `ERR_BOOTSTRAP_PERMANENTLY_SEALED`, bổ sung bảng `plan-coverage` vào Plan `2026-12-03` để `--verify-plan` xanh.
5. Chạy song song **`Wave 2` (`Lane 2A` trên Codex ∥ `Lane 2B` trên G-Ultra) -> `H2-MAINT` -> `Wave 3` (`3A` Host + `k=3` Live LLM Evals + `3B/3C` Cross-Provider QA/CTO + Hướng dẫn nghiệm thu Owner UAT + Báo cáo sẵn sàng Đồ án 4 Unity Dedicated Server)**.


## Mốc PAUSED_QUOTA_WAIT (`CODEX_CREDITS_DEPLETED` · `2026-12-04 03:57 +07:00` · `OL-2026-12-04-A02`)

### 1. Live Telemetry xác minh trực tiếp (`03:51–03:56 +07:00`)
- **`Codex Business` (`C:\Users\Vinh\.codex` · Workspace `Ctuet` · `planType: team`):**
  - `ordinaryUsageAllowed: false`, `quotaState: "CREDITS_EXHAUSTED"`, `rateLimitReachedType: "workspace_member_credits_depleted"`.
  - **`5h = 0%`** (mốc hồi: **`2026-12-04 06:25:16 +07:00`** / `2026-12-03T23:25:16Z`).
  - **`7d = 71%`** còn lại (`resetAtUtc: 2026-12-10T11:24:17Z`).
- **`Gemini Ultra` (`G-Ultra` · WSL2 `Harness-Antigravity-Test-X38-D`):**
  - **`7d = 40.31%`** còn lại (`reset_time: 2026-12-10T00:10:44Z`) — bảo toàn cho **Đồ án 4 Unity Dedicated Server** (hạn Chủ nhật `06/12/2026`).
  - **`5h = 48.97%`** (hồi `100%` lúc **`03:58:58 +07:00`**).

### 2. Trạng thái 3 nhánh ảo Pre-H1 đang mở (`OPEN` · chưa niêm phong `H1-MAINT`)
| Ticket / Nhánh ảo | Revision mới nhất & Xác minh Host | AssignmentGrant & Trạng thái QA/CTO |
|---|---|---|
| `reform-w1-lane1a` (`agents/branches/feature/lane2-w1-lane1a-business-graph/gemini-4-neon-xhigh`) | **R6 `821aa382d7f506509a7e91479412bcfc0da95d1833a7debe3cd8717fbac94f0f`** (`conversationId: 3093baeb-ec15-4791-8233-76238b536c5e`, `build_architecture_graph.mjs` **`599` dòng `< 600`**, `VERIFY_W1_1A_R5_ALL_PASSED` đóng đủ 3 ca R5: fenced code block `REQ-EXAMPLE`, `and never open`, `finalSha256` bắt buộc 64-hex; `test_phase2_architecture_graph.mjs` PASS; `0` JSCC blocker) | Grant `grant-reform-w1-lane1a-1fb8e223da42` (`11/12` S3, `5/12` S4, `2/12` S5; `escalationLocked: false`, `consecutiveQaFails: 0`, reviewer đã rebind sẵn). **Sẵn sàng chạy `QA S4 R6` (`codex:gpt-6.2-astra-high-qa`) ngay khi có Codex.** |
| `reform-w1-lane1d` (`agents/branches/feature/lane4-w1-lane1d-react-ui/gemini-4-neon-high`) | **R2 `c7bcfaa7368f5e011dd637c06ec396214304c92f98d2e5f6219228ee358186ab`** (`conversationId: af5cab4e-90e3-4696-a443-5a65ed6f1ab3`, `tsc --noEmit` `exit 0`, `vite build` `exit 0`, 8/8 tệp `< 800` dòng, `0` `any`, `0` new `BR-026`, đóng `F-01..F-04`) | Grant `grant-reform-w1-lane1d-025dbdadaa5c` (`2/4` S3, `2/4` S4, `0/4` S5; `consecutiveQaFails: 1`). **Sẵn sàng chạy `QA S4 R2` (`codex:gpt-6.2-astra-high-qa`) ngay khi có Codex.** |
| `reform-w1-lane1c` (`agents/branches/feature/lane3-w1-lane1c-capability-pool/gemini-4-neon-high`) | **R2 `2485e6bb7e9cd81838d4bfabb528428399e88ed369929589c0b5787996ffad7b`** (`16/16` Phase 2 PASS, `verify_w1_1c_r2.mjs` PASS) | Grant `grant-reform-w1-lane1c-0d5e0f54712b` (`6/6` S3, `2/6` S4, `0/6` S5). Đã lưu báo cáo [`2026-12-04-reform-w1-lane1c-qa-s4-r2.md`](../reviews/2026-12-04-reform-w1-lane1c-qa-s4-r2.md) (`01a23d9c-7bf0-74f0-a207-fabd98f019e6`) & ghi `company-qa FAIL` (`F-02`/`F-05` CLOSED; còn `F-01`, `F-03`, `F-04`, `F-06`, `F-07` -> **`Escalation Cap = 2`**). **Chờ `Domain CTO S5` (`codex:gpt-6.2-sol-xhigh-cto`) phân xử `RETURN_TO_FIX` + tăng grant `6 -> 8` + sửa R3.** |

### 3. Trình tự nối tiếp NGAY KHI Codex có hạn mức trở lại (đổi nick Codex hoặc sau `06:25:16 +07:00`)
1. Đo 1 lần `probeCodexUsageLive` xác nhận `ordinaryUsageAllowed: true` & `5h >= 20%`.
2. Chạy song song 3 lượt đọc Codex: **`QA 1A R6`** (`821aa382...`) ∥ **`QA 1D R2`** (`c7bcfaa7...`) ∥ **`CTO Arbitrate 1C R2`** (`2485e6bb...`, `RETURN_TO_FIX` cho `F-01/F-03/F-04/F-06/F-07`; tách phần nối `broker` ở `orchestration_runtime.mjs:1968` sang Lane 2A, bổ sung module-level lease queue dự phòng trong `global_account_pool_service.mjs` ở Lane 1C R3).
3. Chạy **`1C R3`** (`Gemini 4 Neon High`, 1 lượt cuối) -> **`QA 1C R3`** -> **`Domain CTO S5` + `company-integrate` theo đúng thứ tự `1C -> 1D -> 1A`** -> niêm phong **`H1-MAINT`**.
4. Chạy **100% CODEX-FIRST (`OL-2026-12-04-A02`)**: **`Wave 2 (Lane 2A ∥ Lane 2B)`** trên `Codex GPT-6.2 Sol XHigh` (QA `codex:gpt-6.2-astra-high-qa`, Domain CTO S5 `gemini:gemini-4-neon-xhigh-cto`) -> **`H2-MAINT`** -> **`Wave 3 (3A Host + k=3 Live LLM Codex + 3B/3C Cross-Provider Audits)`** -> Hướng dẫn nghiệm thu Owner UAT & Báo cáo sẵn sàng Đồ án 4 Unity Dedicated Server.


## Cập nhật Wave 1 Closeout (`2026-12-04 07:46 +07:00` · `OL-2026-12-04-A03`)
- **`reform-w1-lane1c` (`R4 = 7c1ec5167f161dbe71cfdd1fe0e2d03956ff54fca7a257a5b2292774fd2f22f0`):** Đạt **`QA_PASS`** độc lập ([`2026-12-04-reform-w1-lane1c-qa-s4-r4.md`](../reviews/2026-12-04-reform-w1-lane1c-qa-s4-r4.md), `threadId: 01a23e7b-d8c0-7ab1-8295-1c69e41c499d`, đóng trọn 7/7 finding `F-01..F-07`, chiến lược `3/5` trong hạn mức, `16/16` Phase 2 PASS, `0` JSCC blocker) + bổ sung bằng chứng thực nghiệm CLI thật trên đúng R4 (Codex `codex.exe` thật + WSL2 `Harness-Antigravity-Test-X38-D` Ultra & `Harness-Antigravity-Test-B` Free -> pool `AVAILABLE` vs `ENTITLEMENT_UNVERIFIED` vs `POLICY_BLOCKED`) để trình Domain CTO S5 ký `CTO_APPROVE` & `company-integrate`.
- **`reform-w1-lane1d` (`R3 = bb9b83d7055e8cc122e07dfb2955c7a338070102957500d6299dfb6b5b02ef56`):** Đạt **`QA_PASS`** độc lập ([`2026-12-04-reform-w1-lane1d-qa-s4-r3.md`](../reviews/2026-12-04-reform-w1-lane1d-qa-s4-r3.md), `threadId: 01a23e76-c7de-7c23-92c7-af35e972c821`, đóng trọn 4/4 finding `F-01..F-04`, chiến lược `2/5` trong hạn mức, `tsc --noEmit exit 0`, `vite build exit 0`, `8/8` tệp `< 800` dòng, `0` explicit `any`, `0` JSCC blocker, `0/0` secrets), đã đồng bộ `STATUS.md` & hồ sơ handoff này cho `G8` để Domain CTO S5 ký `CTO_APPROVE` & `company-integrate`.
- **`reform-w1-lane1a` (`R6 = 821aa382d7f506509a7e91479412bcfc0da95d1833a7debe3cd8717fbac94f0f`):** Chạm trần `5/5` chiến lược (`F-02`/`F-03` CLOSED, 36 nguồn/36 REQ/599 dòng, còn 2 ca biên rất hẹp `F-01` `~~~` trong ```` ```text ```` và `F-04` dấu cách dư cuối hash 64-hex hợp lệ); Domain CTO S5 đã ban hành phán quyết **`ESCALATE_OWNER`** ([`2026-12-04-reform-w1-lane1a-cto-arbitrate-r6-escalate.md`](../reviews/2026-12-04-reform-w1-lane1a-cto-arbitrate-r6-escalate.md), `threadId: 01a23e64-5095-7ad2-8c09-a2f6396b6312`), bảo toàn bộ đếm không reset để trình Owner chọn Phương án A hoặc B sau khi hoàn tất tích hợp `1C` và `1D`.

### Đã tích hợp hoàn tất `1C` & `1D` lên cây chính (`2026-12-04 07:57 +07:00`)
- **`reform-w1-lane1d` (`bb9b83d7055e8cc122e07dfb2955c7a338070102957500d6299dfb6b5b02ef56`):** **`INTEGRATED`** (`QA_PASS` `01a23e76...` + `CTO_APPROVE` `01a23e86-90b5...` 10/10 G1–G10).
- **`reform-w1-lane1c` (`7c1ec5167f161dbe71cfdd1fe0e2d03956ff54fca7a257a5b2292774fd2f22f0`):** **`INTEGRATED`** (`QA_PASS` `01a23e8a...` gắn log CLI thật `7df835f4...` + `CTO_APPROVE` `01a23e8b...` 10/10 G1–G10).
- **Còn duy nhất `reform-w1-lane1a` (`R6 = 821aa382...`, `5/5` chiến lược):** Chờ Owner chọn Phương án A hoặc Phương án B theo [`2026-12-04-reform-w1-lane1a-cto-arbitrate-r6-escalate.md`](../reviews/2026-12-04-reform-w1-lane1a-cto-arbitrate-r6-escalate.md) trước khi niêm phong `H1-MAINT` và mở `Wave 2 (2A || 2B)` 100% CODEX-FIRST.

### Ngoại lệ riêng từ Owner cho `Lane 1A R7` (`2026-12-04 08:07 +07:00` · `OL-2026-12-04-A04`)
- **Quyết định Owner (Phương án A):** Phê duyệt đúng 1 chiến lược khắc phục bổ sung R7 cho `reform-w1-lane1a` (giữ nguyên toàn bộ lịch sử `5/5` chiến lược trước đó, không đặt lại bộ đếm, không đổi anti-loop policy toàn hệ thống, không dùng `OWNER_DIRECT_OVERRIDE`).
- **Phạm vi R7:** (1) `F-01` quản lý trạng thái Markdown fence theo ký tự mở và độ dài dấu mở, chỉ đóng khi cùng loại ký tự, đủ độ dài và không có nội dung không hợp lệ theo sau; (2) `F-04` kiểm kiểu chuỗi, độ dài đúng 64 ký tự và định dạng hex trực tiếp trên giá trị `finalSha256` nguyên gốc trước chuẩn hóa và đối chiếu mã băm báo cáo thật.
- **Chuỗi tiếp theo sau R7:** Kiểm thử tất định Host → `QA S4 R7` → `Domain CTO S5` → `company-integrate 1A` → niêm phong `H1-MAINT` → `Wave 2 (2A || 2B)` 100% CODEX-FIRST → `H2-MAINT` → `Wave 3` → Owner UAT.

- **Lane 1A R8 (`3ef26f25757edf2b5f4843242ecbda2cd1939c69635a6ffd84157f4a1784ea91` · `OL-2026-12-04-A05`):** Đã chứng minh RED trên R7 (`C:\Users\Vinh\.gemini\antigravity\brain\61a798f5-522b-40ff-8f1f-d6aa78ff86e9\scratch\w1_1a_r7_red_repro.log`) -> GREEN trên R8 (`VERIFY_W1_1A_R5/R7/R8`, `598` dòng `< 600`, `0` JSCC blocker, `0/0` secrets), đạt `QA_PASS` (`docs/reviews/2026-12-04-reform-w1-lane1a-qa-s4-r8.md`, `01a23eae...`) + `CTO_APPROVE` (`docs/reviews/2026-12-04-reform-w1-lane1a-cto-s5-approve.md`, `01a23eb5...`, 10/10) và **`company-integrate` LÊN CÂY CHÍNH**.

## Mốc NIÊM PHONG `H1-MAINT` & `PAUSED_QUOTA_WAIT` WAVE 2 (`2026-12-04 09:29 +07:00` · `OL-2026-12-04-A05`)

### 1. Hoàn tất 7/7 Pre-H1 & Niêm phong vĩnh viễn `H1-MAINT` (`08:42 +07:00`)
- 7/7 vé Pre-H1 đã `INTEGRATED` trên cây chính (`reform-w0-bootstrap`, `reform-w1-lane1b`, `reform-w1-reviewer-reassign` R16, `reform-w0-gemini-turn-fix2` R5, `reform-w1-lane1d` R3, `reform-w1-lane1c` R4, `reform-w1-lane1a` R8).
- 4 đồ thị kiến trúc đã sinh & xác minh `0` drift (`75` code nodes, `207` edges, `36` businessNodes, `businessGraphSha256: ae06a6d4d47bd71ac3e802d896d91f06f1985fe66e9765eb670a4e927bd17533`).
- Đã ghi niêm phong vĩnh viễn `agents/branches/.control/h1_governance_sealed.json` và kiểm chứng `ERR_BOOTSTRAP_PERMANENTLY_SEALED = true`; Plan `2026-12-03` đã nhúng khối ```` ```json plan-coverage ```` (`29/29` REQ PASS).

### 2. Trạng thái Wave 2 (`100% CODEX-FIRST` · Post-H1 `bootstrapRequested: false`)
- **Credentials:** `C:\Users\Vinh\.gemini\antigravity\brain\61a798f5-522b-40ff-8f1f-d6aa78ff86e9\scratch\w2_company_credentials.json`.
| Ticket / Nhánh ảo | Revision & Xác minh Host | Grant & Trạng thái QA/CTO |
|---|---|---|
| `reform-w2-lane2b` (`agents/branches/feature/lane2-w2-lane2b-rules-and-tests/codex-gpt-6.2-sol-xhigh`, 25 tệp: 20 Markdown `DEC-01` + 3 suite mới `325/590/465` dòng `< 600` + 2 suite cập nhật `v30`) | **R2 `ae61171791a7afd8a7a0e4b6513c7684e457c4188eadab8d8e8fff98e4c9fede`** — **HOST VERIFY PASS 100%** (kèm mô phỏng `build_architecture_graph.mjs` trên overlay cho 20 tệp luật cập nhật; log SHA `fa8d6bf7...`; `0` JSCC blocker, `0` new `BR-026`, `0/0` secrets) | Grant `grant-reform-w2-lane2b-69cae10be3ae` (`w2-2b-s3 = 3/6`, `w2-2b-s4 = 1/6`, `w2-2b-s5 = 0/6`, `qaFails = 0`). **Sẵn sàng chạy `QA-2B-R1` (`codex:gpt-6.2-astra-high-qa`) ngay khi có Codex.** |
| `reform-w2-lane2a` (`agents/branches/feature/lane1-w2-lane2a-runtime-and-scripts/codex-gpt-6.2-sol-xhigh`, 9 tệp runtime & `.agents/` scripts gồm nối `1C F-07` `broker`) | **R1 `98ac6221651b8bfbc1513787997796bacd6c27b488e09986b1a9958d31da37ae`** (`44/44` Host PASS) -> `QA-2A-R1` (`01a23ed6...`, [`2026-12-04-reform-w2-lane2a-qa-s4-r1.md`](../reviews/2026-12-04-reform-w2-lane2a-qa-s4-r1.md)) trả `QA_FAIL` với 6 finding rõ ràng (`F-01..F-06`) | Grant `grant-reform-w2-lane2a-cded1de2e527` (`w2-2a-s3 = 3/6`, `w2-2a-s4 = 1/6`, `w2-2a-s5 = 0/6`, `qaFails = 1`). Đã đăng ký **Strategy #1 (`1/5`: `strategy-1-f482d262`)**. **Sẵn sàng chạy `W2-2A-R2` (`codex:gpt-6.2-sol-xhigh`) đóng `F-01..F-06` -> Host verify -> `QA-2A-R2`.** |

### 3. Live Quota lúc tạm dừng (`09:28 +07:00`) & Thứ tự nối tiếp
- **`Codex Business` (`C:\Users\Vinh\.codex`, `planType: team`):** **`5h = 0%`** (`usedPercent: 100%`, `workspace_owner_credits_depleted`, mốc hồi **`2026-12-04 13:18:27 +07:00`**), **`7d = 71%`** (`usedPercent: 29%`). Không có profile Codex thứ hai trên đĩa (`%LOCALAPPDATA%\AH\profiles` rỗng).
- **`Gemini Ultra` (`Harness-Antigravity-Test-X38-D`):** `5h = 85.06%`, **`7d = 38.47%`** (bảo toàn cho Đồ án 4 Unity & cross-provider CTO S5 `2A/2B/3C-1`).
- **`Gemini Pro A` (`Harness-Antigravity-Test-A`):** `5h = 100%`, `7d = 11.72%` (sát sàn 10%).
- **Nối tiếp NGAY KHI Owner đổi tài khoản Codex hoặc sau `13:18:27 +07:00`:**
  1. Chạy song song **`W2-2A-R2`** (Codex Sol XHigh đóng `F-01..F-06`) ∥ **`QA-2B-R1`** (Codex Astra High kiểm `ae611717...`) -> Host verify `2A R2` -> **`QA-2A-R2`** -> tới khi cả `2A` & `2B` ký **`QA_PASS`**.
  2. Đồng bộ `STATUS.md` & `handoff` -> chạy Cross-Provider **Domain CTO S5 (`Gemini 4 Neon XHigh`)** duyệt & `company-integrate` cả **`2A`** & **`2B`** lên cây chính -> chạy **`H2-MAINT`** (sinh 4 đồ thị + kiểm 0 drift + `tsc`/`vite`/JSCC/secrets + khóa `candidateRevision`).
  3. Chạy **`Wave 3A`** (Host full 32 suites + `reliability_analytics --discover-unknown-patterns` + `k=3` 9 lượt Live LLM trên Codex + Real Server Unmocked + Playwright Edge Desktop/Mobile + Clean-Room Portable + `acceptance_evidence_gate --verify-artifacts` 16 ACs / 5 `evidenceClass`) -> **`3C-2` (Codex CTO)** & **`3C-1` (Gemini CTO)** -> Hướng dẫn UAT + Báo cáo sẵn sàng Đồ án 4 Unity + Hướng dẫn tích hợp Rules/Skills.

### 4. Cập nhật nối tiếp theo `OL-2026-12-04-A06` (`10:02 +07:00`)
- **`reform-w2-lane2a` (`R3 = 7a19e52c4e1cbbdc9265291b0b797f70bb41e6aedd212dec224ff33e92fa6bd1`):** Đã qua phân xử Chốt 3 CTO S5 (`1d678b27...`, `docs/reviews/2026-12-04-reform-w2-lane2a-cto-arbitrate-r2.md`) -> `W2-2A-R3` đóng nốt `F-06` -> Host Verify PASS (`44/44` + `F06_HOST_REPRO_PASS calls=1`, log SHA `400b8dcc...`, 2 coordinator `< 600` dòng, `0` JSCC blocker, `0/0` secrets) -> **`QA_PASS`** (`01a23efd-cc76-7cb1-a777-db2478cffec2`, [`docs/reviews/2026-12-04-reform-w2-lane2a-qa-s4-r3.md`](../reviews/2026-12-04-reform-w2-lane2a-qa-s4-r3.md)) -> sẵn sàng Cross-Provider **Domain CTO S5 (`Gemini 4 Neon XHigh`)** chấm `G1–G10` & `company-integrate`.
- **Lane 2A (`7a19e52c...`):** `CTO_APPROVE` (`eede670c...`) + **`INTEGRATED`**.
- **Hotfix `worker_supervisor.mjs` (`2b4a6ca7...`):** `QA_PASS` + `CTO_APPROVE` + **`INTEGRATED`**.
- **Hotfix `reform-w2-hotfix-v30-and-legacy-compat` (`84925789ec18c62e1dca5feb000f475bb9bdea926bab64260d854daec2768c4a`):** `QA_PASS` (`01a23f33-0ee3-7f33-abc8-5a9f83864849`) + `CTO_APPROVE` (`663950fe-a1e3-4d98-b97f-fb51c5aa3fb8`) + **`INTEGRATED`**.
- **Lane 2B R5 (`aa474a58a7905c6a8a22ef9849e51f9ee4768fcbb0da59a231cc8fae95d09177`):** `QA_PASS` R3 (`01a23f37-3da6-79b0-b1f8-cd3dfbbffd35`, đóng trọn `F-01..F-03`, 92/92 PASS) -> Cross-Provider Gemini CTO S5 (`1c815f2a...`) `CTO_APPROVE` -> **`INTEGRATED`** -> **`H2-MAINT`** (`0` drift).

### 5. Hoàn tất Wave 3 & Chốt Bàn giao Owner UAT (`2026-12-04 13:48 +07:00` · `READY_FOR_OWNER_UAT`)
- **`reform-w3-legacy-ui-test-fixtures` R6 (`21d12f6b70e39e20badb3952e2a368685de8ef412cca4b5334daf08c53862ed3`):** `QA_PASS` R2 (`codex:gpt-6.2-astra-high-qa`, đóng `F-01`) + Cross-Provider Gemini CTO S5 (`098c431e...`) `CTO_APPROVE` + **`INTEGRATED`**.
- **FINAL Frozen `candidateRevision`:** **`b778ee54d9614fc8a92d4e28631758918de8b10a5ff71a624bebd566c2bd8dec`** (`193` tệp, `businessGraphSha256: 0aff858c1325f6cb0fb5f1a727fecd6b9a5305b514a1cba2aad4a7d7f8c629d9`).
- **Toàn bộ 7 log bằng chứng đã khóa trên `b778ee54...`:**
  - `32/32` suite (`386/386` PASS) + E2E `16/16` online + `16/16` offline (`0` fail, `0` skip).
  - Clean-Room Portable + Playwright Edge Desktop (`1440×900`) & Mobile (`390×844`) cùng `packageSha256: 6d96539004e7345c6a4331d46d0e7e47a5d723e868512e90f1f04d00e9d6c41a` (`0 node_modules`, `0 .pyc`, `0` error).
  - `acceptance_evidence_gate.mjs --verify-artifacts`: **16/16 AC bắt buộc Gate 5 GREEN (`exit 0`, `verified: true`) + 13/13 `preservedReqIds` + 3/3 RED fail-closed (`exit 1`)**, giữ 3 mục `UAT-OWNER-01..03` ở `OWNER_UAT_PENDING`.
  - `9/9` Plan §A.2 (`min = 9/10`, Trial-1 qua thật `--verify-plan` `3/3`) & `3/3` held-out C# Unity (`9/9/10`, `0` overblocking) gắn đúng nhãn `BOUNDED_SCENARIO_SAMPLE_ONLY` (0 ngoại suy 90% toàn cục).
- **Wave 3B/3C Sign-offs & Chốt 3:** [`docs/reviews/2026-12-03-reform-qa-s4.md`](../reviews/2026-12-03-reform-qa-s4.md), [`docs/reviews/2026-12-03-reform-cto-s5-codex-domains.md`](../reviews/2026-12-03-reform-cto-s5-codex-domains.md) (`CTO_APPROVE`), [`docs/reviews/2026-12-03-reform-cto-s5-gemini-domains.md`](../reviews/2026-12-03-reform-cto-s5-gemini-domains.md) (`0` lỗi sản phẩm; 4 `ADVISORY` ghi tại `docs/RISK_REGISTER.md` `ADV-REF-01..04`).
- **Hướng dẫn nghiệm thu Owner UAT & Báo cáo sẵn sàng Đồ án 4 Unity:** [`docs/owner_review/2026-12-03-huong-dan-nghiem-thu-cai-to-agent-va-model-dong.md`](../owner_review/2026-12-03-huong-dan-nghiem-thu-cai-to-agent-va-model-dong.md).
