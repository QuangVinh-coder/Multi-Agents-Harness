---
trigger: model_decision
description: "Bảng chấm G1–G10 theo stack dự án, bằng chứng, scope và tiêu chí nghiệm thu."
---

# Bảng chấm review G1–G10

Áp dụng trong Company, Direct Mode hoặc handoff giữa các agent. Đọc cùng `code-audit.md`, `evidence-and-claims.md` và `team-workflow.md`. Chọn phép kiểm theo Plan và điểm vào thật của dự án.

**Chú thích:** Chấm theo chuẩn dự án và hợp đồng mà chú thích diễn đạt. Với JavaScript Harness, dùng JSCC và VCS.

## RS-01 — Nguyên tắc

Company Mode theo `company-workflow.md`. Mỗi CTO chấm G1–G10 độc lập cho mảng mình trên cùng revision, đính kết quả QA độc lập (integration/system/security phòng thủ), finding và retest. Các cổng trạng thái không tự phát lệnh merge. Chỉ sau QA PASS (hoặc `company-arbitrate` hợp lệ cho tranh cãi `SUBJECTIVE_UX`), đủ CTO APPROVE cùng revision, đối chiếu **`Execution Attestation`** + **`Main-Tree Drift`** (`R-V2-03`) và lệnh CTO phụ trách, dịch vụ dưới khóa ghi mới tích hợp. Trước khi ký đạt, đối chiếu trạng thái từng AC bắt buộc tại mốc theo [CE-09](codex-execution-contract.md#ce-09--tiêu-chí-nghiệm-thu-phải-đo-được).

- **Profile dự án (`R-V2-09`):** Chạy compile, test và kiểm tĩnh đã chốt cho stack. Với Harness chạy `node --check`, `node --test`, `scan_javascript_rules.mjs` và `scan_secrets.mjs`. Khi giao gói chạy được, dùng thêm Clean-Room.
- **Giới hạn finding theo vòng (`R-V2-02`, `OL-2026-11-26-A22`, `A32`).** Mỗi revision mới mở Fresh QA Thread và nhận `Frozen Finding Set` từ vòng 1 cùng `lockedDecisions`. Ở vòng 2+, chỉ mở `Critical`/`Required` cho finding vòng 1 chưa đóng, hồi quy trực tiếp do diff mới hoặc lỗi bảo mật/an toàn rõ ràng (`SECURITY_DEFECT`) thuộc Threat Tier của ticket. Ghi `Advisory / Backlog` cho ý thích UX chủ quan và ca lý thuyết nằm ngoài Threat Tier.
- **Khóa CTO sau `QA_PASS` (`OL-2026-11-27-A19`, `OL-2026-12-02-A23`).** Áp dụng khi S4 ký `QA_PASS` đúng revision, cổng `acceptance_evidence_gate.mjs` đã xác minh đạt (không bỏ qua ở Direct Mode hay bất kỳ Track/Custom Role/provider/resume nào) và toàn bộ AC bắt buộc tại mốc đã đạt đúng môi trường & verifier (không dùng mock/API fixture/unit/đọc mã thay thế cho `REAL_RUNTIME`, không tự ý hạ AC bắt buộc xuống `ADVISORY`). S5 vẫn chặn (`CTO_REJECT`) với lỗi bảo mật hoặc vi phạm `TIER_C`, mất/hỏng dữ liệu hoặc crash/hỏng hành trình chính, thiếu bằng chứng thật bắt buộc, sai revision hoặc vi phạm phạm vi G6. Khi chỉ còn ca biên phụ `TIER_A` ngoài AC bắt buộc và không phá hủy, ghi `Advisory / Backlog` và ký `CTO_APPROVE`.
- **Dual-RCA khi Owner phát hiện lỗi sau `QA_PASS` (`OL-2026-12-02-A23`, `OL-2026-12-04-A14`).** Bắt buộc phân tách và truy vết đồng thời **(a) Product Root Cause** (nguyên nhân gốc trong mã/hành vi sản phẩm và mọi đường thực thi cùng invariant) và **(b) Defect Escape Root Cause** (vì sao kiểm thử, QA, CTO và Evidence Gate bỏ lọt lỗi — như thiếu AC hành trình thật, đi vòng ranh giới bằng fixture/mock, né kiểm thử để tiết kiệm quota, hoặc báo cáo sai cấp độ bằng chứng). Chuyển bài học thành nguyên tắc tổng quát trong `.agents/rules/error-ledger.md`, khóa bằng test hồi quy và cưỡng chế thực thi trong `acceptance_evidence_gate.mjs` trước khi tiếp tục chặng kế.
- **Phân xử.** Khi gặp mâu thuẫn vật lý không thể đồng thời thỏa mãn, dừng vòng sửa và trình hai phương án cho CTO/Owner. Khi chạm `Escalation Cap = 2`, chuyển `company-arbitrate` theo luật Company.
- **AC qua vòng sửa.** Giữ danh sách AC đã duyệt qua từng vòng, kể cả mục bị bỏ sót ở vòng 1. Khi cập nhật trạng thái AC, đối chiếu bằng chứng còn hiệu lực theo [luật Company](company-workflow.md#hỏi-đáp-đối-soát-đĩa-và-ma-trận-mất-hiệu-lực-theo-phạm-vi-diff). `Frozen Finding Set` giới hạn việc mở finding theo phạm vi ở trên. Với AC bắt buộc, ghi `FAIL` nếu đã xác minh hành vi sai hoặc `CHƯA KIỂM` nếu thiếu bằng chứng. Báo Orchestrator để xử lý trước khi xét ký đạt, kể cả khi mục đó chưa có mã finding.
- **UX Parity từ pha Plan (`R-V2-07`).** Chốt bố cục, thao tác và kết quả mong đợi từ pha Plan. Với Harness web, dùng Headless Browser DOM qua loopback (`127.0.0.1`) theo IDE-07 để kiểm phần trình duyệt. Đối chiếu cả hành trình và phụ thuộc bắt buộc theo [CE-09](codex-execution-contract.md#ce-09--tiêu-chí-nghiệm-thu-phải-đo-được).
- **Verdict suy ra từ bảng cổng**, không từ cảm nhận. Reviewer có thể ghi finding kèm bằng chứng/cách tái hiện, nhưng không miễn một cổng FAIL.
- **Reviewer tự chạy lại mọi lệnh được phép và chạy được**; không chép số từ báo cáo executor (`evidence-and-claims.md` EV-09). Nếu không chạy lại được, ghi “chưa tự chạy lại”, dùng bằng chứng executor đúng nhãn, không mạo nhận tự xác minh.
- Bảng này **bổ sung** `code-audit.md`, không thay finding contract hoặc severity của tài liệu đó.
- **Mốc hiệu lực của các yêu cầu bổ sung 2026-11-11:** các yêu cầu có mã `OL-` ở G1/G8, CE-09 ở G5, phản biện 5 giai đoạn ở G1 và cặp đỏ → xanh ở G4 chỉ chấm với task **bắt đầu sau 2026-11-11 00:50:41 +07:00**. “Bắt đầu” là bằng chứng sớm nhất của task (baseline, lần nhận khóa đầu, file đầu tiên bị sửa), không phải lúc STATUS bị cập nhật muộn. Task trước mốc: ghi `N/A` **cho riêng yêu cầu mới**, kèm lý do; các phần còn lại vẫn chấm. (Sửa mốc 2026-11-11 13:38 để tránh chấm hồi tố.)
- Với ticket tính năng hoặc sửa lỗi thông thường, rà chú thích ở code mới và đoạn sửa trực tiếp. Khi Owner giao chuẩn hóa chú thích JavaScript cả tệp hoặc toàn cây, phạm vi được xác định theo danh mục VCS-07, gồm cả mã có sẵn trong các tệp được giao.

## RS-02 — Bảng cổng

| Cổng | Đo gì | Cách đo | Đạt khi |
|---|---|---|---|
| **G1 Quy trình** | Báo cáo CE-07 theo Track (6 trường Track 1 / 12 trường Track 2 Vòng 1; Delta 4 trường ở Vòng 2+); đã qua đúng cổng CE-03; quyết định owner có mã `OL-` | Đọc báo cáo, mục Quyết định của handoff, đối chiếu `docs/owner-log/` | Đủ bằng chứng theo Track/vòng; thiếu trình bày hình thức trả về Orchestrator bổ sung, **không đẩy về Executor sửa code** |
| **G2 Compile** | Cú pháp và build | Lệnh compiler, syntax check hoặc build ghi trong Plan | Mã thoát đúng, 0 lỗi và không thêm cảnh báo chặn |
| **G3 Test** | Hồi quy và ca mới | Chạy bộ test theo Plan rồi đối chiếu số đạt, thất bại và bỏ qua với baseline | 0 lỗi và đủ ca bắt buộc. Ghi lý do nếu N/A |
| **G4 Test có thật** | Hành vi mới hoặc lỗi đã vá | Chạy RED trên bản trước sửa và GREEN trên bản sửa cho cùng ca có thể tái hiện | Có cặp bằng chứng hoặc ghi ca runtime thủ công cần thực hiện |
| **G5 Truy vết yêu cầu** | Từng AC có trạng thái và căn cứ theo CE-09 | Đối chiếu bảng AC và phần Requirements Check trên đúng revision hoặc gói | `PASS` khi tất cả AC bắt buộc tại mốc đạt. Có AC bắt buộc sai đã xác minh thì `FAIL`. Khi chưa xác minh lỗi và còn thiếu bằng chứng, kể cả bước `OWNER-ONLY`, ghi `BLOCKED` |
| **G6 Phạm vi** | Tệp thay đổi so với Allowed Files | So revision, diff, trạng thái VCS hoặc danh mục tệp của workspace với baseline | 0 tệp vượt phạm vi. Kiểm dấu drift nếu tích hợp |
| **G7 Rủi ro tĩnh** | Lỗi tĩnh, bí mật, chú thích | Chạy scanner theo stack. Đọc cảnh báo và kiểm quanh đoạn sửa. Với yêu cầu chú thích JavaScript áp dụng VCS-07 | 0 lỗi chặn và 0 bí mật. Mọi cảnh báo liên quan đã được xem |
| **G8 Tài liệu & trạng thái** | STATUS, handoff, Plan, mã quyết định và `docs/architecture/*.json` khớp revision | Đối chiếu số liệu, liên kết, mã OL, kết quả Pre-CTO và chạy `node Tools/AIControlPlane/build_architecture_graph.mjs --check` (`OL-2026-12-03-A05`) | Hồ sơ đầy đủ trước khi tích hợp và `build_architecture_graph.mjs --check` thoát `0` (`0` tệp `STALE`/`MISSING`). Thiếu cập nhật đồ thị hoặc lệch metadata → không ký `PASS` |
| **G9 Finding nặng** | Finding `Critical`/`Required` | Theo `code-audit.md`, có `file:line` + test/lệnh/bước tái hiện hoặc chứng cứ đọc code cụ thể | `0` finding nặng. Nghi vấn chưa tái hiện ghi “nghi vấn” và không tự chặn. Comment sai về hợp đồng/rủi ro có thể là finding theo hậu quả; **văn phong cứng hoặc thiếu comment cho `if` không tự là finding nặng** |
| **G10 Runtime** | Luồng thực thi thật từ thao tác người dùng đến kết quả nghiệp vụ cuối cùng | Chạy theo CE-09 & EV-08 trên đúng ứng viên/gói trong môi trường thật đã chốt (không đi vòng bằng fixture/API call thay GUI, không né để tiết kiệm quota, kiểm đủ trạng thái trước/sau và F5/restart) | `PASS` khi mọi bước bắt buộc tại mốc đạt bằng chứng thật (`realComponents` đầy đủ, `mockedComponents` rỗng cho `REAL_RUNTIME`). Sai hành vi → `FAIL`; thiếu công cụ/quyền/bước thật → `BLOCKED` |

Mỗi cổng có đúng một kết quả: `PASS` · `FAIL` · `BLOCKED` (không đo được, có lý do) · `N/A` (không áp dụng, có lý do). **Không bao giờ ghi `PASS` cho cổng chưa đo.** Nhãn `NEEDS_EDITOR_VERIFICATION` là trạng thái/verdict đi kèm những bước owner chưa xác minh, **không** phải kết quả thứ năm của từng cổng; khi chưa thể chạy, đánh cổng tương ứng `BLOCKED` và ghi chi tiết chờ owner.

### RS-02A — Kiểm tra comment thủ công khi review G7/G9

1. Đọc method được sửa và caller liên quan; hỏi comment có đúng **hành vi hiện tại** không.
2. Comment có thêm thông tin quan trọng (lý do, ràng buộc, điều kiện biên, rủi ro, thứ tự), hay chỉ kể lại code?
3. Câu tiếng Việt có chủ thể và hậu quả cụ thể? Có tuyên bố sai về rollback, authority, thread-safety hoặc giao dịch không?
4. Với JavaScript của Harness, đối chiếu JSCC-02/03/12 về tên, nhóm tệp và thứ tự khai báo. Rà VCS-02/06/10 tại từng hàm, vòng lặp, khai báo khó hiểu và nhánh nghiệp vụ. Ghi vị trí cụ thể nếu người mới còn thiếu ví dụ, chủ thể, điều kiện hoặc lý do của một bước.
5. Đánh giá độ đầy đủ theo nội dung mà VCS-02 yêu cầu. Tỷ lệ comment/code chỉ là số đếm.
6. Với yêu cầu chuẩn hóa chú thích JavaScript cả tệp hoặc toàn cây, kiểm bảng phạm vi và độ đầy đủ đầu hàm theo VCS-07 tại G7/G9. Thiếu bằng chứng theo tệp hoặc thiếu mục bắt buộc trong phạm vi đã giao là finding `Required` của tiêu chí chú thích. Ghi rõ phạm vi mà verdict xác nhận. Kết quả cho một làn chỉ sửa vòng lặp áp dụng cho vòng lặp.

Scanner phát hiện mẫu. Reviewer đối chiếu cảnh báo với code, quy định hiện hành và bằng chứng trước khi gắn finding.

## RS-03 — Lệnh kiểm chứng build và test

Lấy lệnh từ Plan hoặc manifest của dự án. Ghi thư mục chạy, revision, phiên bản công cụ, mã thoát và kết quả. Với Harness, dùng `node --check <file>`, `node --test <suite>` và `node Tools/AgentHarness/scripts/clean_room_smoke_test.mjs` khi kiểm bản đóng gói. Lưu log ngoài cây nguồn. Bước cần thao tác tương tác thuộc Owner theo quy định của dự án.

## RS-04 — Suy ra verdict (theo `code-audit.md`)

1. Có ít nhất một cổng `FAIL` → **`Changes required`**.
2. Chưa có cổng `FAIL` và còn cổng áp dụng ở trạng thái `BLOCKED` → **`Unable to determine`**. Ghi phép kiểm còn thiếu và giữ mốc ở trạng thái chờ.
3. Các cổng áp dụng đủ bằng chứng đạt → **`Conformant within audited scope`**. Ghi rõ mốc, phạm vi và mục tiếp tục ở mốc sau theo Plan.

**Kỷ luật bằng chứng:** G7 chỉ xác nhận các phép kiểm đã chạy. Reviewer đọc hợp đồng, tên và vai trò của thành phần, vòng đời tài nguyên và độ chính xác của chú thích theo quy định áp dụng.

## RS-05 — Báo cáo cho owner (tiếng Việt)

1. Bảng: cổng · giá trị đo · ngưỡng · `PASS/FAIL/BLOCKED/N/A` · lệnh chạy hoặc “chưa tự chạy lại”.
2. Finding theo `code-audit.md`, từ nặng đến nhẹ; finding chưa tái hiện được là “nghi vấn”. Nếu vấn đề chỉ là câu comment AI/khó hiểu, dẫn `file:line` và đề xuất câu mới ngắn, tự nhiên; không nâng severity vô căn cứ.
3. Một câu verdict suy ra **chỉ** từ RS-04.
4. Giới hạn trung thực ở RS-04.
5. Đóng review theo `team-workflow.md`: STATUS/ handoff `REVIEWED` hoặc trả lại `IN_PROGRESS`; cập nhật mốc nghiệm thu vào `docs/CONTEXT_CONTINUITY.md` và `docs/STATUS.md`; viết bản dễ đọc vào `docs/owner_review/` theo TW-09.

## Hợp đồng đầu ra theo vai

| Vai | Đầu ra để người nhận kiểm tiếp |
|---|---|
| Orchestrator | Ticket, grant, actor, phạm vi, dependency, kết quả điều phối và quyết định chờ |
| Researcher | Nguồn, revision, phát hiện, mức bằng chứng, giả định và điều chưa biết |
| Planner | Plan, ma trận REQ–AC, phạm vi, hợp đồng, rollback và oracle nghiệm thu |
| Executor | Danh sách tệp, diff, revision, lệnh và kết quả RED/GREEN theo AC |
| QA Tester | Revision, kết quả từng AC, lớp bằng chứng, finding cố định và retest |
| CTO | G1–G10, quyết định, DecisionRecord, rủi ro còn lại và bất đồng |
| Maintainer | Danh mục cập nhật, dẫn chiếu, bốn đồ thị và đầu ra `--check` |
| Custom Role | Hiện vật, tiêu chí, nguồn và giới hạn quyền đã khai trong grant |

### Soft Rubric sau Hard Gates

Chỉ chấm phần mềm sau khi tất cả Hard Gates bắt buộc đạt. Chấm từng mặt rõ ràng, khả năng truy vết, khả năng tái kiểm và khả năng bàn giao theo thang `0` thiếu, `1` có nhưng cần suy luận hoặc thao tác thêm, `2` đủ để kiểm trực tiếp. Mỗi điểm dẫn bằng chứng và nêu thiếu sót. Điểm mềm không bù cho gate bắt buộc.

### DecisionRecord và kiểm thiên vị

Chốt trước tiêu chí và ràng buộc cứng. Ghi nguồn cho từng giả định, dữ kiện, kết quả và rủi ro còn lại. Trả `REJECT_BOTH` nếu cả hai phương án vi phạm ràng buộc cứng. Trả `ABSTAIN` nếu thiếu bằng chứng trọng yếu, kèm thông tin cần bổ sung hoặc spike có giới hạn. Với quyết định rủi ro cao, che định danh nếu khả thi và chấm lại khi đảo thứ tự A/B. Kết luận đổi với cùng dữ kiện phải ghi `DECISION_INSTABILITY` để phân xử trước khi ký. Khi mở lại, dẫn bằng chứng mới trọng yếu và bản ghi được thay thế, giữ lịch sử và ngân sách.

Ghi provenance theo sáu mức `VERIFIED`, `DOCUMENTED`, `INFERRED`, `ASSUMED`, `UNKNOWN`, `CONTRADICTED`. Bản ghi giữ issue, authority, phương án, tiêu chí, revision, chứng cứ theo từng claim, lý do loại, xác minh, rollback, dissent và người chấp nhận rủi ro. Khi cổng kiểm nguồn phát hiện tham chiếu vắng, giữ trạng thái `UNVERIFIED` hoặc `CONTRADICTED` theo kết quả trả về.
