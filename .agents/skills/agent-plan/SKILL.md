---
name: agent-plan
description: Lập Plan và Plan fix cho dự án Harness theo Gates 0–7, bằng chứng hiện hành, phạm vi và tiêu chí nghiệm thu đo được.
---

# Agent Plan (Lập kế hoạch & Plan Fix theo Gates 0–7)

- **Author:** Antigravity (`Gemini 4 Argon`) — viết ngày 2026-11-22, cập nhật M1.5 ngày 2026-11-26 theo quyết định owner `OL-2026-11-22-A01`..`A12` và `OL-2026-11-26-A01`..`A07`.
- **SOURCE:** `project-local` · **QUALIFICATION_STATUS:** `PILOT` (kiểm định 4 bước `SG-04` tại `docs/reviews/2026-11-22-agent-skills-sg04-audit.md`).
- **Luật canonical ràng buộc:** [`AGENTS.md`](../../../AGENTS.md), `.agents/rules/team-workflow.md` (`TW-11`, `TW-12`, `TW-13`), `.agents/rules/codex-execution-contract.md` (`CE-03`, `CE-09`, `CE-10`), `.agents/rules/control-plane-governance.md` (`CPG-02`), `.agents/rules/company-workflow.md`.

Một Plan hoặc Plan fix đủ điều kiện bàn giao khi đáp ứng các mục Gates 0–7 và có bằng chứng cho các kết luận.

Trong Company Mode, nhận lượt lập Plan chỉ đọc từ Orchestrator sau báo cáo khảo sát ban đầu của Researcher. Tuân theo [quyền giao việc Pha 1](../../rules/company-workflow.md#hai-pha-gọi-phiên-auto-orchestrate-pha-1--cổng-duyệt-pha-2--r-v2-05). Gửi bản Plan cho Orchestrator để giao Researcher độc lập rà Gate 7.

## Các cổng bắt buộc (Gates 0–7)

### Gate 0 — Evidence basis (`C51`), Read depth (`C80`) & Ambiguity
1. **Read depth (`C80`):** Đọc **trọn vẹn 100% file nguồn** ngay trong lượt hiện tại cho mọi file sẽ sửa và các file liên quan trực tiếp (caller, callee, shared state/contract); chỉ lớp UI presentation thuần mới đọc quanh vùng sửa. Liệt kê vào mục `### Files read in full (C80)`.
2. **Evidence basis (`C51`):** Đối chiếu code, tài liệu kiến trúc hiện hành, `docs/STATUS.md`, `docs/RISK_REGISTER.md`, `.agents/rules/error-ledger.md`, `docs/owner-log/` và các báo cáo đo đạc/research liên quan. Lập bảng `### Evidence basis`:
   `| Kind (code/arch/system/docs/data) | File read | What it says | Step | Supports/contradicts |`
3. **Owner questions:** Trước khi hỏi owner phải grep `docs/owner-log/`. Khi còn điểm mơ hồ thì hỏi owner và ghi nguyên văn câu trả lời vào `docs/owner-log/YYYY-MM.md` trước khi chốt plan. Ghi mục `### Owner questions` (trích mã `OL-` hoặc giải thích vì sao không còn mơ hồ).

### Gate 1 — Context & Milestone boundary (`OL-2026-11-22-A04`)
Ghi mục `### Gate 1 — Context & Milestone boundary` với trạng thái ngữ cảnh và các mốc cập nhật `docs/STATUS.md` cùng `docs/handoff/<file>` trước khi đề nghị Owner mở thread mới. Áp dụng [ngưỡng tách phiên Orchestrator](../../rules/team-workflow.md#tách-phiên-orchestrator). Báo cáo tại cổng nghiệm thu giữa chặng nếu Plan yêu cầu.

Phân rã công việc Company thành lane theo [module và chức năng](../../rules/company-workflow.md#chia-lane-theo-module-và-chức-năng). Nêu mục tiêu kiểm thử, các điểm nối giữa module và đường dẫn cần thay đổi trong từng lane.

### Gate 2 — Current-code evidence
Đọc điểm vào, caller, cấu hình, hàm và dữ liệu đã lưu bị tác động. Ghi bảng `Current-code evidence` trên đúng revision.
`| file:line | Symbol / caller | Current behaviour (quoted) | Quy tắc code của stack |`

### Gate 3 — Reachability & Convention fit

Lần từ điểm vào thường dùng tới hành vi thay đổi. Trích đúng quy định của stack, kiểm cách nối qua cấu hình, xử lý lỗi và tương thích dữ liệu cũ. Áp dụng `JSCC` và `VCS` cho JavaScript Harness.

### Gate 4 — Numbers, Clocks, Authority, Serialization, Text, Threat Tier & Data Edge-Case Truth Table
Lập bảng `### Edge cases`:
`| Case | Input / State | Expression / Rule | Expected |`
- **Khai báo Threat Tier và Track** cho từng lát hoặc luồng dữ liệu. Ghi căn cứ theo [mức ảnh hưởng](../../rules/company-workflow.md#phạm-vi-áp-dụng--hai-đường-chạy-r-v2-06-ol-2026-11-26-a22-a32) và quy tắc ưu tiên khi có trade-off để QA/CTO kiểm theo đúng phạm vi (`OL-2026-11-27-A12`).
- Với task liên mảng hoặc có dữ liệu đa trạng thái (`0` vs `null` vs `""`, thứ tự sắp xếp khi phân trang, mã có số `0` đầu, quy đổi tiền tệ...), bắt buộc lập **Bảng Chân Trị Dữ Liệu Biên (`Data Edge-Case Truth Table`)** và định nghĩa **Khung Hợp đồng Liên mảng (`API/Data Contract`)** để các Tech Lead đồng ký trước khi mở lane code.

### Gate 5 — Business-Driven Testing, Old/New Tests (Đỏ → Xanh) & AC đa stack (`CE-09`, `OL-2026-12-02-A23`, `OL-2026-12-04-A14`)
Thiết kế chiến lược kiểm thử xuất phát từ **hành trình người dùng cốt lõi và kết quả nghiệp vụ cuối cùng** (không chỉ từ các hàm/API/tệp mã dự kiến sửa): nêu rõ hành trình cốt lõi, dependency/hợp đồng liên quan, ranh giới tích hợp bắt buộc kiểm thật, môi trường thật, trạng thái dữ liệu trước/sau, Happy Path / Negative Path / Edge Case / Recovery Path (gồm F5/restart và đồng thời), phạm vi hồi quy và **Core User Journey Smoke Test** chạy sớm. Phân biệt rõ 5 cấp độ kiểm thử theo [EV-08](../../rules/evidence-and-claims.md#ev-08--báo-cáo-phạm-vi-kiểm-chứng-5-cấp-độ-kiểm-thử--trạng-thái-trung-thực-ol-2026-12-02-a23-ol-2026-12-04-a14). Chốt từng AC bắt buộc theo [CE-09](../../rules/codex-execution-contract.md#ce-09--tiêu-chí-nghiệm-thu-phải-đo-được) kèm `requiredEnvironment` (`REAL_RUNTIME` / `MOCK_ALLOWED`), `requireRealUserJourney` (với hành trình cốt lõi), `requiredVerifierKinds` thích ứng theo stack dự án (Web, Desktop, CLI, Game Engine / Unity EditMode/PlayMode/ClientBuild/DedicatedServer/Multiplayer, Backend/Database, Cloud/Distributed/External API — không hardcode Playwright/Git/Node/Unity vào lõi Harness), và tách bạch mục `UAT_PENDING` cần Owner thao tác thật. Cấm bỏ qua kiểm thử `REAL_RUNTIME` để tiết kiệm quota/token/thời gian; áp dụng thống nhất cho mọi Track, provider, model và Custom Role.

### Gate 6 — Plan fix consistency (Bắt buộc khi viết `## Plan fix N`)
Khi thêm mục `## Plan fix N` vào một plan, bắt buộc có mục con `### Plan fix consistency` rà soát lại toàn bộ các mục Decisions, Scope, Allowed Files, và bảng Acceptance Criteria trước đó.

### Gate 7 — Independent Plan Scan (`agent-research`)
Planner soạn Plan từ kết quả khảo sát đã được Orchestrator chuyển giao. Khi có bản nháp, trả bản Plan về Orchestrator để giao Researcher tra cứu và rà độc lập ở Gate 7 theo [luồng hai lượt](../../rules/company-workflow.md#luồng-researcher-và-planner). Planner nhận phát hiện qua Orchestrator, xác minh và cập nhật Plan. Trong mục `### Gate 7 — Independent Plan Scan`, ghi bản Plan đã rà và dẫn báo cáo trong `docs/research/<plan-slug>/`. Nếu bản cập nhật đổi quyết định, phạm vi hoặc AC đã rà, Orchestrator giao Researcher rà lại phần bị ảnh hưởng trước khi trình duyệt. Áp dụng điều kiện ngoại lệ theo TW-12.

## Quy tắc lập Bảng khuyến nghị Model/Effort (`Delegation Briefs`)

Trong `## Recommended model/effort per milestone (Delegation Briefs)`, ghi vai, độ khó, cấu hình mẫu đang dùng và đề xuất provider, model, effort theo [CPG-02](../../rules/control-plane-governance.md) và [cấu hình model](../../config/model-policy.json). Ghi các lượt phụ thuộc nhau và nguồn hạn mức dự kiến khi lập phân công. Orchestrator dùng [chốt hạn mức khi điều phối](../../rules/control-plane-governance.md#chốt-hạn-mức-khi-điều-phối) và điều kiện fan-out của TW-11 trước khi gọi. Nếu Plan giao riêng COMMENTER, ghi phạm vi và cách kiểm phần mã thực thi theo TW-10.

Sau khi tạo hoặc cập nhật Plan, đồng bộ chỉ mục `docs/plans/README.md` và đối chiếu Gate, liên kết, mã quyết định với handoff.

## Bao phủ nghiệp vụ trước Grant

Chạy `node Tools/AIControlPlane/build_architecture_graph.mjs --impact <plannedFiles>` và dùng Context Manifest để khóa tập REQ, OL, ràng buộc tương lai và đường thực thi anh em. Ghi `businessGraphSha256` và khối `json plan-coverage` ở cấp ngoài cùng trong Plan. Mỗi dòng ghi `reqId`, disposition và AC hoặc bằng chứng bảo toàn tương ứng. Chạy `node Tools/AIControlPlane/build_architecture_graph.mjs --verify-plan <plan>` trước khi cấp Grant. Nếu có `NEEDS_SEMANTIC_GATE7_AUDIT`, lấy báo cáo độc lập trên đúng SHA-256 của Plan rồi kiểm lại với `--gate7-audit-ref`.
