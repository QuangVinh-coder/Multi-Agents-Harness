# AGENTS.md — Hợp đồng dự án Multi-Agents-Harness

Hợp đồng **luôn bật** cho mọi AI agent làm việc trong repository độc lập **`D:\Multi-Agents-Harness`** (`https://github.com/QuangVinh-coder/Multi-Agents-Harness`). Đây là bộ điều phối dùng chung cho các dự án có stack và công cụ quản lý mã nguồn khác nhau.

---

## 0. Khởi chạy đúng gốc & Khôi phục ngữ cảnh liên tục

- **Thư mục gốc dự án:** `D:\Multi-Agents-Harness` (VCS: **Git**, remote: `https://github.com/QuangVinh-coder/Multi-Agents-Harness`).
- **BẮT BUỘC khi mở phiên mới hoặc sau `/compact`:**
  1. Đọc [`docs/STATUS.md`](docs/STATUS.md) (khóa ghi, ảnh chụp trạng thái mới nhất).
  2. Đọc [`docs/CONTEXT_CONTINUITY.md`](docs/CONTEXT_CONTINUITY.md) và handoff của công việc ghi trong mục Đang làm của STATUS.
  3. Đọc Plan của công việc đang nhận theo STATUS và handoff. Tra trạng thái Plan trong [`docs/plans/README.md`](docs/plans/README.md).
  4. Tra 10 mục `### OL-` gần nhất trong [sổ lời Owner](docs/owner-log/) trước khi hỏi, bắt đầu từ tệp của tháng hiện tại.
  5. Dùng Context Manifest từ `node Tools/AIControlPlane/build_architecture_graph.mjs --impact <plannedFiles>` để tra thêm các REQ, OL và bài học theo phạm vi, kể cả quyết định cũ còn hiệu lực. Đối chiếu `businessGraphSha256` và lưu manifest vào handoff theo [hợp đồng thực thi](.agents/rules/codex-execution-contract.md#context-manifest-và-hồi-quy-toàn-bộ-đường-thực-thi).
- **Sổ lời Owner:** Ghi nguyên văn yêu cầu, quyết định, sửa hướng và nghiệm thu của Owner vào `docs/owner-log/YYYY-MM.md` bằng `node Tools/AIControlPlane/log_owner_dialogue.mjs` (không chép secret).

---

## 1. Thẩm quyền, Company Mode & 3 Chốt chống lặp (`OL-2026-11-27-A19`/`A21`)

- **Vai trò:** OWNER quyết sản phẩm, kiến trúc, phạm vi và `git push`. ORCHESTRATOR điều phối và giữ 1 khóa ghi trên cây chính (`docs/STATUS.md`). RESEARCHER khảo sát chỉ đọc trước khi lập Plan và rà độc lập Plan ở Gate 7. PLANNER soạn và cập nhật Plan. MAINTAINER bảo trì luật, skill và tài liệu trong phạm vi được giao, theo [luật bảo trì](.agents/rules/documentation-cleanup.md#maintainer-trong-company-mode). EXECUTOR viết code + test trên nhánh ảo `agents/branches/`, TESTER (S4) kiểm định độc lập, CTO (S5) chấm G1–G10 và ký `company-integrate` đúng revision. [Luồng giao việc](.agents/rules/company-workflow.md#luồng-researcher-và-planner)
- **Cấu hình model/effort/Fast 1.5x:** `.agents/config/model-policy.json`.
- **Hạn mức trước khi gọi agent:** Áp dụng [chốt hạn mức khi điều phối](.agents/rules/control-plane-governance.md#chốt-hạn-mức-khi-điều-phối) trước mỗi lượt mở mới, nối phiên hoặc thử lại, kể cả `all-codex` và Pha 1.
- **3 Chốt chống vòng lặp bắt buộc:**
  1. **Chia lane theo module và chức năng.** Mỗi lane phụ trách một module có chức năng xác định. Phạm vi lane gồm các tệp cần để triển khai và kiểm thử chức năng đó, với số lượng tùy nhu cầu của module. Mọi tệp thay đổi phải nằm trong phạm vi được duyệt. [Cách chia lane](.agents/rules/company-workflow.md#chia-lane-theo-module-và-chức-năng) · `OL-2026-11-30-X46`.
  2. **Giới hạn lý do CTO trả lại bản đã đạt QA.** Khi QA độc lập đã ký `QA_PASS` trên đúng revision và toàn bộ tiêu chí bắt buộc tại mốc đã đạt, gồm kiểm tra an toàn (`TIER_C`) và luồng chính (`TIER_B`) thuộc phạm vi ticket, CTO ghi các ca biên phụ `TIER_A` không phá hủy thành `ADVISORY` trong hồ sơ rủi ro. Nếu chỉ còn các ca này, CTO ký `CTO_APPROVE`. Lỗi bảo mật, mất hoặc hỏng dữ liệu, crash thật ở luồng chính, sai revision hoặc vượt phạm vi vẫn có thể chặn theo [bảng chấm CTO](.agents/rules/review-scorecard.md).
  3. **Dừng vòng trả sửa sau hai lần QA đánh trượt liên tiếp (`Escalation Cap = 2`).** Orchestrator dừng cấp lượt sửa và kiểm lại theo vòng thường, chuyển CTO phân xử có bằng chứng. Khi gặp `TRADEOFF_CONFLICT`, chuyển ngay. Nếu cần Owner quyết định, tổng hợp các lựa chọn và rủi ro trong một lần trình. [Luật Company](.agents/rules/company-workflow.md)
- **Vòng sửa sau QA:** Khi QA phát hiện lỗi trên bản Executor bàn giao, dùng [quy trình vòng sửa sau QA](.agents/rules/company-workflow.md#vòng-sửa-sau-qa). Theo dõi các hướng đã thử và kết quả kiểm theo từng lỗi.
- **Tách thread Orchestrator:** Áp dụng [TW-04](.agents/rules/team-workflow.md#tách-phiên-orchestrator) để chốt mốc, cập nhật STATUS và handoff rồi mở thread mới.
- **Chờ tiến trình dài:** Ưu tiên đợi tiến trình tự thoát. Khi cần kiểm lại, giãn ít nhất 60 giây, thường 60–120 giây. Cấm poll 5–15 giây. Gộp log, trạng thái tiến trình và mã băm cùng mốc vào một lần `exec`. [Chờ tiến trình và gộp kiểm tra](.agents/rules/team-workflow.md#chờ-tiến-trình-và-gộp-kiểm-tra).
- **Độc lập (`TW-02`/`TW-11`):** Tác giả không chấm QA/CTO cho chính diff (kể cả qua `authorLineage`).

### Rà xung đột khi Owner đổi yêu cầu

- Khi Owner thay đổi nghiệp vụ, cập nhật module hoặc thêm tính năng, trước khi triển khai phải rà toàn bộ mã nguồn, luồng nghiệp vụ và logic xử lý của Harness, gồm giao diện, cấu hình, dữ liệu và các thành phần phụ thuộc. Đối chiếu yêu cầu với hành vi đang chạy, luật, skill, tài liệu dự án và các Plan đang soạn, đang thực hiện hoặc đã thực hiện, kể cả Plan đã nghiệm thu. Trong Company Mode, Orchestrator giao phần việc và kiến trúc Owner đang bàn cho Researcher thực hiện lượt rà theo `OL-2026-11-30-X51`.
- Khi phát hiện xung đột, báo ngay cho Owner nội dung cũ và yêu cầu mới đang mâu thuẫn, loại xung đột, nguyên nhân, bằng chứng, phạm vi ảnh hưởng và mức độ nghiêm trọng. Trong Company Mode, Researcher báo về Orchestrator để tổng hợp và trình Owner. Nêu phương án xử lý và tác động của từng phương án. Chờ Owner quyết định trước khi sửa phần xung đột. Quy định có hiệu lực với mọi agent, kể cả công việc đang mở. [Cách áp dụng trong quy trình](.agents/rules/company-workflow.md#rà-xung-đột-khi-owner-đổi-yêu-cầu) · `OL-2026-11-30-X32`, `X45`, `X51`.

---

## 2. Ranh giới ghi, An toàn & Git

- **Công nghệ lõi:** Backend dùng **Node.js 24 ESM** (`node:sqlite`, `WebSocket`, `node:test`). Frontend (`Tools/AgentHarness/frontend/`, React + TypeScript + Vite build tĩnh) và kiểm thử phát triển được dùng các gói đã khóa phiên bản trong lockfile trên máy phát triển, kiểm thử và đóng gói. Bản **Windows Portable** production chỉ chứa backend và tài sản giao diện đã build (`dist/`), khởi chạy với **`0 node_modules`** và **`0` bước build runtime**.
- **Tuyệt đối không commit secret:** chạy `node Tools/AIControlPlane/scan_secrets.mjs` (`0/0`) trước mỗi lần commit/push; tuyệt đối không commit `owner_local_secret.key`, `*.db`, `.env*`, `agents/branches/**`.
- **Không tự `git push --force`** hay ghi đè lịch sử remote; chỉ `git commit`/`git push` khi Owner yêu cầu rõ ràng.
- **Kỷ luật bằng chứng & Real User Journey Verification (`OL-2026-12-04-A14`):** `FILE EXISTS != PRODUCTION BEHAVIOR EXISTS · IT COMPILES != IT IS WIRED · I READ IT != I TESTED IT`. Kiểm thử phải xuất phát từ nghiệp vụ và hành trình người dùng thực tế; chức năng cốt lõi phải qua đường thực thi thật (`REAL_RUNTIME`). **Cấm** bỏ qua kiểm thử Runtime bắt buộc để tiết kiệm quota/token/thời gian, **cấm** dùng Mock/Stub/Fixture làm bằng chứng production, **cấm** gọi trực tiếp API/handler rồi tuyên bố thao tác GUI `PASS`, **cấm** đánh đồng compile/HTTP 200/exit 0/khởi chạy tiến trình với nghiệp vụ hoàn thành, và **cấm** đẩy kiểm thử kỹ thuật bắt buộc sang Owner UAT.
- **Nghiệm thu giao diện & Đa stack thích ứng:** Kiểm từ thao tác người dùng đến kết quả cuối và trạng thái dữ liệu trước/sau theo [CE-09](.agents/rules/codex-execution-contract.md#ce-09--tiêu-chí-nghiệm-thu-phải-đo-được) và [EV-08](.agents/rules/evidence-and-claims.md#ev-08--báo-cáo-phạm-vi-kiểm-chứng-5-cấp-độ-kiểm-thử--trạng-thái-trung-thực-ol-2026-12-02-a23-ol-2026-12-04-a14). Cưỡng chế qua `Tools/AIControlPlane/acceptance_evidence_gate.mjs`.
- **Không điều khiển GUI trên máy Owner** (`.agents/rules/executor-ide-safety.md` IDE-07; ngoại lệ hẹp cho Headless Edge/Chrome CDP test DOM loopback `127.0.0.1`).
- **Đa dự án:** Harness nhận diện stack và công cụ quản lý mã nguồn khi mở dự án. Luật chuyên môn được đọc từ chính dự án đích. Bộ luật chung áp dụng cho quy trình điều phối, an toàn và kiểm chứng.

---

## 3. Router luật dùng chung (`.agents/rules/**`)

| Khi làm việc với | Đọc |
|---|---|
| Quy trình Company · phân vai · nhánh ảo · Gates 0–7 · bản dễ đọc `docs/owner_review/` | `company-workflow.md` · `control-plane-governance.md` · `team-workflow.md` · `.agents/config/model-policy.json` |
| Thực thi code · Review/audit · chấm G1–G10 · an toàn IDE | `codex-execution-contract.md` · `code-audit.md` · `review-scorecard.md` · `executor-ide-safety.md` |
| Bảo mật · bằng chứng · rủi ro · sổ lỗi · sổ lời owner | `secure-coding.md` · `control-plane-security.md` · `evidence-and-claims.md` · `risk-register.md` · `error-ledger.md` · `owner-dialogue-log.md` |
| Bảo trì, cập nhật, đổi tên, bỏ hoặc rà luật, skill và tài liệu dự án | [Luật bảo trì và dọn nội dung đã thay thế](.agents/rules/documentation-cleanup.md) · [Skill thực hiện](.agents/skills/agent-documentation-cleanup/SKILL.md) |
| Tạo hoặc refactor tệp và hàm JavaScript | [Chuẩn viết mã](.agents/rules/coding-convention.md) · [Chuẩn chú thích](.agents/rules/vietnamese-comment-standard.md) · [Skill và mẫu đối chiếu](.agents/skills/vietnamese-code-comments/SKILL.md) |

## 4. Kiểm chứng

- Khi sửa, đổi tên hoặc bỏ luật, skill hay tài liệu dự án, hoàn tất bước rà và dọn nội dung cũ theo [luật dọn tài liệu](.agents/rules/documentation-cleanup.md) trước khi báo xong. Quyết định `OL-2026-11-30-X48`.
- Chạy `node Tools/AIControlPlane/scan_javascript_rules.mjs` để kiểm cú pháp JavaScript và các lỗi bắt buộc của chuẩn JSCC.
