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
- **Phân vai Comment (`TW-10`, `R-V2-10`, `OL-2026-11-22-A02`, `A03`, `OL-2026-11-26-A32`):**
  - Khi **Codex** là `EXECUTOR` cho file **C# sản phẩm trong `Assets/Scripts/**`**: Codex chỉ viết code/test, không viết comment mới; xong chuyển cho `COMMENTER` (`comment-guard.mjs`). Với code **Node/JS/TS/JSON/docs/Harness** ngoài `Assets/Scripts/**`, Codex tự ghi comment tối thiểu tại chỗ cần thiết và miễn bước `COMMENTER`.
  - Khi **Gemini** hoặc **Claude** là `EXECUTOR`: tự viết comment tiếng Việt chuẩn `VCS-01..10` ngay trong lúc viết code (không sửa `[Tooltip("...")]` trừ khi task yêu cầu).
- Executor không tự review chính diff của mình thay cho reviewer độc lập (`TW-01`).

## CE-01 — Giao diện nhận task và plan

Task thay đổi code/scene/prefab/config có thể đến với Codex theo các cách hợp lệ: owner giao trực tiếp để Codex tự lập plan, Lead giao ticket theo plan do Planner lập từ `docs/plans/*.md`, hoặc owner relay một plan Claude đã lập. `.claude/handoff/plan-template.md` là artifact tương thích được khuyến nghị khi dùng handoff, nhưng không phải prerequisite và không phải dependency của Codex. Executor phải tự xác thực mọi plan trước khi thực thi.

Việc read-only hoặc sửa tài liệu thuần trong Direct Mode dùng phạm vi được giao. Ticket Company về control-plane tuân hai pha và thẩm quyền trong `company-workflow.md`.

Đọc `.claude/handoff/README.md` và checklist rủi ro phù hợp (`native-lifetime-checklist.md`, `singleton-ownership-checklist.md`, `input-blocking-checklist.md`, `stat-formula-checklist.md`, `networking-authority-checklist.md`, `security-abuse-checklist.md`, `backend-payment-checklist.md`, `ds-deploy-checklist.md`) khi task chạm vùng rủi ro đó, kể cả khi plan quên đính kèm.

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
- **Phản biện 5 giai đoạn (bước 5, bắt buộc cho VỪA/LỚN):** Nhìn trước 5 giai đoạn dùng thật trong Unity (mỗi giai đoạn nêu: điều sẽ xảy ra · xung đột với hệ thống hiện có · dấu hiệu cảnh báo sớm · cách giảm):
  1. **Biên dịch và phụ thuộc:** asmdef, `using`, API của Unity 6000.0.74f1/Fusion đang import.
  2. **Dữ liệu serialize và wiring:** đổi tên field (`FormerlySerializedAs`), GUID `.meta`, tham chiếu scene/prefab/ScriptableObject.
  3. **Play Mode:** luồng người chơi thật, trường hợp biên, thứ tự `Awake`/`OnEnable`/`Start`, pause/`timeScale`.
  4. **Online/authority:** ai sở hữu state, client chỉ gửi intent (`AGENTS.md` §6), Wave-Commit (§7).
  5. **Bảo trì và mở rộng:** luật UCC, hệ thống thêm sau, phần code cũ refactor.
- **Owner duyệt trước (`OWNER PRE-APPROVAL`):** Khi prompt giao task có `OWNER PRE-APPROVAL` (hoặc milestone thuộc Plan trong `docs/plans/` đã được owner duyệt kèm Delegation brief), executor không dừng lại ở bước 6 mà làm đủ bước 1–5 và ghi phản biện 5 giai đoạn vào handoff trước khi sửa file đầu tiên. Pre-approval không miễn: ghi ngoài SCOPE, hai luật mâu thuẫn, phá hành vi hiện có, hay mục CE-04 chưa được nêu đích danh.

## CE-04 — Ngưỡng "cần user duyệt"

Nêu tường minh và dừng chờ duyệt **trước khi merge** khi chạm: vòng đời native collection, thêm singleton mới, đổi logic input-blocking, đổi công thức damage/stat, hoặc kỹ thuật tối ưu **chưa có tiền lệ** trong repo (`coding-convention.md` UCC-18, phải giải trình theo 5 tiêu chí trước khi viết).

## CE-05 — Thẩm định plan cho task networking

Với plan chạm Photon/networking: executor phải tự thẩm định các giả định về API/behavior Fusion thực tế của SDK tại `Assets/Photon/Fusion` **trước khi chọn phương án**, và báo cáo giả định nào đúng/sai/chưa chắc (task networking luôn là cỡ LỚN). Không âm thầm tự sửa plan.

## CE-06 — Leo thang khi bế tắc (5 lượt)

Nếu trao đổi với user **quá 5 lượt về cùng một vấn đề chưa giải quyết**, phải dừng trước lần thử thứ 6 và mời user chọn: (1) tiếp tục trong phiên hiện tại, hoặc (2) tạo **stuck-loop report** trung lập theo đúng 7 mục:
1. **Original Task/Goal** · 2. **Symptom** (nguyên văn log/Console) · 3. **Attempts Made** · 4. **Ruled Out** · 5. **Current Code State** · 6. **Suspected Area** (ghi rõ là phỏng đoán) · 7. **Relevant Plan/`CODEBASE_MAP.md` Context**.

## CE-07 — Định dạng báo cáo sau mỗi task (12 trường cho Track 2 / 6 trường rút gọn cho Track 1)

- **Track 1 (`Fast/Standard Patch <= 5 file`, không đổi schema/security — `R-V2-13`):** dùng báo cáo rút gọn 6 trường bắt buộc: `(1) Files Changed & Diff Summary`, `(2) Root Cause / Giải thích cho owner`, `(3) Requirements Check`, `(4) Tests / Verification (RED→GREEN + lệnh chạy)`, `(5) Remaining Risks / Sự cố giữa chừng`, `(6) Documentation Updated`.
- **Track 2 (`Full Company Track` hoặc task `VỪA/LỚN`):** đủ 12 trường bắt buộc:

1. **Skills/Tools Used** — mọi skill đã dùng kèm `SOURCE` và `QUALIFICATION_STATUS` (`SL-10`); nếu chỉ dùng luật nền thì nói rõ.
2. **Options Considered** — cỡ task (NHỎ/VỪA/LỚN) + lý do; **Rejected options** (tên + 1 câu tóm tắt) và **Chosen option — nội dung đầy đủ + danh sách file/hàm dự kiến chạm lập TRƯỚC khi code** (+ danh sách `Files read in full (C80)`).
3. **Pre-Implementation Self-Review & Approval** — câu hỏi làm rõ (+ mã `OL-`, hoặc nói rõ vì sao không cần hỏi); kết quả tự review + phản biện 5 giai đoạn; cổng duyệt đã qua.
4. **Root Cause / Approach Summary** — kèm đoạn **"Giải thích cho owner"** bằng lời dễ hiểu, không thuật ngữ (`UCC-20`).
5. **Files Changed** (kèm đường dẫn nhánh ảo `agents/branches/...` nếu làm trên nhánh ảo).
6. **Changes** — theo từng file: đổi gì, vì sao.
7. **Requirements Check** — đối chiếu từng dòng bảng tiêu chí (CE-09): giá trị đo, ngưỡng, cách kiểm chứng.
8. **Tests / Verification** — cặp test RED→GREEN (G4), kết quả máy quét (`scan-csharp-rules.mjs`, `scan-secrets.mjs`, `comment-guard.mjs verify`), bước Play Mode đã chạy và thứ chưa chạy kèm lý do.
9. **High-Risk Checklist Answers** — trả lời từng câu của checklist rủi ro đính kèm, hoặc "Không áp dụng".
10. **Remaining Risks** — gồm mọi ngưỡng CE-04 đã chạm và mục **"Sự cố giữa chừng"** (mọi lệnh lỗi, verify lệch, việc ngoài dự kiến; không có thì ghi "không có").
11. **Documentation Updated** — section nào của `CODEBASE_MAP.md` / `docs/owner_review/`, hoặc "none needed" kèm lý do.
12. **Follow-up Suggestions** — gợi ý tiếp theo (+ khuyến nghị model/effort cho milestone kế nếu là báo cáo đóng phase).

## CE-08 — Bảo trì tài liệu là một phần của "done"

Khi task làm thay đổi kiến trúc, hành vi hoặc sự thật đã ghi trong `CODEBASE_MAP.md` (hoặc tài liệu có bản dễ đọc trong `docs/owner_review/` theo `TW-09`), cập nhật đúng section bị ảnh hưởng **trước khi** báo done, giữ đúng nhãn độ tin cậy.

## CE-09 — Tiêu chí nghiệm thu phải đo được

Mọi plan (`docs/plans/*.md` hoặc Direct Mode) ghi yêu cầu thành bảng:
`R# (hoặc AC-#) | Hành vi | Đo bằng | Ngưỡng đạt | Cách kiểm | Bằng chứng`
- **Cấm tiêu chí định tính** ("chạy tốt", "ổn định", "mượt", "code sạch").
- Tiêu chí không tự động hóa được → một dòng có/không trong checklist `OWNER-ONLY`.
- Task sửa bug/thêm hành vi có ít nhất một tiêu chí là test RED trước khi sửa → GREEN sau khi sửa (`review-scorecard.md` G4).

## CE-10 — Plan sai: executor dừng (`BLOCKED: plan`), planner viết `Plan fix` sau khi owner duyệt

1. Executor gặp plan sai (file/API không khớp, yêu cầu mâu thuẫn, SCOPE/Allowed Files thiếu file bắt buộc): dừng ngay phần bị ảnh hưởng, ghi `BLOCKED: plan` kèm bằng chứng (`file:line`, log nguyên văn) vào handoff, báo Orchestrator/owner. Không tự đổi hướng hay sửa file ngoài SCOPE.
2. Planner đọc lại code thật theo `C80`, kiểm tra luôn các lỗ hổng liên quan mà executor chưa chạm tới.
3. Giải thích cho owner bằng lời thường: executor vướng gì, vì sao plan gây ra, cách sửa, và điều gì đổi với owner.
4. Khi quyết định sửa nằm trong điều lệ Company đã duyệt tường minh, ghi mandate, scope và revision; ngoài phạm vi hoặc Direct Mode cần quyết định owner (ghi `OL-`). Planner thêm mục `## Plan fix N` kèm `### Plan fix consistency` (Gate 6) vào file plan trong `docs/plans/`, rồi resume đúng thread của executor. **Owner im lặng không phải là duyệt.**
