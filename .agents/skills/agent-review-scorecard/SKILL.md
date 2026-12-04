---
name: agent-review-scorecard
description: Dùng khi CTO mảng của Company hoặc REVIEWER độc lập của Direct Mode chấm G1–G10 và xác nhận bằng chứng đúng revision.
---

# Agent Review Scorecard (Chấm G1–G10 theo stack và bằng chứng)

- **Author:** Antigravity (`Gemini 4 Argon`) — viết ngày 2026-11-22 theo quyết định owner `OL-2026-11-22-A01`..`OL-2026-11-22-A12`.
- **SOURCE:** `project-local` · **QUALIFICATION_STATUS:** `PILOT` (kiểm định 4 bước `SG-04` tại `docs/reviews/2026-11-22-agent-skills-sg04-audit.md`).
- **Luật canonical ràng buộc:** `.agents/rules/review-scorecard.md` (`RS-01..05`), `.agents/rules/code-audit.md`, `.agents/rules/team-workflow.md` (`TW-01..13`), `.agents/rules/vietnamese-comment-standard.md` (`VCS-01..10`).

## 1. Nguyên tắc Độc lập & Độ sâu Đọc code (`RS-01`, `C80`)

1. **Độc lập khi chấm.** Người tham gia viết ứng viên chuyển phần chấm cho người đủ điều kiện độc lập theo [luật Company](../../rules/company-workflow.md) và [CPG-02](../../rules/control-plane-governance.md). Chọn model và effort theo cấu hình và quyền của ticket.
2. **Read depth `C80` (`TW-12`):** Trước khi đưa ra verdict, Reviewer phải đọc **trọn vẹn 100% file nguồn** của mọi file non-UI đã thay đổi cùng các file caller/callee/shared contract liên quan. Ghi danh sách `Files read in full (C80)`.
3. **Tự chạy lại lệnh có thể chạy:** Ghi rõ khi cần môi trường Owner hoặc thiếu công cụ. Đánh dấu cổng chưa đo là `BLOCKED` nếu cổng có áp dụng.

## 2. Nhận ứng viên theo TW-11

Chấm trên ứng viên cô lập sau Commenter. Với cụm conflict, đợi đủ bàn giao và tổ hợp. Với lane disjoint, đối chiếu dependency trước khi mở review. Company Mode theo `.agents/rules/company-workflow.md`: QA phải kiểm trên cùng revision, từng CTO chốt verdict và lệnh tích hợp chỉ thực hiện qua dịch vụ. Chỉ ra thiếu bằng chứng hoặc gửi finding cho Lead.

## 3. Quy trình Chấm 10 Cổng `G1–G10` (`RS-02`)

| Cổng | Lệnh / Cách Reviewer tự kiểm | Ngưỡng `PASS` |
| --- | --- | --- |
| **G1 Quy trình** | Kiểm báo cáo `CE-07` theo Track (6 trường Track 1 / 12 trường Track 2 Vòng 1; Delta 4 trường ở Vòng 2+); danh sách `C80`; phản biện 5 giai đoạn; mã `OL-`; tuân thủ `TW-10` (miễn `COMMENTER` cho Node/JS/docs) | Đủ bằng chứng theo Track/vòng; thiếu trình bày trả Orchestrator bổ sung, không đẩy Executor sửa code |
| **G2 Compile** | Build hoặc syntax check theo stack và Plan | 0 lỗi chặn |
| **G3 Test** | Bộ test và ca mới theo Plan. Với Harness dùng `node --test` | Đủ ca và 0 thất bại |
| **G4 Test có thật** | Kiểm cặp bằng chứng **RED → GREEN** theo **nhóm hành vi / đợt sửa** (không đòi log RED rời từng micro-test lẻ trên cây đang dùng để tích hợp) | Có bằng chứng RED → GREEN ở mức tính năng/đợt vá |
| **G5 Truy vết AC** | Đối chiếu từng AC và xác minh đầu ra thật của `acceptance_evidence_gate.mjs` (cả Direct Mode lẫn Company Mode) theo [CE-09](../../rules/codex-execution-contract.md#ce-09--tiêu-chí-nghiệm-thu-phải-đo-được) | Tất cả AC bắt buộc tại mốc đạt `PASS` đúng `requiredEnvironment`, đúng `verifierKind`, đúng revision, không có `mockedComponents`/`usedFixtureBypass`/`quotaSavingSkip` cho `REAL_RUNTIME`, đủ `userAction`/`beforeState`/`afterState`/`realComponents` cho `requireRealUserJourney` |
| **G6 Phạm vi** | Đối chiếu revision và trạng thái VCS hoặc danh mục workspace với Allowed Files | 0 tệp ngoài phạm vi |
| **G7 Rủi ro tĩnh & Chú thích** | Scanner và chuẩn dự án. Với Harness chạy scanner JavaScript và bí mật | 0 lỗi chặn, cảnh báo liên quan đã được đối chiếu |
| **G8 Hồ sơ** | STATUS, handoff, Plan, mã Owner và Pre-CTO trên đúng revision | Có đủ bằng chứng để tiếp tục |
| **G9 Finding nặng** | Áp Threat Tier, giới hạn finding và khóa CTO sau `QA_PASS` theo [RS-01](../../rules/review-scorecard.md#rs-01--nguyên-tắc) | `0` finding `Critical` / `Required` trong đúng Threat Tier |
| **G10 Runtime** | Kiểm hành trình người dùng thật từ điểm vào sản phẩm đến kết quả nghiệp vụ cuối theo [RS-02](../../rules/review-scorecard.md#rs-02--bảng-cổng) & `OL-2026-12-04-A14` | Đủ bằng chứng chạy thật không đi vòng fixture/API thay GUI, không đánh đồng compile/HTTP 200/exit 0 với nghiệp vụ hoàn thành; bước `OWNER-ONLY` hoặc thiếu công cụ giữ cổng `BLOCKED` |

## 4. Trọng tài (`company-arbitrate`) & Đóng Review (`RS-04`, `RS-05`)

1. **Khi chạm `Escalation Cap = 2` hoặc `TRADEOFF_CONFLICT`:** CTO phân xử bằng `company-arbitrate` (đọc snapshot QA bất biến, không sửa lịch sử `FAIL`, tôn trọng rào cứng cấm `ARBITRATED_PASS` cho `VERIFIED_FAIL` / `SECURITY_DEFECT` / `TIER_C` waiver).
2. **Suy ra Verdict từ bảng cổng theo [RS-04](../../rules/review-scorecard.md#rs-04--suy-ra-verdict-theo-code-auditmd).** Khi thiếu bằng chứng bắt buộc của G5/G10, ghi cổng `BLOCKED` và báo Orchestrator phép kiểm còn thiếu. Chỉ ký `CTO_APPROVE` khi các cổng áp dụng đã đủ bằng chứng đạt trong phạm vi mốc. Xử lý `CTO_REJECT` và `Advisory / Backlog` theo RS-01 và luật Company.
3. Gửi verdict, revision, finding và biên nhận cho bên giữ khóa cập nhật STATUS, history, handoff và bản dễ đọc theo TW-09.

## DecisionRecord và G8 hậu H1

Đối chiếu tiêu chí đã khai trước và provenance của từng bằng chứng. Chọn `REJECT_BOTH` khi hai ứng viên đều vi phạm Hard Gates, chọn `ABSTAIN` khi thiếu căn cứ trọng yếu. Khi đảo thứ tự ứng viên, ghi nhận `DECISION_INSTABILITY` nếu kết quả thay đổi dù dữ kiện giữ nguyên. Chấm Soft Rubric sau khi qua các Hard Gates.

Ở G8, đối chiếu `code-graph.json`, `domain-graph.json`, `source-catalog.json` và `business-graph.json` trên đúng revision. Kiểm `--check` cùng hash đồ thị và bằng chứng đồng bộ của Maintainer.
