---
trigger: model_decision
description: "Hợp đồng thực thi CE-00..CE-10 cho Codex và mọi EXECUTOR (cổng cỡ task, Read depth C80, phản biện 5 giai đoạn, báo cáo CE-07, AC đo được, Plan fix). Đọc trước khi nhận và thực thi mọi task sửa code hoặc lập plan."
---
# Hợp đồng thực thi của Codex và mọi EXECUTOR

Luật dùng chung. Canonical: `.agents/rules/codex-execution-contract.md`.
`AGENTS.md` giữ các **cổng (gate)** luôn bật; file này giữ **cấu trúc chi tiết** của chúng.

## CE-00 — Phạm vi áp dụng: mọi agent giữ vai EXECUTOR

CE-01..CE-10 áp dụng cho **mọi agent đang giữ vai EXECUTOR** (trên cây thư mục chính qua `docs/STATUS.md` hoặc trong nhánh ảo `agents/branches/<type>/lane<X>-<task-slug>/<agent>-<model>-<effort>/` theo `team-workflow.md` TW-01/TW-02/TW-11), không riêng Codex. Chữ "Codex" dưới đây được hiểu là executor đang thực thi task.

- Company Mode theo `company-workflow.md`: Lead giao ticket theo plan của Planner. Executor sở hữu code và unit test của lane; kết quả QA/CTO độc lập. Direct Mode khi owner giao rõ cho phép executor tự lập plan rồi chạy đủ CE-03.
- Executor chạy trong IDE agent còn phải theo `executor-ide-safety.md`.
- **Chú thích (`TW-10`):** Executor giữ chú thích phù hợp với hành vi thực tế. Áp dụng `JSCC` và `VCS` cho JavaScript Harness. Chỉ tách vai `COMMENTER` khi Plan giao rõ và có cách kiểm phần mã thực thi.
- Executor không tự review chính diff của mình thay cho reviewer độc lập (`TW-01`).

## CE-01 — Giao diện nhận task và plan

Task thay đổi mã, tài sản hoặc cấu hình có thể đến với Codex theo các cách hợp lệ: owner giao trực tiếp để Codex tự lập plan, Lead giao ticket theo plan do Planner lập từ `docs/plans/*.md`, hoặc owner relay một plan Claude đã lập. `.claude/handoff/plan-template.md` là artifact tương thích được khuyến nghị khi dùng handoff, nhưng không phải prerequisite và không phải dependency của Codex. Executor phải tự xác thực mọi plan trước khi thực thi.

Việc read-only hoặc sửa tài liệu thuần trong Direct Mode dùng phạm vi được giao. Ticket Company về control-plane tuân hai pha và thẩm quyền trong `company-workflow.md`.

Đọc hướng dẫn handoff và checklist bảo mật, dữ liệu hoặc tài nguyên của dự án đích nếu task chạm các vùng này.

## CE-02 — Bug tự phát hiện cũng là một task

Khi tự phát hiện bug/bất thường lúc test, review hoặc theo dõi một vấn đề, việc đổi code cho nó **phải** đi qua đúng các cổng ở CE-03. Không có ngoại lệ "chỉ debug thôi". Nếu cần thay đổi nhỏ để kiểm chứng giả thuyết, nói rõ, tách khỏi fix thật và revert sau khi thu được bằng chứng. Bug ngoài phạm vi task → **REPORT ONLY**.

## CE-03 — Chuỗi cổng trước khi viết code

Cổng duyệt **theo cỡ task** (owner chốt 2026-11-11, mở rộng Read depth `C80` & Evidence basis `C51` ngày 2026-11-22):

```text
1. Đọc hết code liên quan end-to-end theo Read depth C80:
      Đọc TRỌN FILE nguồn của mọi file sẽ sửa và mọi file liên quan (caller, callee, shared state/contract);
      chỉ lớp UI presentation thuần mới được đọc quanh vùng sửa. Ghi danh sách "Files read in full (C80)".
2. Hỏi làm rõ khi còn chỗ chưa chắc (chạy MỌI LẦN; không cần hỏi thì nói rõ ra, trước khi hỏi phải grep docs/owner-log/)
3. Xếp cỡ task NHỎ / VỪA / LỚN theo bảng dưới — nói rõ cỡ và lý do
4. Đưa phương án theo cỡ (mỗi phương án: cách hoạt động · ưu · nhược · rủi ro)
5. Tự review phương án định làm, đối chiếu luật → báo kết quả tự review (VỪA/LỚN: kèm phản biện 5 giai đoạn)
6. Dừng chờ owner theo cỡ (bảng dưới; khi điều phối subagent phải kèm Delegation brief)
7. Viết code (trên cây chính hoặc trong nhánh ảo agents/branches/<type>/lane<X>-<task-slug>/<agent>-<model>-<effort>/)
```

| Cỡ | Khi nào | Bước 4 | Bước 6 |
|---|---|---|---|
| **NHỎ** | Sửa tối đa 2 file, không đổi thiết kế, public API, dữ liệu serialize hay hành vi gameplay ngoài lỗi được giao; yêu cầu đã rõ | Một cách làm, nêu ngắn | **Không dừng.** Làm, rồi báo cáo đủ CE-07 |
| **VỪA** | Thêm/sửa một chức năng trong một hệ thống | **2** phương án thật | **Dừng 1 lần:** owner chọn phương án và duyệt tự review (+ Delegation brief) |
| **LỚN** | Kiến trúc, chia lại class/thư mục, nhiều hệ thống; **hoặc** chạm CE-04, networking/authority | **3–4** phương án thật | **Dừng 1 lần** như VỪA (dừng thêm chỉ khi phương án owner chọn làm đổi đáng kể danh sách file) |

- **Phân vân giữa hai cỡ → chọn cỡ lớn hơn.**
- **Phản biện 5 giai đoạn cho task VỪA/LỚN:** Rà phụ thuộc và build, dữ liệu đã lưu và cấu hình, điểm vào và hành vi chạy thật, phân quyền hoặc tích hợp, rồi khả năng kiểm thử và bảo trì. Ở từng giai đoạn nêu xung đột, dấu hiệu nhận biết và phép kiểm.
- **Owner duyệt trước (`OWNER PRE-APPROVAL`):** Khi prompt giao task có `OWNER PRE-APPROVAL` (hoặc milestone thuộc Plan trong `docs/plans/` đã được owner duyệt kèm Delegation brief), executor không dừng lại ở bước 6 mà làm đủ bước 1–5 và ghi phản biện 5 giai đoạn vào handoff trước khi sửa file đầu tiên. Pre-approval không miễn: ghi ngoài SCOPE, hai luật mâu thuẫn, phá hành vi hiện có, hay mục CE-04 chưa được nêu đích danh.

## CE-04 — Ngưỡng "cần user duyệt"

Đưa ra tác động và phương án xử lý trước khi đổi hợp đồng dữ liệu, phân quyền, phạm vi triển khai hoặc thực hiện thao tác khó đảo ngược.

## CE-05 — Thẩm định plan cho task networking

Với task networking, đối chiếu giao thức, thư viện đang cài và đường xử lý thực tế trước khi chốt phương án. Ghi bằng chứng và phần còn cần kiểm runtime.

## CE-06 — Leo thang khi bế tắc (5 lượt)

Nếu trao đổi với user **quá 5 lượt về cùng một vấn đề chưa giải quyết**, phải dừng trước lần thử thứ 6 và mời user chọn: (1) tiếp tục trong phiên hiện tại, hoặc (2) tạo **stuck-loop report** trung lập theo đúng 7 mục:
1. **Original Task/Goal** · 2. **Symptom** (nguyên văn log/Console) · 3. **Attempts Made** · 4. **Ruled Out** · 5. **Current Code State** · 6. **Suspected Area** (ghi rõ là phỏng đoán) · 7. **Relevant Plan/`CODEBASE_MAP.md` Context**.

## CE-07 — Định dạng báo cáo sau mỗi task (12 trường cho Track 2 / 6 trường rút gọn cho Track 1)

- **Track 1 theo [luật Company](company-workflow.md#phạm-vi-áp-dụng--hai-đường-chạy-r-v2-06-ol-2026-11-26-a22-a32):** dùng báo cáo rút gọn 6 trường bắt buộc: `(1) Files Changed & Diff Summary`, `(2) Root Cause / Giải thích cho owner`, `(3) Requirements Check`, `(4) Tests / Verification (RED→GREEN + lệnh chạy)`, `(5) Remaining Risks / Sự cố giữa chừng`, `(6) Documentation Updated`.
- **Track 2 theo luật Company:** đủ 12 trường bắt buộc:

1. **Skills/Tools Used** — mọi skill đã dùng kèm `SOURCE` và `QUALIFICATION_STATUS` (`SL-10`); nếu chỉ dùng luật nền thì nói rõ.
2. **Options Considered** — cỡ task (NHỎ/VỪA/LỚN) + lý do; **Rejected options** (tên + 1 câu tóm tắt) và **Chosen option — nội dung đầy đủ + danh sách file/hàm dự kiến chạm lập TRƯỚC khi code** (+ danh sách `Files read in full (C80)`).
3. **Pre-Implementation Self-Review & Approval** — câu hỏi làm rõ (+ mã `OL-`, hoặc nói rõ vì sao không cần hỏi); kết quả tự review + phản biện 5 giai đoạn; cổng duyệt đã qua.
4. **Root Cause / Approach Summary** — kèm đoạn **"Giải thích cho owner"** bằng lời dễ hiểu, không thuật ngữ.
5. **Files Changed** (kèm đường dẫn nhánh ảo `agents/branches/...` nếu làm trên nhánh ảo).
6. **Changes** — theo từng file: đổi gì, vì sao.
7. **Requirements Check** — đối chiếu từng mã theo CE-09: giá trị đo, ngưỡng, cách kiểm chứng, trạng thái và bằng chứng ở mốc bàn giao.
8. **Tests / Verification** — cặp test RED→GREEN (G4), kết quả máy quét (`scan_javascript_rules.mjs`, `scan_secrets.mjs` và công cụ theo stack đã chốt), bước kiểm runtime đã chạy và thứ chưa chạy kèm lý do.
9. **High-Risk Checklist Answers** — trả lời từng câu của checklist rủi ro đính kèm, hoặc "Không áp dụng".
10. **Remaining Risks** — gồm mọi ngưỡng CE-04 đã chạm và mục **"Sự cố giữa chừng"** (mọi lệnh lỗi, verify lệch, việc ngoài dự kiến; không có thì ghi "không có").
11. **Documentation Updated** — section nào của `CODEBASE_MAP.md` / `docs/owner_review/`, hoặc "none needed" kèm lý do.
12. **Follow-up Suggestions** — gợi ý tiếp theo (+ khuyến nghị model/effort cho milestone kế nếu là báo cáo đóng phase).

## CE-08 — Bảo trì tài liệu & Hướng dẫn nghiệm thu từng bước là một phần của "done"

- Khi task làm thay đổi kiến trúc, hành vi hoặc sự thật đã ghi trong `CODEBASE_MAP.md` (hoặc tài liệu có bản dễ đọc trong `docs/owner_review/` theo `TW-09`), cập nhật đúng section bị ảnh hưởng **trước khi** báo done, giữ đúng nhãn độ tin cậy.
- **Bắt buộc xuất tệp Markdown hướng dẫn nghiệm thu step-by-step (`OL-2026-12-02-A01`):** Từ mốc `2026-12-02` trở đi, **mỗi khi agent triển khai một chức năng mới, bản sửa hành vi hoặc hoàn tất một chặng/lát có tác động người dùng/API/CLI**, trước khi báo hoàn tất **BẮT BUỘC** tạo (hoặc cập nhật) 1 tệp Markdown hướng dẫn nghiệm thu từng bước trong `docs/owner_review/YYYY-MM-DD-huong-dan-nghiem-thu-<slug>.md` (và gắn link vào `docs/owner_review/README.md`). Tệp phải nêu rõ:
  1. Cách khởi chạy an toàn (cô lập dữ liệu, không đốt quota thật nếu không cần).
  2. Từng bước thao tác cụ thể (`bấm nút nào` trên giao diện hoặc `chạy lệnh nào` trên terminal).
  3. **Tiêu chí nghiệm thu đo được (`PASS` khi đạt đủ gì)** tương ứng với từng bước.
  4. Mục nào chưa thuộc phạm vi hiện tại hoặc cần thao tác thật (`UAT_PENDING`) ghi trung thực, không đánh dấu PASS thay Owner.

## CE-09 — Tiêu chí nghiệm thu phải đo được

Mọi plan (`docs/plans/*.md` hoặc Direct Mode) ghi yêu cầu thành bảng:
`R# (hoặc AC-#) | Hành vi | Đo bằng | Ngưỡng đạt | Cách kiểm | Bằng chứng`
- **Cấm tiêu chí định tính** ("chạy tốt", "ổn định", "mượt", "code sạch").
- Ghi mốc từng tiêu chí phải đạt và đánh dấu tiêu chí bắt buộc. Khi báo cáo, đối chiếu từng mã với trạng thái `PASS`, `FAIL` hoặc `CHƯA KIỂM`. Mục ngoài mốc dùng `N/A` kèm căn cứ phạm vi đã duyệt.
- **Business-Driven Testing & Hành trình người dùng thực tế (`OL-2026-12-01-X19`, `OL-2026-12-02-A23`, `OL-2026-12-04-A14`).** Chiến lược kiểm thử phải xuất phát từ hành trình người dùng cốt lõi và kết quả nghiệp vụ cuối cùng (không lập chiến lược chỉ dựa trên hàm/API/tệp mã vừa sửa). Trước khi triển khai phải xác định rõ: hành trình người dùng cốt lõi, kết quả nghiệp vụ mong muốn, dependency/hợp đồng liên quan, ranh giới tích hợp bắt buộc kiểm thật, môi trường chạy thật, trạng thái dữ liệu trước/sau, Happy Path / Negative Path / Edge Case / Recovery Path và phạm vi hồi quy. Khai báo rõ `requiredEnvironment` (`REAL_RUNTIME` | `MOCK_ALLOWED`), `requireRealUserJourney` (khi là hành trình cốt lõi) và `requiredVerifierKinds` thích ứng theo stack dự án (**Web**, **Desktop**, **CLI**, **Game Engine / Unity** EditMode/PlayMode/ClientBuild/DedicatedServer/Multiplayer, **Backend / Database**, **Cloud / Distributed / External API** — **không hardcode Playwright, Git, Node hay nghiệp vụ Unity vào lõi Harness**). Chạy **Core User Journey Smoke Test** sớm trên bản chạy thật và chạy Regression trên đúng candidate trước khi chốt Phase/Release.
- **Cưỡng chế cổng nghiệm thu bắt buộc cho mọi đường chạy (`OL-2026-12-02-A23`, `OL-2026-12-04-A14`).** Áp dụng thống nhất cho mọi provider, model, Track (`Auto`/`Fast`/`Standard`/`Full Company`), vai trò và Custom Role. Cấm bỏ qua cổng `acceptance_evidence_gate.mjs` (kể cả ở Direct/Workspace Mode — chạy qua `node Tools/AIControlPlane/acceptance_evidence_gate.mjs --criteria ... --evidence ... --revision ...`), **cấm** né kiểm thử `REAL_RUNTIME` bắt buộc để tiết kiệm quota/token/thời gian (`quotaSavingSkip`), **cấm** dùng mock/API fixture/unit test/đọc mã hay đi vòng ranh giới thật (`mockedComponents` khác rỗng / `usedFixtureBypass`) thay cho `REAL_RUNTIME`, và **cấm** tự ý hạ tiêu chí bắt buộc xuống `ADVISORY`.
- Ghi rõ người kiểm, revision/mã băm gói, `environmentKind`, `verifierKind`, `userAction`, `beforeState`/`afterState`, `realComponents` vs `mockedComponents` và kết quả quan sát. Chỉ dùng `UAT_PENDING` (`OWNER-ONLY`) cho bước thực sự đòi hỏi thao tác của Owner (OAuth/MFA/thiết bị thật/tài khoản production); không đẩy kiểm thử kỹ thuật bắt buộc sang Owner UAT, đồng thời không biến đổi hủy hoại tài khoản/dữ liệu thật của Owner khi kiểm chứng.
- Chốt đạt tại mốc chỉ khi toàn bộ tiêu chí bắt buộc của mốc đó đã `PASS` đầy đủ (cấm gộp `PARTIAL` / `MOCK_VERIFIED` / `ENV_UNAVAILABLE` thành `PASS` toàn bộ). Tiêu chí đi qua nhiều làn giữ mốc nghiệm thu đã duyệt. Kết quả từng làn ghi rõ phần đã kiểm trong phạm vi được giao.
- Task sửa bug/thêm hành vi có ít nhất một tiêu chí là test RED trước khi sửa → GREEN sau khi sửa (`review-scorecard.md` G4).

## CE-10 — Plan sai: executor dừng (`BLOCKED: plan`), planner viết `Plan fix` sau khi owner duyệt

1. Executor gặp plan sai (file/API không khớp, yêu cầu mâu thuẫn, SCOPE/Allowed Files thiếu file bắt buộc): dừng ngay phần bị ảnh hưởng, ghi `BLOCKED: plan` kèm bằng chứng (`file:line`, log nguyên văn) vào handoff, báo Orchestrator/owner. Không tự đổi hướng hay sửa file ngoài SCOPE.
2. Planner đọc lại code thật theo `C80`, kiểm tra luôn các lỗ hổng liên quan mà executor chưa chạm tới.
3. Giải thích cho owner bằng lời thường: executor vướng gì, vì sao plan gây ra, cách sửa, và điều gì đổi với owner.
4. Khi quyết định sửa nằm trong điều lệ Company đã duyệt tường minh, ghi mandate, scope và revision; ngoài phạm vi hoặc Direct Mode cần quyết định owner (ghi `OL-`). Planner thêm mục `## Plan fix N` kèm `### Plan fix consistency` (Gate 6) vào file plan trong `docs/plans/`, rồi resume đúng thread của executor. **Owner im lặng không phải là duyệt.**

## Context Manifest và hồi quy toàn bộ đường thực thi

Lấy Context Manifest bằng `node Tools/AIControlPlane/build_architecture_graph.mjs --impact <plannedFiles>`. Đọc `impactedReqsActive`, các ràng buộc tương lai, `authorityOlIds`, `relevantLessonPatterns` và `siblingPaths`. Gắn `businessGraphSha256` và revision hợp đồng vào hồ sơ. Khi đổi phạm vi hoặc nguồn có thẩm quyền, chạy lại và kiểm căn cứ trước khi dùng tiếp.

Theo `OL-2026-12-04-A05`, khi sửa một invariant, kiểm kê điểm vào, caller, helper, regex, early return, fallback và các định dạng đầu vào có thể đi tới hoặc đi vòng qua invariant đó. Chạy ca RED trên revision lỗi đã xác định, rồi chạy GREEN bằng cùng oracle trên ứng viên sửa. Thêm ca hợp lệ cho các đường có thể bị chặn nhầm. Ghi đường đã đi qua, revision, lệnh, kết quả và dữ liệu kiểm chứng.
