---
name: agent-orchestrate
description: Điều phối ticket Company, giao Planner và Research, phân công Lead, nhận kết quả QA và lệnh CTO, theo dõi ngân sách và bàn giao.
---

# Agent Orchestrate (Điều phối đa-agent — Unity 6 & Plastic SCM)

- **Author:** Antigravity (`Gemini 4 Argon`) — viết ngày 2026-11-22, cập nhật M1.5 ngày 2026-11-26 theo quyết định owner `OL-2026-11-22-A01`..`A12` và `OL-2026-11-26-A01`..`A07`.
- **SOURCE:** `project-local` · **QUALIFICATION_STATUS:** `PILOT` (kiểm định 4 bước `SG-04` tại `docs/reviews/2026-11-22-agent-skills-sg04-audit.md`).
- **Luật canonical ràng buộc:** `AGENTS.md`, `.agents/rules/control-plane-governance.md` (`CPG-01..04`), `.agents/rules/company-workflow.md`, `.agents/rules/team-workflow.md` (`TW-01..14`), `.agents/rules/codex-execution-contract.md` (`CE-00..10`), `.agents/rules/review-scorecard.md` (`RS-01..05`). Luật thắng skill.
- **Skill con phối hợp:** `agent-plan`, `agent-research`, `agent-plan-executor`, `agent-handoff`, `agent-review-scorecard`, `agent-scorecard-repair`, `vietnamese-code-comments`.

## 0. Khởi động phiên Orchestrator & Tự đối soát đĩa (Không làm từ trí nhớ)

1. Đọc `AGENTS.md` → `docs/STATUS.md` (`## Đang làm`) → handoff của task trong `docs/handoff/` → plan `ACTIVE` trong `docs/plans/` → grep `docs/owner-log/` (tháng này và tháng trước) theo tên file handoff/plan (`TW-04`).
2. Ghi nguyên văn mọi lời owner vào `docs/owner-log/YYYY-MM.md` **ngay trong cùng lượt, trước khi làm tiếp** (`owner-dialogue-log.md` OL-02). Chữ định danh: `C` Claude, `X` Codex, `A` Antigravity/Gemini.
3. Chạy `node .agents/skills/agent-orchestrate/scripts/manage_virtual_branch.mjs reconcile --all` để kiểm tra xem có báo cáo `docs/research/**` hoặc nhánh `agents/branches/**` nào đã ghi xong trên đĩa trước khi phiên chat cũ bị đứt hay không (tránh lỗi handoff ghi `"Chưa gọi Gemini"` trong khi báo cáo đã hoàn tất trên đĩa).
4. Chạy `cm status --short` để lấy baseline Plastic SCM (`PL-05`) và cập nhật mục `## Ảnh chụp trạng thái` của `docs/STATUS.md` khi nhận hoặc mở lại khóa (`TW-02`).

## 1. Cổng duyệt Bảng phân công 2 pha (`Pre-Dispatch Assignment Gate` — `OL-2026-11-26-A02..A06`)

1. **Cấm gọi bất kỳ agent nào trước khi Owner duyệt Bảng phân công trong chat:**
   - **Pha 1 (Discovery — Chỉ đọc):** Trình Bảng phân công Pha 1 trong chat (chỉ mở `RESEARCHER = Gemini 4 Neon (High)` hoặc `PLANNER` chỉ đọc), chờ Owner duyệt rồi đăng ký Grant qua `assignment_grant.mjs` trước khi gọi `run_research.mjs`.
   - **Pha 2 (Execution — Sau khi có Plan ACTIVE & Gate 7):** Trình Bảng phân công Pha 2 theo đúng **Tháp Phân Tầng & Tối Ưu Quota (`CPG-02`)**:
     - **Ba Đinh Ghim Cố Định:** `EXECUTOR (Coding)` = luôn là **`Codex gpt-6.2-sol (high)`** (kể cả khi chia nhiều worker `-w1..-w5` trong 1 lane); `RESEARCHER` = luôn là **`Gemini 4 Neon (High)`**; `COMMENTER (C#)` = luôn là **`Gemini 4 Hydrogen (High)`**.
     - **Tầng 1 (Tư duy cốt lõi — Gemini):** `PLANNER / ARCHITECT / BA`, `CHIEF CTO` dùng `Gemini 4 Neon (High / XHigh)` hoặc `Gemini 4 Argon (Medium / High)` (Argon dùng tới hết `29/11/2026`; từ `30/11/2026` `Argon Sunset Watchdog` tự ngắt và chuyển sang `Gemini 4 Neon (XHigh)`). `Gemini 4 Carbon` bị khóa `OWNER-LOCKED` (chỉ mở khi Owner yêu cầu đích danh).
     - **Tầng 2 (Reasoning kỹ thuật cao phía Codex):** `TECH LEAD` chi tiết hóa hợp đồng/schema, giải quyết bài toán kỹ thuật khó hoặc `TESTER / REVIEWER kỹ thuật sâu` dùng **`Codex gpt-6.2-sol (xhigh)`** hoặc **`Codex gpt-6.2-astra (medium)`** (`high` chỉ khi cực kỳ phức tạp).
2. **Cấp phát Assignment Grant đã duyệt:**
   ```powershell
   node .agents/skills/agent-orchestrate/scripts/assignment_grant.mjs issue <grant-spec.json>
   ```

## 2. Điều phối Subagent trên `agents/branches/` và Đổi Slot `Business <-> Personal` khi hết Quota

1. **Khởi tạo nhánh ảo bằng script chuẩn (`TW-11`):**
   - Với Company Mode dùng `company-init <branch> <grant.json>`. Với Direct Mode dùng `init <branch> [files...]`.
   - Chỉ `ORCHESTRATOR` giữ dòng khóa `IN_PROGRESS` trong `docs/STATUS.md`. Subagent chỉ ghi trong thư mục nhánh ảo của mình và ghi báo cáo bàn giao vào `<branch>/BRANCH_HANDOFF.md`.
2. **Gọi phiên có khóa Assignment Grant & Profile Tài khoản:**
   - Truyền `--grant-slot <slotId>` (hoặc `--grant-file <grantPath>`) và `--account-profile <profileDir>` vào `new_codex_thread.mjs`, `resume_codex_thread.mjs` hoặc `run_research.mjs`.
3. **Phục hồi & Tự động đổi Slot `Business <-> Personal` (hoặc đổi Nick) khi gặp `429 / PAUSED_QUOTA` (`OL-2026-11-26-A05`):**
   - Khi một worker gặp mã thoát `3` (`PAUSED_QUOTA`), bên cạnh việc giữ `threadId` trong `BRANCH_MANIFEST.json`, Orchestrator/Harness gọi:
     ```powershell
     node .agents/skills/agent-orchestrate/scripts/manage_virtual_branch.mjs continue-on-new-account <branchPath> --new-account <newSlotId>
     ```
     để đóng gói `CONTINUATION_BUNDLE.json` (chứa diff các file đã sửa xong trên đĩa, bước đang làm dở và hợp đồng gốc), nối `<newSlotId>` vào `authorLineage`, rồi đổi `CODEX_HOME` sang profile của workspace kia (ví dụ từ `acc1-business` sang `acc1-personal` trên cùng tài khoản, hoặc sang `acc2`) để chạy tiếp mà không làm lại từ đầu và vẫn cấm cả 2 slot tự chấm QA/CTO.
4. **Giám sát Tiến trình Chạy nền mỗi 2 phút (`120 giây`) & Tự động xử lý treo (`TW-14`):**
   - Bọc mọi tiến trình dài qua `.agents/skills/agent-orchestrate/scripts/watchdog_runner.mjs` (tự động xử lý `COMPLETED_HUNG_CLEANED` và `STALLED_MID_TASK`).

## 3. Điều phối Gemini `COMMENTER` (`Gemini 4 Hydrogen High`) qua `comment-guard.mjs` (`TW-10`)

Áp dụng bắt buộc sau mọi lượt code C# của Codex (tối đa 5 file `.cs` mỗi lượt):
1. `node Tools/AIControlPlane/comment-guard.mjs snapshot <nhãn> <file1.cs> [file2.cs...]`
2. Giao **`Gemini 4 Hydrogen (High)`** giữ vai `COMMENTER` chỉ thêm/sửa comment theo `VCS-01..10`.
3. `node Tools/AIControlPlane/comment-guard.mjs verify <nhãn>` (phải đạt `code giữ nguyên ở N/N file`).

## 4. Kiểm định QA, Pre-CTO Sync, Trọng tài & Tích hợp (`OL-2026-11-27-A12`)

1. Gom ứng viên vào staging; khi sửa tạo revision mới, áp **Scoped Revision Invalidation**.
2. Mỗi vòng QA lưu báo cáo riêng theo vòng (`docs/reviews/<date>-<slug>-qa-r<N>.md`, nạp skill `.agents/skills/agent-qa-tester/SKILL.md`, truyền đủ `threatTier`, `Frozen Finding Set` và `lockedDecisions`).
3. **Trần cứng Escalation Cap = 2, Single Owner Escalation = 1 / ticket & Cỡ lane `<= 6` file mới (`OL-2026-11-27-A19`):** Giới hạn mỗi lane `<= 6` file mới (lát lớn chia làm 2 lane). Sau tối đa 2 vòng `QA_FAIL` liên tiếp hoặc khi gặp `TRADEOFF_CONFLICT`, `assignment_grant.mjs` khóa cấp lượt `S3/S4`; Orchestrator dừng vòng trả sửa, chuyển CTO chạy `company-arbitrate` hoặc trình 1 bảng ngắn cho Owner chốt. Sau khi Owner đã duyệt lượt cuối và `S4` đã ký `QA_PASS` + `100% TIER_C PASS`, **cấm** mở vòng sửa hay hỏi Owner lần 2 cho ca biên phụ `TIER_A` không mất dữ liệu (CTO bắt buộc ghi `Advisory / Backlog` và ký `CTO_APPROVE`).
4. **Pre-CTO Sync Gate (bắt buộc trước khi gọi `S5` CTO):** Chạy `manage_virtual_branch.mjs company-pre-cto-check <branch> <rev>`, đồng bộ `docs/handoff/` theo đúng revision & số test thực tế, và kiểm `BRANCH_HANDOFF.md` đủ trường `CE-07` theo Track để tránh lãng phí lượt CTO vì `G1/G8`.
5. Khi `TESTER` ký `company-qa PASS` (hoặc CTO phân xử `company-arbitrate ARBITRATED_PASS`) và CTO ký `company-cto APPROVE` trên đúng `candidate_revision`, chạy `company-integrate`. Nếu Owner ra lệnh tích hợp trực tiếp (`OWNER_DIRECT_OVERRIDE`), bắt buộc chạy `company-close-override <branch> <rev> <OL-ID> <receipt.json>` để giải phóng reservation cho lát kế tiếp.
6. Với task giao sản phẩm/ứng dụng chạy được, chạy **Clean-Room Smoke Test** ở thư mục sạch ngoài mã nguồn, xuất `Release Receipt` và bản dễ đọc `docs/owner_review/` (`TW-09`) trình Owner nghiệm thu.
7. **An toàn CLI Windows:** Không dùng PowerShell pipe trần cho tiến trình dài; chạy qua `watchdog_runner.mjs` (đặt `--wall-timeout-ms` khi cần), không dùng `--ignore-user-config --ignore-rules` trên Codex Windows.
