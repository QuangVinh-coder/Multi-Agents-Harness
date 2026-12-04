---
name: agent-orchestrate
description: Điều phối ticket Company, giao Planner và Research, phân công Lead, nhận kết quả QA và lệnh CTO, theo dõi ngân sách và bàn giao.
---

# Agent Orchestrate (Điều phối theo phạm vi và bằng chứng)

- **Author:** Antigravity (`Gemini 4 Argon`) — viết ngày 2026-11-22, cập nhật M1.5 ngày 2026-11-26 theo quyết định owner `OL-2026-11-22-A01`..`A12` và `OL-2026-11-26-A01`..`A07`.
- **SOURCE:** `project-local` · **QUALIFICATION_STATUS:** `PILOT` (kiểm định 4 bước `SG-04` tại `docs/reviews/2026-11-22-agent-skills-sg04-audit.md`).
- **Luật canonical ràng buộc:** `AGENTS.md`, `.agents/rules/control-plane-governance.md` (`CPG-01..04`), `.agents/rules/company-workflow.md`, `.agents/rules/team-workflow.md` (`TW-01..14`), `.agents/rules/codex-execution-contract.md` (`CE-00..10`), `.agents/rules/review-scorecard.md` (`RS-01..05`). Luật thắng skill.
- **Skill con phối hợp:** `agent-plan`, `agent-research`, `agent-plan-executor`, `agent-handoff`, `agent-review-scorecard`, `agent-scorecard-repair`, `vietnamese-code-comments`.

## 0. Khởi động phiên Orchestrator & Tự đối soát đĩa (Không làm từ trí nhớ)

1. Đọc `AGENTS.md` → `docs/STATUS.md` (`## Đang làm`) → handoff của task trong `docs/handoff/` → plan `ACTIVE` trong `docs/plans/` → grep `docs/owner-log/` (tháng này và tháng trước) theo tên file handoff/plan (`TW-04`).
2. Ghi nguyên văn mọi lời owner vào `docs/owner-log/YYYY-MM.md` **ngay trong cùng lượt, trước khi làm tiếp** (`owner-dialogue-log.md` OL-02). Chữ định danh: `C` Claude, `X` Codex, `A` Antigravity/Gemini.
3. Khi khôi phục phiên bị ngắt, đối soát kết quả đã ghi trong phạm vi được giao theo [TW-11](../../rules/team-workflow.md). Kiểm báo cáo và mốc của lượt trước trước khi quyết định giao thêm.
4. Ghi gốc, revision và trạng thái qua VCS hiện hành rồi cập nhật `docs/STATUS.md` (`TW-02`). Dự án thư mục thường dùng danh mục tệp thuộc phạm vi.
5. Áp dụng [giới hạn đầu ra theo C80](../../rules/team-workflow.md#giới-hạn-đầu-ra-theo-c80) cho mọi lần đọc luật, mã hoặc log. Chọn mục hoặc khoảng dòng và giới hạn kết quả ngay trong lệnh đọc. Khi nhận báo cáo, đối chiếu revision hoặc hash rồi chỉ nạp phần bằng chứng cần quyết định.

## 1. Giao việc Pha 1 và duyệt Bảng phân công Pha 2

Ở Pha 1, giao lượt khảo sát cho Researcher và nhận báo cáo. Sau khi làm rõ các điểm còn mở, giao kết quả đã hiệu chỉnh cho Planner soạn Plan. Khi nhận Plan nháp, giao Researcher tra cứu và rà lần hai ở Gate 7 rồi nhận báo cáo. Dùng [luồng giao việc Company](../../rules/company-workflow.md#luồng-researcher-và-planner) để định tuyến phát hiện về đúng vai.

1. **Thực hiện [hai pha giao việc theo luật Company](../../rules/company-workflow.md#hai-pha-gọi-phiên-auto-orchestrate-pha-1--cổng-duyệt-pha-2--r-v2-05).**
   - **Pha 1 chỉ đọc.** Ghi đề bài, phạm vi và vai phụ trách theo quyền của ticket. Giao khảo sát, lập Plan và rà Gate 7 theo thứ tự đầu vào đã sẵn sàng. Áp dụng bước kiểm hạn mức ở mục 2 trước từng lượt.
   - **Chuẩn bị Pha 2.** Sau khi Plan qua Gate 7, trình Owner duyệt Plan và Bảng phân công Pha 2 theo `CPG-02`. Chuyển Plan sang `ACTIVE` sau khi được duyệt.
     - **Phạm vi lane:** Đối chiếu [ranh giới module và chức năng](../../rules/company-workflow.md#chia-lane-theo-module-và-chức-năng) với Plan và `Allowed Files` trước khi cấp grant.
     - **Preset và grant:** Lấy cấu hình vai từ [model-policy.json](../../config/model-policy.json) và quyết định Owner. Áp dụng [CPG-02](../../rules/control-plane-governance.md) để xét điều kiện model, effort và Live Usage. Đối chiếu khả năng của launcher trước khi giao. Nếu cấu hình cho phép mà launcher từ chối, ghi xung đột để xử lý theo luật Company. Áp dụng TW-11 cho fan-out và TW-10 khi Plan giao vai COMMENTER.
2. **Cấp Assignment Grant thực thi sau khi Owner duyệt Plan và Bảng phân công Pha 2:**
   ```powershell
   node .agents/skills/agent-orchestrate/scripts/assignment_grant.mjs issue <grant-spec.json>
   ```

Khi có phần bảo trì luật, skill hoặc tài liệu, giao phạm vi cụ thể cho Maintainer, nhận bằng chứng đồng bộ và trình Owner các điểm cần quyết theo [luật bảo trì](../../rules/documentation-cleanup.md#maintainer-trong-company-mode).

## 2. Kiểm hạn mức, gọi subagent và phục hồi từ mốc đã lưu

1. **Trước mỗi lần mở mới, nối phiên hoặc thử lại:** Đối chiếu grant và [chốt hạn mức khi điều phối](../../rules/control-plane-governance.md#chốt-hạn-mức-khi-điều-phối). Trong hồ sơ hiện có, ghi `task/lane/vai`, revision hoặc bản đầu vào, nguồn hạn mức, kết quả đo từng cửa sổ, mốc hồi nếu có, model/effort/Fast đã giao, lượt đang chạy hoặc đầu ra đã có trên cùng nguồn, cùng quyết định gọi hay chờ và lý do. Nếu chờ, thông báo mốc xét lại hoặc căn cứ đang thiếu. Kiểm cả lượt chỉ đọc, Lead, Executor, QA và CTO. Sử dụng kết quả cục bộ để kiểm số lượt và bằng chứng trước khi gọi model.
2. **Khởi tạo nhánh ảo bằng script chuẩn (`TW-11`):**
   - Với Company Mode dùng `company-init <branch> <grant.json>`. Với Direct Mode dùng `init <branch> [files...]`.
   - Chỉ `ORCHESTRATOR` giữ dòng khóa `IN_PROGRESS` trong `docs/STATUS.md`. Subagent chỉ ghi trong thư mục nhánh ảo của mình và ghi báo cáo bàn giao vào `<branch>/BRANCH_HANDOFF.md`.
3. **Gọi phiên có khóa Assignment Grant & Profile Tài khoản:**
   - Khi gọi bằng Assignment Grant, truyền cùng lúc `--grant-task <taskId>` và `--grant-slot <slotId>` vào `new_codex_thread.mjs` hoặc `resume_codex_thread.mjs`. Chọn hồ sơ Codex bằng `--account-profile <profileDir>`. Khi chạy `run_research.mjs` với grant, truyền cùng cặp `--grant-task` và `--grant-slot`.
4. **Phục hồi từ mốc đã lưu.** Ghi trạng thái thật của lượt và kết quả đã có theo [TW-11](../../rules/team-workflow.md). Khi hết hạn mức, áp dụng bước lưu và chờ của [chốt hạn mức](../../rules/control-plane-governance.md#chốt-hạn-mức-khi-điều-phối). Chỉ nối phần còn thiếu sau khi xác minh không có lượt trùng đang sống, số đo mới đủ điều kiện và quyền thực thi vẫn hợp lệ.
5. **Giám sát tiến trình dài theo hồ sơ và xử lý treo (`TW-14`):**
   - Bọc mọi tiến trình dài qua `.agents/skills/agent-orchestrate/scripts/watchdog_runner.mjs` (tự động xử lý `COMPLETED_HUNG_CLEANED` và `STALLED_MID_TASK`).
   - Khi điều phối viên cần kiểm trong lúc chờ, áp dụng [nhịp chờ và gộp log, tiến trình, hash](../../rules/team-workflow.md#chờ-tiến-trình-và-gộp-kiểm-tra).
6. **Chốt thread theo TW-04.** Kiểm các [mốc tách phiên](../../rules/team-workflow.md#tách-phiên-orchestrator) trước khi mở chặng, gọi thêm công cụ hoặc giao lượt tiếp theo. Khi chạm mốc, cập nhật STATUS và handoff, ghi tiến trình còn chạy nếu có, rồi dừng giao việc trong thread này.

## 3. Giao riêng vai viết chú thích (TW-10)

Chỉ mở khi Plan giao vai này. Ghi phạm vi, bản gốc, quy tắc chú thích và lệnh đối chiếu phù hợp với ngôn ngữ. Người kiểm xác nhận phần mã thực thi giữ nguyên trước khi duyệt lượt viết chú thích.

## 4. Kiểm định QA, Pre-CTO Sync, Trọng tài & Tích hợp (`OL-2026-11-27-A12`)

1. Gom ứng viên vào staging; khi sửa tạo revision mới, áp **Scoped Revision Invalidation**.
2. Mỗi vòng QA lưu báo cáo riêng (`docs/reviews/<date>-<slug>-qa-r<N>.md`). Khi giao lượt, truyền `threatTier`, `Frozen Finding Set`, `lockedDecisions` và bảng trạng thái AC đã duyệt theo [skill QA](../agent-qa-tester/SKILL.md).
3. **Dừng và phân xử theo luật Company.** Khi chạm `Escalation Cap = 2` hoặc gặp `TRADEOFF_CONFLICT`, dừng vòng trả sửa thường và chuyển CTO phân xử. Áp dụng [Single Owner Escalation và điều kiện ký đạt](../../rules/company-workflow.md#escalation-cap--2-threat-tier-abc-company-arbitrate--main-tree-drift-r-v2-02-r-v2-03).

   Áp dụng [vòng sửa theo finding](../../rules/company-workflow.md#vòng-sửa-sau-qa) khi QA phát hiện lỗi trên bản bàn giao.
4. **Pre-CTO Sync Gate (bắt buộc trước khi gọi `S5` CTO):** Chạy `manage_virtual_branch.mjs company-pre-cto-check <branch> <rev>`, đồng bộ `docs/handoff/` theo đúng revision và số test thực tế, rồi kiểm `BRANCH_HANDOFF.md` đủ trường `CE-07` theo Track. Đối chiếu bằng chứng từng AC theo [luật Company](../../rules/company-workflow.md#escalation-cap--2-threat-tier-abc-company-arbitrate--main-tree-drift-r-v2-02-r-v2-03).
5. Khi `TESTER` ký `company-qa PASS` (hoặc CTO phân xử `company-arbitrate ARBITRATED_PASS`) và CTO ký `company-cto APPROVE` trên đúng `candidate_revision`, chạy `company-integrate`. Nếu Owner ra lệnh tích hợp trực tiếp (`OWNER_DIRECT_OVERRIDE`), bắt buộc chạy `company-close-override <branch> <rev> <OL-ID> <receipt.json>` để giải phóng reservation cho lát kế tiếp.
6. Với task giao sản phẩm chạy được, áp dụng [cổng đóng gói](../../rules/company-workflow.md#ứng-viên-tích-hợp-và-cổng-đóng-gói-bản-dùng-được-clean-room-release-gate). Đóng gói, chạy Clean-Room, đối chiếu AC tại mốc bàn giao và xuất `Release Receipt` cùng bản dễ đọc `docs/owner_review/` (`TW-09`).
7. **An toàn CLI Windows:** Không dùng PowerShell pipe trần cho tiến trình dài; chạy qua `watchdog_runner.mjs` (đặt `--wall-timeout-ms` khi cần), không dùng `--ignore-user-config --ignore-rules` trên Codex Windows.

## Đổi reviewer theo OL-2026-12-03-A14

Dùng `company-reassign-reviewer` khi đổi QA hoặc CTO trên ứng viên đang mở. Ghi `actorId` dạng `<provider>:<model>-<effort>-<role>`, căn cứ OL, revision và phiên sạch. Xác minh hãng/model độc lập với `authorLineage` và các vai kiểm định liên quan. Một người dùng có thể giữ cùng tài khoản nếu đủ phiên sạch và model hoặc hãng khác. Trước khi gọi phiên mới, kiểm `verifyDispatchReadiness` và giữ dấu vết lượt đã dùng.
