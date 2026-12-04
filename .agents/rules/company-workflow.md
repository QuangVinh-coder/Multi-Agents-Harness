---
trigger: model_decision
description: "Company Mode khi mở ticket mới. Vai trò, điều kiện dispatch, giao tiếp, QA, quyền duyệt revision và tích hợp dưới một khóa."
---
# Quy trình công ty agent

## Phạm vi áp dụng & Hai đường chạy (`R-V2-06`, `OL-2026-11-26-A22`, `A32`)

Áp dụng cho ticket Company mới (`OL-2026-11-26-X07`, `OL-2026-11-26-A01`..`A32`). Handoff đã mở giữ quy trình tại thời điểm tạo.

- **Track 1 — Thay đổi tác động thấp.** Chọn khi thay đổi cục bộ trong một module và nằm trong hợp đồng hiện có, ví dụ đổi nội dung hiển thị. Không tách Tech Lead riêng. Dùng báo cáo 6 trường theo CE-07, giữ kiểm thử đơn vị `RED -> GREEN` khi sửa hành vi, QA/CTO độc lập và khóa STATUS.
- **Track 2 — Thay đổi cần phối hợp hoặc có tác động đáng kể.** Chọn khi thay đổi kiến trúc, hành vi qua ranh giới module, hợp đồng API hoặc dữ liệu, schema hay di chuyển dữ liệu, bảo mật, xác thực, phân quyền, thanh toán hoặc mạng. Chạy đủ các vai Planner, Researcher, Tech Lead, Executor, Maintainer, Tester và CTO, sau đó tích hợp theo luồng Company.

Planner ghi hành vi và phần phụ thuộc bị ảnh hưởng làm căn cứ chọn Track. Orchestrator đối chiếu khi lập Bảng phân công. Theo OL-2026-12-01-X02, Track được chọn theo mức ảnh hưởng của thay đổi. Phạm vi từng lane theo [module và chức năng](#chia-lane-theo-module-và-chức-năng).

## Ai làm gì (Tháp phân tầng Pluggable Provider — `.agents/config/model-policy.json`)

Dùng [cấu hình phân vai](../config/model-policy.json) để tra nhà cung cấp, mô hình và bộ phân vai mẫu. Bảng phân công ghi các lượt phụ thuộc nhau và nguồn hạn mức dự kiến để Orchestrator áp dụng [chốt hạn mức khi điều phối](control-plane-governance.md#chốt-hạn-mức-khi-điều-phối) trước khi gọi.

| Tầng & Vai | Trách nhiệm & Nguyên tắc vận hành |
| --- | --- |
| **Tầng 0: OWNER** | Quyết sản phẩm, kiến trúc, phạm vi, chi phí, duyệt Plan + Bảng phân công Pha 2, nghiệm thu UAT và quyết định thao tác ghi lên kho mã nguồn. |
| **Tầng 1: ORCHESTRATOR** | Điều phối ticket, giữ khóa `STATUS`, quản lý hộp thư và trả kết quả. Cấm tự lập plan chi tiết, tự viết code sản phẩm hay tự ký merge thay CTO. Giữ [phần dự trữ hạn mức](control-plane-governance.md#chốt-hạn-mức-khi-điều-phối) và dùng Harness Supervisor cùng khóa phiên bản `orchestratorGeneration` (`R-V2-14`). |
| **Tầng 1: PLANNER** | Lập plan đủ Gates 0–6, Bảng chân trị dữ liệu biên, UX Parity từ pha Plan (`R-V2-07`), AC đo được và cập nhật sau Gate 7. |
| **Tầng 1: RESEARCHER** | Khảo sát hiện trạng và tra cứu theo đề bài trước khi Planner soạn Plan. Khi có Plan nháp, tra cứu và rà độc lập dựa trên đúng bản Plan ở Gate 7. Báo cáo cả hai lượt cho Orchestrator. [Công việc và đầu ra](../skills/agent-research/SKILL.md#researcher-làm-gì-khi-nhận-plan) |
| **Tầng 2: DOMAIN TECH LEAD & QA LEAD** | Đồng ký hợp đồng liên mảng (`API/Data Contract`), chia ticket, khai `Allowed Files` và định nghĩa bộ test chấp nhận. |
| **Tầng 3: CODING EXECUTOR** | Viết code + unit test `RED -> GREEN` trong workspace cô lập, gửi diff/hash, log thực chạy và báo cáo CE-07 (6 trường cho Track 1 / 12 trường cho Track 2). |
| **Tầng 3: COMMENTER** | Rà hoặc viết chú thích khi Plan giao riêng vai này và nêu cách xác minh phần mã thực thi giữ nguyên (`TW-10`). |
| **Tầng 3 & 2: TESTER ĐỘC LẬP** | Ký ngoài `authorLineage` của lane. Ưu tiên khác hãng trong nhóm đủ điều kiện và áp dụng TW-11 khi thiếu người ký. Mở **Fresh QA Thread** cho mỗi revision mới, theo dõi đầy đủ AC và áp giới hạn finding theo [RS-01](review-scorecard.md#rs-01--nguyên-tắc). |
| **Tầng 4: CTO TỪNG MẢNG** | Phán quyết độc lập G1–G10 trên đúng `candidate_revision`, xác minh `Execution Attestation`, hoặc chạy **`company-arbitrate`** khi chạm **Escalation Cap = 2** (`R-V2-02`). |
| **MAINTAINER** | Bảo trì luật, skill, tài liệu và **bắt buộc đồng bộ đồ thị kiến trúc `docs/architecture/` (`build_architecture_graph.mjs --check` = `exit 0`) trước `Pre-CTO Sync Gate`** ở mọi chặng có thay đổi mã/luật/skill/cấu hình (`OL-2026-12-03-A05`). Báo xung đột cần Owner quyết theo [luật bảo trì](documentation-cleanup.md#maintainer-trong-company-mode). |
| **Dịch vụ điều phối / Harness** | Cưỡng chế `Assignment Grant`, chạy **Harness Supervisor 0-token** kiểm tra quota/heartbeat (`R-V2-14`), quản lý kho workspace cục bộ của Harness (`HARNESS_DATA_DIR/projects/<projectHash>/workspaces/<laneId>/`, `R-V2-16`), dọn rác SQLite/log (`Storage Janitor`, `R-V2-15`) và kiểm `Main-Tree Drift` trước `company-integrate` (`R-V2-03`). |

## Hai pha gọi phiên (`Auto-Orchestrate` Pha 1 & Cổng duyệt Pha 2 — `R-V2-05`)

Pha 1 gồm khảo sát, lập Plan và rà độc lập bản nháp ở Gate 7 theo [luồng Researcher và Planner](#luồng-researcher-và-planner).

1. **Pha 1 chỉ đọc.** Khi đề bài rõ và nằm trong phạm vi Owner đã giao, Orchestrator được tự giao lượt khảo sát cho Researcher, lượt lập Plan cho Planner và lượt rà Gate 7 cho Researcher độc lập, theo preset đang dùng và quyền của ticket. Ghi nhận phạm vi và người thực hiện. Nếu launcher yêu cầu grant, dùng quyền chỉ đọc có căn cứ từ nhiệm vụ đã giao. Các vai trả kết quả cho Orchestrator, người giữ khóa lưu hồ sơ. Trình Plan đã qua Gate 7 và Bảng phân công Pha 2 để Owner duyệt trước khi thực thi theo quyết định OL-2026-11-30-X53.
2. **Pha 2 (Execution / Có ghi file):** Bắt buộc có Plan `ACTIVE` đã qua Gate 7, Hợp đồng liên mảng (với Track 2), quyết định duyệt của Owner (`Assignment Grant`) và khóa `IN_PROGRESS` của Orchestrator.
3. **Kiểm tra cứng trước khi khởi chạy (`assignment_grant.mjs`):** Đối chiếu `role`, `provider`, `model`, `effort`, `fastMode`, `consumedTurns < maxTurns`, `Argon Sunset Watchdog` và không tự mở model bị cấm (`Gemini 3.8 Flash`, Claude trong cổng Gemini, Claude effort `max`); `Gemini 4 Carbon` theo năng lực tài khoản (`OL-2026-11-30-X12`, không còn `OWNER-LOCKED`).
4. **Quyết định có mở lượt hay xếp chờ.** Áp dụng [chốt hạn mức khi điều phối](control-plane-governance.md#chốt-hạn-mức-khi-điều-phối) cho cả hai pha. Khi có chuyển giao đã được duyệt, lưu mốc bàn giao và giữ đủ `authorLineage` theo [TW-11](team-workflow.md).

### Luồng Researcher và Planner

Theo `OL-2026-11-30-X51` và `X52`, Orchestrator giao việc và điều phối hai lượt Researcher. Researcher **luôn tra cứu thêm trên GitHub và Internet ở cả hai lượt**.

1. **Khảo sát trước khi lập Plan.** Orchestrator giao yêu cầu và kiến trúc Owner đang bàn. Researcher đọc mã nguồn, luồng nghiệp vụ, cấu hình, giao diện, tài liệu, luật, skill và các Plan cần đối chiếu, sau đó tra cứu GitHub và Internet theo [skill của vai này](../skills/agent-research/SKILL.md#tra-cứu-github-và-internet-cho-plan). Researcher báo bằng chứng, xung đột và câu hỏi còn mở về Orchestrator.
2. **Lập Plan.** Orchestrator kiểm báo cáo có đủ đầu vào và trả lại việc cần làm rõ cho Researcher. Sau khi xử lý các điểm còn mở theo quyền của từng vai, Orchestrator chuyển kết quả đã hiệu chỉnh và các quyết định của Owner cho Planner. Planner soạn Plan.
3. **Tra cứu lại trên bản Plan nháp.** Orchestrator giao lại cho Researcher độc lập với người soạn Plan. Researcher đọc đúng bản Plan, tra cứu lại trên GitHub và Internet để kiểm giả định, quyết định, phạm vi và tiêu chí nghiệm thu, rồi báo kết quả Gate 7 về Orchestrator. Orchestrator chuyển phát hiện cho Planner xác minh và sửa khi cần. Planner chịu trách nhiệm nội dung Plan. Orchestrator quản lý giao việc, trạng thái và luồng phản hồi.

## Rà xung đột khi Owner đổi yêu cầu

Áp dụng theo [luật chung của Harness](../../AGENTS.md#rà-xung-đột-khi-owner-đổi-yêu-cầu) và quyết định `OL-2026-11-30-X32`, `X45`, `X51`. Orchestrator giao Researcher rà, nhận kết quả và báo Owner, kể cả khi yêu cầu mới đến giữa một công việc đang triển khai.

1. Trước khi triển khai, Researcher rà toàn bộ mã nguồn, luồng nghiệp vụ và logic xử lý của Harness. Theo dõi các luồng từ giao diện đến máy chủ, xử lý quyền, dữ liệu, cấu hình và các thành phần phụ thuộc, gồm cả nhánh lỗi và hành vi phục hồi.
2. Đối chiếu yêu cầu mới với hành vi đang chạy, luật và toàn bộ tài liệu dự án. Kiểm cả Plan đang soạn, đang thực hiện và đã thực hiện, kể cả Plan đã nghiệm thu. Dùng phạm vi, quyết định, tiêu chí nghiệm thu và kết quả thực tế để phát hiện yêu cầu mới có thể làm đổi nghiệp vụ hoặc phá hành vi đã bàn giao.
3. Researcher báo ngay phát hiện về Orchestrator. Orchestrator tổng hợp và báo Owner. Ghi rõ từng xung đột:
   - **Nội dung mâu thuẫn.** Nêu hành vi hoặc cam kết cũ và yêu cầu mới, kèm nơi xác minh trong mã, luồng chạy, tài liệu hoặc Plan.
   - **Loại và nguyên nhân.** Nêu xung đột về nghiệp vụ, giao diện, dữ liệu, kỹ thuật, phụ thuộc hay quy trình. Chỉ rõ điều kiện và lý do hai yêu cầu không thể cùng được đáp ứng.
   - **Phạm vi và mức độ.** Nêu luồng, người dùng, thành phần phụ thuộc, dữ liệu và Plan nào bị ảnh hưởng. Giải thích mức độ nghiêm trọng theo hậu quả cụ thể, ví dụ luồng chính bị chặn, dữ liệu có thể sai hoặc chỉ lệch cách hiển thị. Ghi rõ hậu quả còn cần xác minh nếu có.
   - **Phương án xử lý.** Trình các lựa chọn, ảnh hưởng và đánh đổi của từng hướng. Chờ Owner quyết định trước khi thay đổi phần xung đột hoặc giao phần đó cho Executor.
4. Ghi quyết định của Owner vào sổ lời Owner. Cập nhật những mục kế hoạch và tiêu chí nghiệm thu bị ảnh hưởng trước khi giao lại. Khi đã rà hết và không phát hiện xung đột, ghi phạm vi đã rà vào bàn giao và tiếp tục theo quyền đã có.

Ví dụ, Owner yêu cầu cho chọn mọi mô hình tài khoản hỗ trợ, trong khi máy chủ vẫn từ chối một mô hình đã chọn được trong giao diện. Báo đây là xung đột giữa nghiệp vụ và ràng buộc máy chủ. Chỉ rõ điều kiện từ chối, luồng chat hoặc phân vai bị ảnh hưởng, cách tái hiện và liệu người dùng có bị chặn gửi lượt hay chỉ gặp sai ở bộ chọn.

## Chia lane theo module và chức năng

Theo `OL-2026-11-30-X46`, Planner và Orchestrator xác định chức năng và ranh giới của từng module trước khi chia lane. Mỗi lane giao một module cùng hành vi cần đạt, phần phụ thuộc, tiêu chí kiểm thử và danh sách đường dẫn `Allowed Files`. Số lượng tệp theo nhu cầu của chức năng trong phạm vi đã duyệt. Nếu công việc liên quan nhiều module, chia theo trách nhiệm của từng module và xác định thứ tự bàn giao qua các điểm nối dùng chung.

## Escalation Cap = 2, Threat Tier A/B/C, `company-arbitrate` & `Main-Tree Drift` (`R-V2-02`, `R-V2-03`)

1. **Phân tầng Threat Model (`TIER_A` / `TIER_B` / `TIER_C`):** Mọi Plan và Grant khai báo `threatTier`: `TIER_A` (công cụ dev cục bộ / UI 1 người dùng), `TIER_B` (luồng nghiệp vụ và tích hợp thông thường), `TIER_C` (phân quyền, ghi dữ liệu nhạy cảm, thanh toán, OAuth và bí mật). Kịch bản lý thuyết ~0% ngoài Threat Tier chỉ ghi `Advisory / Backlog`, cấm chặn merge.
2. **Trần cứng `Escalation Cap = 2` và `Single Owner Escalation = 1 / ticket` (`OL-2026-11-27-A19`):**
   - Sau tối đa **2 vòng `QA_FAIL` liên tiếp** (hoặc ngay khi gặp `TRADEOFF_CONFLICT`), `assignment_grant.mjs` khóa cấp lượt mới cho `EXECUTOR`/`TESTER` (`ERR_ESCALATION_CAP_LOCKED`). Orchestrator **dừng vòng trả sửa**, chuyển CTO gọi `company-arbitrate <branch> <domain> <revision> <ARBITRATED_PASS|RETURN_TO_FIX|ESCALATE_OWNER> <evidence-file> [attestation] [--category <SUBJECTIVE_UX|OUT_OF_TIER_THREAT|PHYSICAL_TRADEOFF_LOCKED|DEFERRED_TO_BACKLOG|OWNER_ACCEPTED_RISK|VERIFIED_FAIL|SECURITY_DEFECT>] [--tier <TIER_A|TIER_B|TIER_C>] [--owner-waiver <OL-ID>] [--backlog-id <RK-NNN>]`, hoặc trình **1 bảng ngắn** để Owner chọn **Accept Risk (`RK-nnn`) / Defer Backlog & Merge** vs **Sửa thêm tối đa 1 lượt cuối**.
   - **Single Owner Escalation (`<= 1` lần hỏi Owner / ticket):** Sau khi Owner đã duyệt gói sửa cuối cho Escalation, `S4` đã ký **`QA_PASS`** và toàn bộ AC bắt buộc tại mốc đã đạt theo CE-09, ghi ca biên phụ `TIER_A` không mất dữ liệu thành `Advisory / Backlog`. CTO ký `CTO_APPROVE` nếu chỉ còn các ca biên này. Giới hạn một lần trình Owner cho nhóm ca biên giữ nguyên.
   - **Rào cứng bảo mật/chất lượng:** `company_merge.mjs` từ chối tuyệt đối `ARBITRATED_PASS` cho `VERIFIED_FAIL`/`SECURITY_DEFECT`, cho bằng chứng có `exitCode !== 0`, hoặc dùng Waiver vượt lỗi trên `TIER_C`. Mọi `ARBITRATED_PASS` đều gắn `needsOwnerAck: true`.
3. **Bằng chứng QA bất biến theo vòng & Pre-CTO Sync Gate:** Mỗi vòng QA lưu file riêng (`docs/reviews/<date>-<slug>-qa-r<N>.md`) và `company_merge.mjs` tự lưu snapshot bất biến `evidenceSnapshot` để `company-arbitrate` không bị `ERR_QA_EVIDENCE_TAMPERED`. Trước khi gọi CTO `S5`, Orchestrator chạy lượt **Maintainer bắt buộc** (`node Tools/AIControlPlane/build_architecture_graph.mjs` + `--check` = `exit 0`, `OL-2026-12-03-A05`), chạy `company-pre-cto-check`, đồng bộ `docs/handoff/`, kiểm trường bàn giao trong `BRANCH_HANDOFF.md` và đối chiếu bảng AC cùng revision theo [CE-09](codex-execution-contract.md#ce-09--tiêu-chí-nghiệm-thu-phải-đo-được). Lượt phân xử dùng bằng chứng QA theo thẩm quyền ở trên. Lượt xét ký đạt cần đủ kết quả cho AC bắt buộc tại mốc.
4. **Chống ghi đè cây chính (`Main-Tree Drift Guard`, `R-V2-03`):** Trước khi `company-integrate` ghi đè file ra cây chính, script băm `SHA-256` thực tế của toàn bộ `allowedFiles` trên cây chính so với `baselineHashes` lúc khởi tạo; nếu cây chính đã bị sửa bởi Owner/bạn cùng nhóm trong lúc nhánh đang chạy, lệnh dừng ngay với lỗi `ERR_MAIN_TREE_DRIFT` (không ghi đè một phần). Khi Owner ra lệnh tích hợp trực tiếp có biên nhận (`OWNER_DIRECT_OVERRIDE`), bắt buộc đóng reservation bằng `company-close-override <branch> <revision> <OL-ID> <receipt.json>` để bảo toàn lịch sử và giải phóng đường dẫn cho lát kế tiếp.
5. **Credential không treo (`R-V2-01`):** `company_merge.mjs` đọc credential qua `COMPANY_CREDENTIAL_FILE` hoặc stdin có giới hạn thời gian (`readStdinBounded <= 5s`) — cấm treo vô hạn chờ nhập mật khẩu.

## Vòng sửa sau QA

Theo quyết định OL-2026-12-01-X03, tính vòng sửa từ lúc QA phát hiện lỗi trên bản Executor bàn giao. Orchestrator theo dõi từng finding trong handoff cùng bằng chứng, kể cả khi đổi agent hoặc phiên.

1. QA ghi mã finding, revision, thao tác tái hiện, kết quả mong đợi và kết quả thực tế. Orchestrator chuyển bằng chứng để Executor xác định hướng sửa.
2. Mỗi lỗi thử tối đa năm hướng thực sự khác nhau. Sau mỗi lần sửa, QA kiểm lại lỗi gốc và hồi quy liên quan trên bản ứng viên mới. Hướng sau phải đổi giả thuyết hoặc cơ chế xử lý so với mọi hướng đã thất bại. Đổi agent, chạy lại cùng phép kiểm hoặc gửi lại cùng yêu cầu duyệt không tạo thành hướng mới.
3. Đạt thì đóng finding và tiếp tục các bước QA còn lại. Khi cả năm hướng chưa đạt, Orchestrator dừng cấp lượt sửa cho finding đó và trình Owner lỗi còn mở, năm hướng cùng bằng chứng, kết quả từng hướng và phương án còn lại.
4. Cổng cấp lượt hiện vẫn có ngưỡng kỹ thuật ở mục trên. Nếu chặn trước khi hết số hướng, ghi rõ điểm chặn, số hướng đã dùng và bằng chứng. Xử lý qua quy trình phân xử hiện có trong phạm vi được duyệt. Cơ chế cấp lượt theo từng finding cần được đồng bộ để thực thi đủ vòng.

## Hỏi đáp, Đối soát đĩa và Ma trận mất hiệu lực theo phạm vi Diff

1. **Hộp thư có cấu trúc:** Mỗi tin lưu `messageId`, `taskId`, `lane`, `conversationId`, `replyTo`, `type`, `fromActor`, `toActor`, `timestamp`, `planRevision`, `candidateRevision`, `evidenceRef` và `closeCondition`.
2. **Tự đối soát đĩa sau khi mất phiên chat (`Disk-to-Handoff Auto-Reconciliation`):**
   - Khi phiên chat bị ngắt sau khi subagent đã ghi báo cáo (`docs/research/**` hoặc `BRANCH_MANIFEST.json`) xuống đĩa nhưng file handoff `.md` chưa kịp cập nhật (vẫn ghi `"Chưa gọi Gemini"`), lệnh `manage_virtual_branch.mjs reconcile` và khóa `IdempotencyKey` lấy trạng thái thực đã xác thực trên đĩa làm chuẩn, tự động đồng bộ trạng thái `COMPLETED_ON_DISK` và chặn gọi lặp provider.
3. **Ma trận mất hiệu lực theo phạm vi Diff (`Scoped Revision Invalidation`):**
   - Khi một bản sửa lỗi tạo ra `candidate_revision` mới (`rev-B`), mọi chữ ký `QA_PASS` và `CTO_APPROVE` của **mảng có file thay đổi (`dirtyFiles` đổi hash) và đường tích hợp liên mảng** tự động mất hiệu lực và phải kiểm/ký lại trên `rev-B`. Các phép kiểm tĩnh độc lập của mảng có `0 byte diff` giữa `rev-A` và `rev-B` được phép bảo lưu tham chiếu theo hash nhánh để không đốt quota chạy lại vô ích.

## Ứng viên, Tích hợp và Cổng Đóng Gói Bản Dùng Được (`Clean-Room Release Gate`)

1. `company-init <branch> <grant.json>` gắn `ticket`, `author` (hoặc `authorLineage`), `qa`, `ctos` theo mảng, `mergeCto` và `allowedFiles`.
2. `company-revision <branch>` tính mã băm Merkle `SHA-256` của toàn bộ ứng viên.
3. `company-qa <branch> <revision> PASS|FAIL <evidence-file>` và `company-cto <branch> <domain> <revision> APPROVE|REJECT <evidence-file>` xác thực bằng credential riêng của từng vai và khóa cứng vào `revision`. Nếu 1 byte trong nhánh ứng viên bị sửa sau khi ký, `revision` đổi và `company-integrate` tự động từ chối cả lô.
4. **Phân biệt `Code Integrated` và `Deliverable Ready` (`Clean-Room Release Gate`):**
   - Với task mà Owner yêu cầu bàn giao sản phẩm/ứng dụng có thể dùng ngay (ví dụ gói cài đặt hoặc tính năng xuất file), sau khi `company-integrate` hoàn tất phải có thêm bước đóng gói artifact, kiểm tra `SHA-256`, chạy **Smoke Test ở thư mục sạch ngoài thư mục mã nguồn** và đính kèm `Release Receipt` cùng cầu dao vận hành (Feature Flag / giới hạn tải) trước khi báo hoàn tất cho Owner.
   - Đối chiếu AC ở mốc tích hợp và mốc bàn giao theo [CE-09](codex-execution-contract.md#ce-09--tiêu-chí-nghiệm-thu-phải-đo-được). Bằng chứng gói ghi mã băm của đúng bản giao. AC giao diện của mốc bàn giao cần kết quả toàn luồng trên bản đó. Mốc nghiệm thu giữ chờ khi còn AC bắt buộc chưa đạt hoặc chưa kiểm.

## Độc lập QA và CTO theo OL-2026-12-03-A14

Reviewer làm việc trong phiên sạch, dùng model khác hoặc hãng khác với tác giả và các thành viên liên quan trong `authorLineage`. Định danh `actorId` theo `<provider>:<model>-<effort>-<role>`. Đổi effort, vai hoặc tài khoản mà vẫn dùng cùng hãng và model không tạo độc lập. Cùng tài khoản có thể dùng model khác trong phiên sạch khi đủ quyền và hạn mức.

Orchestrator dùng `company-reassign-reviewer` để đổi reviewer theo thẩm quyền của grant. Ghi người cũ, người mới, lý do, mã OL, phiên sạch và revision được kiểm. Đối chiếu lại độc lập và `verifyDispatchReadiness` trước lượt mới. Lưu lịch sử phân công, chữ ký, lượt đã dùng và bộ đếm QA.
