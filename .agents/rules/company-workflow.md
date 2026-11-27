---
trigger: model_decision
description: "Company Mode khi mở ticket mới. Vai trò, điều kiện dispatch, giao tiếp, QA, quyền duyệt revision và tích hợp dưới một khóa."
---
# Quy trình công ty agent

## Phạm vi áp dụng & Hai đường chạy (`R-V2-06`, `OL-2026-11-26-A22`, `A32`)

Áp dụng cho ticket Company mới (`OL-2026-11-26-X07`, `OL-2026-11-26-A01`..`A32`). Handoff đã mở giữ quy trình tại thời điểm tạo.

- **Track 1 — Fast / Standard Patch (`<= 5 file`, không đổi schema/DB, không chạm security/auth/payment/Unity networking):** bỏ qua bước tách Tech Lead riêng và dùng báo cáo rút gọn 6 trường (`CE-07` / `R-V2-13`), vẫn giữ đủ unit test `RED -> GREEN`, kiểm độc lập (`TESTER`/`CTO`) và khóa `STATUS`.
- **Track 2 — Full Company Track (`> 5 file` hoặc chạm kiến trúc, đa mảng, schema, security, networking):** chạy đủ tháp phân tầng `PLANNER` → `RESEARCHER` (Gate 7) → `TECH LEAD` → `EXECUTOR` → `TESTER` → `CTO` → `company-integrate`.

## Ai làm gì (Tháp phân tầng Pluggable Provider — `.agents/config/model-policy.json`)

Bảng model, provider (`antigravity`, `codex`, `claude`, `customProviderSchema`), chính sách **Codex Fast Speed 1.5x** (`auto_promo | always_on | off`, mốc khuyến mãi Business tới `2026-12-31T17:00:00Z`) và bộ cấu hình mẫu (**Role Presets**: `do-an-3-default`, `claude-codex-hybrid`, `all-codex`, `all-claude`) được quản lý **tại một nguồn duy nhất `.agents/config/model-policy.json`** (`R-V2-12`, `OL-2026-11-26-A31`, `A32`). Tỷ lệ phân tải giữa các hãng được **định tuyến động theo Live Usage** (`R-V2-12`), thay thế mốc cứng 70/30 cũ.

| Tầng & Vai | Trách nhiệm & Nguyên tắc vận hành |
| --- | --- |
| **Tầng 0: OWNER** | Quyết sản phẩm, kiến trúc, phạm vi, chi phí, duyệt Plan + Bảng phân công Pha 2, nghiệm thu UAT và check-in Plastic. |
| **Tầng 1: ORCHESTRATOR** | Điều phối ticket, giữ khóa `STATUS`, quản lý hộp thư và trả kết quả. Cấm tự lập plan chi tiết, tự viết code sản phẩm hay tự ký merge thay CTO. Được bảo vệ chống chết cứng bằng **Harness Supervisor (0-token)**, **ngưỡng sàn 20% quota** (không để worker ăn sạch usage của Orchestrator) và khóa phiên bản **`orchestratorGeneration`** (`R-V2-14`). |
| **Tầng 1: PLANNER** | Lập plan đủ Gates 0–6, Bảng chân trị dữ liệu biên, UX Parity từ pha Plan (`R-V2-07`), AC đo được và cập nhật sau Gate 7. |
| **Tầng 1: RESEARCHER** | Chỉ đọc 100% (`run_research.mjs`), khảo sát Pha 1 hoặc rà soát Gate 7, kèm `file:line`, `read_only_verified: true`, chặn `[PROMPT_INJECTION_BLOCKED]`. |
| **Tầng 2: DOMAIN TECH LEAD & QA LEAD** | Đồng ký hợp đồng liên mảng (`API/Data Contract`), chia ticket, khai `Allowed Files` và định nghĩa bộ test chấp nhận. |
| **Tầng 3: CODING EXECUTOR** | Viết code + unit test `RED -> GREEN` trong workspace cô lập, gửi diff/hash, log thực chạy và báo cáo CE-07 (6 trường cho Track 1 / 12 trường cho Track 2). |
| **Tầng 3: COMMENTER** | Chỉ áp dụng cho C# sản phẩm dưới `Assets/Scripts/**` do Codex viết (`comment-guard.mjs`, `TW-10`); miễn cho Node/JS/TS/docs (`R-V2-10`). |
| **Tầng 3 & 2: TESTER ĐỘC LẬP** | Độc lập 100% với `authorLineage` của lane (ưu tiên khác hãng model; fallback phiên sạch có `Execution Attestation` ký hash source + test để tránh `Account Exhaustion Deadlock`, `R-V2-04`). Mở **Fresh QA Thread** cho mỗi revision mới, áp **Baseline-Only G9** (chỉ mở lỗi trên AC đã chốt, regression mới hoặc lỗi bảo mật/an toàn rõ ràng — `R-V2-02`). |
| **Tầng 4: CTO TỪNG MẢNG** | Phán quyết độc lập G1–G10 trên đúng `candidate_revision`, xác minh `Execution Attestation`, hoặc chạy **`company-arbitrate`** khi chạm **Escalation Cap = 2** (`R-V2-02`). |
| **Dịch vụ điều phối / Harness** | Cưỡng chế `Assignment Grant`, chạy **Harness Supervisor 0-token** kiểm tra quota/heartbeat (`R-V2-14`), quản lý kho workspace cục bộ của Harness (`HARNESS_DATA_DIR/projects/<projectHash>/workspaces/<laneId>/`, `R-V2-16`), dọn rác SQLite/log (`Storage Janitor`, `R-V2-15`) và kiểm `Main-Tree Drift` trước `company-integrate` (`R-V2-03`). |

## Hai pha gọi phiên (`Auto-Orchestrate` Pha 1 & Cổng duyệt Pha 2 — `R-V2-05`)

1. **Pha 1 (`Auto-Orchestrate` chỉ đọc):** Khi Owner giao bài toán rõ ràng, Orchestrator được phép tự gọi `RESEARCHER`/`PLANNER` chỉ đọc theo preset đang kích hoạt trong `.agents/config/model-policy.json` (tuyệt đối không sửa file sản phẩm), rồi trình **một lần duy nhất** gồm Plan đã qua Gate 7 + Bảng phân công Pha 2 để Owner duyệt (`OL-2026-11-26-A22`).
2. **Pha 2 (Execution / Có ghi file):** Bắt buộc có Plan `ACTIVE` đã qua Gate 7, Hợp đồng liên mảng (với Track 2), quyết định duyệt của Owner (`Assignment Grant`) và khóa `IN_PROGRESS` của Orchestrator.
3. **Kiểm tra cứng trước khi khởi chạy (`assignment_grant.mjs`):** Đối chiếu `role`, `provider`, `model`, `effort`, `fastMode`, `consumedTurns < maxTurns`, `Argon Sunset Watchdog` và không tự mở model bị khóa (`Gemini 4 Carbon`, `Gemini 3.8 Flash`).
4. **Chuyển đổi tài khoản & Slot (`Account Pool` — `R-V2-04`, `OL-2026-11-26-A26`, `A27`):**
   - **Auto-Failover (Tự động):** áp dụng cho đổi chéo hãng (`Codex <-> Gemini <-> Claude`), đổi Workspace hợp lệ (`Business <-> Personal` trên cùng một phiên/tài khoản) và API Key trả phí (nếu người dùng nạp).
   - **Chuyển nick OAuth cá nhân thứ 2:** mặc định hiện thông báo + nút 1-chạm trên giao diện Harness (hoặc cấu hình do chủ máy tự bật có nhận thức rủi ro), không bao giờ gán cứng tên tài khoản hay bí mật vào repo. Mọi slot tham gia đều lưu vào `authorLineage` và chụp `CONTINUATION_BUNDLE.json`.

## Escalation Cap = 2, Threat Tier A/B/C, `company-arbitrate` & `Main-Tree Drift` (`R-V2-02`, `R-V2-03`)

1. **Phân tầng Threat Model (`TIER_A` / `TIER_B` / `TIER_C`):** Mọi Plan và Grant khai báo `threatTier`: `TIER_A` (công cụ dev cục bộ / UI 1 người dùng), `TIER_B` (Unity Client / Gameplay), `TIER_C` (Dedicated Server Authority, Backend Auth, PayOS Webhook, OAuth/Secret Broker). Kịch bản lý thuyết ~0% ngoài Threat Tier chỉ ghi `Advisory / Backlog`, cấm chặn merge.
2. **Trần cứng `Escalation Cap = 2`, `Single Owner Escalation = 1 / ticket` & Cỡ lane `<= 6` file mới (`OL-2026-11-27-A19`):**
   - Mỗi lane Company Mode giới hạn tối đa **`<= 6` file mã nguồn mới** (lát lớn như 10+ module bắt buộc tách thành 2 lane nhỏ để `S3` xong trong 1 lượt build + tối đa 1 lượt sửa).
   - Sau tối đa **2 vòng `QA_FAIL` liên tiếp** (hoặc ngay khi gặp `TRADEOFF_CONFLICT`), `assignment_grant.mjs` khóa cấp lượt mới cho `EXECUTOR`/`TESTER` (`ERR_ESCALATION_CAP_LOCKED`). Orchestrator **dừng vòng trả sửa**, chuyển CTO gọi `company-arbitrate <branch> <domain> <revision> <ARBITRATED_PASS|RETURN_TO_FIX|ESCALATE_OWNER> <evidence-file> [attestation] [--category <SUBJECTIVE_UX|OUT_OF_TIER_THREAT|PHYSICAL_TRADEOFF_LOCKED|DEFERRED_TO_BACKLOG|OWNER_ACCEPTED_RISK|VERIFIED_FAIL|SECURITY_DEFECT>] [--tier <TIER_A|TIER_B|TIER_C>] [--owner-waiver <OL-ID>] [--backlog-id <RK-NNN>]`, hoặc trình **1 bảng ngắn** để Owner chọn **Accept Risk (`RK-nnn`) / Defer Backlog & Merge** vs **Sửa thêm tối đa 1 lượt cuối**.
   - **Single Owner Escalation (`<= 1` lần hỏi Owner / ticket):** Sau khi Owner đã duyệt gói sửa cuối cho Escalation và `S4` đã ký **`QA_PASS`** cùng **100% bất biến `TIER_C` PASS**, **cấm mở thêm vòng sửa hay quay lại hỏi Owner lần 2** cho ca biên phụ `TIER_A` không mất dữ liệu (CTO bắt buộc ghi `Advisory / Backlog` và ký `CTO_APPROVE`).
   - **Rào cứng bảo mật/chất lượng:** `company_merge.mjs` từ chối tuyệt đối `ARBITRATED_PASS` cho `VERIFIED_FAIL`/`SECURITY_DEFECT`, cho bằng chứng có `exitCode !== 0`, hoặc dùng Waiver vượt lỗi trên `TIER_C`. Mọi `ARBITRATED_PASS` đều gắn `needsOwnerAck: true`.
3. **Bằng chứng QA bất biến theo vòng & Pre-CTO Sync Gate:** Mỗi vòng QA lưu file riêng (`docs/reviews/<date>-<slug>-qa-r<N>.md`) và `company_merge.mjs` tự lưu snapshot bất biến `evidenceSnapshot` để `company-arbitrate` không bị `ERR_QA_EVIDENCE_TAMPERED`. Trước khi gọi CTO `S5`, Orchestrator bắt buộc chạy `company-pre-cto-check` và đồng bộ `docs/handoff/` + kiểm `BRANCH_HANDOFF.md` đủ trường để không lãng phí lượt CTO vì lệch metadata `G1/G8`.
4. **Chống ghi đè cây chính (`Main-Tree Drift Guard`, `R-V2-03`):** Trước khi `company-integrate` ghi đè file ra cây chính, script băm `SHA-256` thực tế của toàn bộ `allowedFiles` trên cây chính so với `baselineHashes` lúc khởi tạo; nếu cây chính đã bị sửa bởi Owner/bạn cùng nhóm trong lúc nhánh đang chạy, lệnh dừng ngay với lỗi `ERR_MAIN_TREE_DRIFT` (không ghi đè một phần). Khi Owner ra lệnh tích hợp trực tiếp có biên nhận (`OWNER_DIRECT_OVERRIDE`), bắt buộc đóng reservation bằng `company-close-override <branch> <revision> <OL-ID> <receipt.json>` để bảo toàn lịch sử và giải phóng đường dẫn cho lát kế tiếp.
5. **Credential không treo (`R-V2-01`):** `company_merge.mjs` đọc credential qua `COMPANY_CREDENTIAL_FILE` hoặc stdin có giới hạn thời gian (`readStdinBounded <= 5s`) — cấm treo vô hạn chờ nhập mật khẩu.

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
   - Với task mà Owner yêu cầu bàn giao sản phẩm/ứng dụng có thể dùng ngay (như ứng dụng Harness M2 hoặc tính năng xuất file), sau khi `company-integrate` hoàn tất phải có thêm bước đóng gói artifact, kiểm tra `SHA-256`, chạy **Smoke Test ở thư mục sạch ngoài thư mục mã nguồn** và đính kèm `Release Receipt` cùng cầu dao vận hành (Feature Flag / giới hạn tải) trước khi báo hoàn tất cho Owner.
