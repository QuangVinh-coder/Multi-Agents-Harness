---
name: agent-review-scorecard
description: Dùng khi CTO mảng của Company hoặc REVIEWER độc lập của Direct Mode chấm G1–G10 và xác nhận bằng chứng đúng revision.
---

# Agent Review Scorecard (Chấm Bảng cổng Định lượng G1–G10 — Unity & Plastic SCM)

- **Author:** Antigravity (`Gemini 4 Argon`) — viết ngày 2026-11-22 theo quyết định owner `OL-2026-11-22-A01`..`OL-2026-11-22-A12`.
- **SOURCE:** `project-local` · **QUALIFICATION_STATUS:** `PILOT` (kiểm định 4 bước `SG-04` tại `docs/reviews/2026-11-22-agent-skills-sg04-audit.md`).
- **Luật canonical ràng buộc:** `.agents/rules/review-scorecard.md` (`RS-01..05`), `.agents/rules/code-audit.md`, `.agents/rules/team-workflow.md` (`TW-01..13`), `.agents/rules/vietnamese-comment-standard.md` (`VCS-01..10`).

## 1. Nguyên tắc Độc lập & Độ sâu Đọc code (`RS-01`, `C80`)

1. **Không tự chấm bài của chính mình:** Phiên agent vừa viết một diff không tự chấm scorecard pass cho chính diff đó. Model của Reviewer phải tuân theo quy tắc `CPG-02` / `TW-01` (khác họ hoặc dùng model mạnh hơn / effort cao hơn).
2. **Read depth `C80` (`TW-12`):** Trước khi đưa ra verdict, Reviewer phải đọc **trọn vẹn 100% file nguồn** của mọi file non-UI đã thay đổi cùng các file caller/callee/shared contract liên quan. Ghi danh sách `Files read in full (C80)`.
3. **Tự chạy lại mọi lệnh đo được (`EV-09`):** Tuyệt đối không chép số liệu từ báo cáo của Executor. Lệnh nào không tự chạy lại được (ví dụ Unity Editor đang mở khóa project) thì ghi rõ `"chưa tự chạy lại: <lý do>"` và đánh cổng tương ứng là `BLOCKED` (chờ owner kiểm `OWNER-ONLY`), không bao giờ đánh `PASS` cho cổng chưa đo.

## 2. Nhận ứng viên theo TW-11

Chấm trên ứng viên cô lập sau Commenter. Với cụm conflict, đợi đủ bàn giao và tổ hợp. Với lane disjoint, đối chiếu dependency trước khi mở review. Company Mode theo `.agents/rules/company-workflow.md`: QA phải kiểm trên cùng revision, từng CTO chốt verdict và lệnh tích hợp chỉ thực hiện qua dịch vụ. Chỉ ra thiếu bằng chứng hoặc gửi finding cho Lead.

## 3. Quy trình Chấm 10 Cổng `G1–G10` (`RS-02`)

| Cổng | Lệnh / Cách Reviewer tự kiểm | Ngưỡng `PASS` |
| --- | --- | --- |
| **G1 Quy trình** | Kiểm báo cáo `CE-07` theo Track (6 trường Track 1 / 12 trường Track 2 Vòng 1; Delta 4 trường ở Vòng 2+); danh sách `C80`; phản biện 5 giai đoạn; mã `OL-`; tuân thủ `TW-10` (miễn `COMMENTER` cho Node/JS/docs) | Đủ bằng chứng theo Track/vòng; thiếu trình bày trả Orchestrator bổ sung, không đẩy Executor sửa code |
| **G2 Compile** | Unity C#: batchmode (`RS-03`) `0 error CS`. Node/Harness (`R-V2-09`): `node --check` trên mọi file sửa + Clean-Room build check | `0` lỗi cú pháp/biên dịch |
| **G3 Test** | Unity: `EditModeResults.xml` (`failed=0`). Node/Harness: `node --test` (thoát sạch không `--test-force-exit`) | `failed=0`, `passed >= baseline + test mới` |
| **G4 Test có thật** | Kiểm cặp bằng chứng **RED → GREEN** theo **nhóm hành vi / đợt sửa** (không đòi log RED rời từng micro-test lẻ trên Plastic) | Có bằng chứng RED → GREEN ở mức tính năng/đợt vá |
| **G5 Truy vết AC** | Đối chiếu từng dòng bảng Acceptance Criteria (`CE-09`) trong Plan với bằng chứng thực thi | 100% dòng có bằng chứng đo được hoặc checklist `OWNER-ONLY` |
| **G6 Phạm vi** | Đối chiếu `company-revision` / `cm status --short` với Allowed Files của Plan | `0` file ngoài Scope, `0` vùng cấm |
| **G7 Rủi ro tĩnh & Comment** | Tự chạy `scan-secrets.mjs` (mọi task), và `comment-guard.mjs verify` + `scan-csharp-rules.mjs` (riêng C# Unity; N/A cho Node/JS theo `TW-10`) | `CHẮC=0`; không có lộ bí mật |
| **G8 Tài liệu & Control-Plane** | Chạy `node Tools/AIControlPlane/validate-control-plane.mjs`; kiểm tra đồng bộ trên `candidate_revision` | `FAIL=0`; lệch metadata số đếm trên `handoff.md` chưa đồng bộ trước merge ghi yêu cầu Orchestrator đồng bộ trước integrate, **không đánh `CTO_REJECT` chỉ vì lệch metadata** |
| **G9 Finding nặng** | Rà theo `.agents/rules/code-audit.md` đúng **`Threat Tier A/B/C`**, **No Moving Goalposts** và **Khóa CTO sau `QA_PASS`** (`OL-2026-11-27-A19`); sau khi `S4` đã `QA_PASS` + `100% TIER_C PASS`, ca biên phụ `TIER_A` không mất dữ liệu chỉ ghi `Advisory / Backlog` (cấm `CTO_REJECT`) | `0` finding `Critical` / `Required` trong đúng Threat Tier |
| **G10 Runtime** | Unity: Play Mode `OWNER-ONLY`; Node/Harness: `N/A` kèm bằng chứng runtime Windows / Clean-Room | Đạt theo profile dự án |

## 4. Trọng tài (`company-arbitrate`) & Đóng Review (`RS-04`, `RS-05`)

1. **Khi chạm `Escalation Cap = 2` hoặc `TRADEOFF_CONFLICT`:** CTO phân xử bằng `company-arbitrate` (đọc snapshot QA bất biến, không sửa lịch sử `FAIL`, tôn trọng rào cứng cấm `ARBITRATED_PASS` cho `VERIFIED_FAIL` / `SECURITY_DEFECT` / `TIER_C` waiver).
2. **Suy ra Verdict từ bảng cổng:**
   - Có $\ge 1$ cổng `FAIL` về code/an toàn thực tế → **`Changes required`** (`CTO_REJECT`).
   - Không có `FAIL` nhưng G2 `BLOCKED` → **`Unable to determine`**.
   - Còn lại → **`Conformant within audited scope`** (`CTO_APPROVE`, kèm danh sách mục `OWNER-ONLY` hoặc `Advisory / Backlog` nếu có).
3. Gửi verdict, revision, finding và biên nhận cho bên giữ khóa cập nhật STATUS, history, handoff và bản dễ đọc theo TW-09.
