---
trigger: model_decision
description: "Sổ ghi nguyên văn lời owner (docs/owner-log/): khi nào ghi, ghi gì, mã OL-, đọc bằng grep. Đọc khi owner giao việc, trả lời câu hỏi, sửa, duyệt, hoặc báo kết quả chạy hoặc kiểm thử."
---
# Sổ ghi nguyên văn lời owner

Luật dùng chung cho mọi agent (Claude, Codex, Antigravity và mọi executor khác). Canonical: `.agents/rules/owner-dialogue-log.md`.

Plan, handoff và history lưu **điều agent hiểu**. Sổ này lưu **đúng chữ owner nói**, câu agent đã hỏi, và câu owner trả lời, để phiên sau (kể cả sau compact, khi transcript đã mất) kiểm lại được lời gốc. Bằng chứng cần sổ này: sau lần compact 2026-11-11, nhận xét dài của owner về `ShopOffer`/`ShopInventory` chỉ còn bản tóm tắt trong context của Claude. Ý tưởng học từ dự án riêng của owner `Capcut_Codex_Tool` (rule 05), viết lại cho dự án này (owner chốt 2026-11-11, `OL-2026-11-11-C06`).

## OL-01 — Ở đâu

- `docs/owner-log/YYYY-MM.md`: một file mỗi tháng, **chỉ ghi thêm**. Template và bảng chữ cái agent: `docs/owner-log/README.md`.
- Mọi agent được ghi thêm vào sổ **bất cứ lúc nào, không cần giữ khóa** trong STATUS (ngoại lệ của `team-workflow.md` TW-02). Ghi sổ không phải là thay đổi code hay thay đổi phạm vi task.
- Không sửa, không xóa mục cũ. Mục ghi sai → thêm mục mới loại `CORRECTION`, nêu mã mục bị sửa.
- Ghi vào **cuối** file qua lệnh chuẩn **`node Tools/AIControlPlane/log_owner_dialogue.mjs`** (khóa nguyên tử `wx`, tự sinh mã `OL-`, tự kiểm enum 5 giá trị của `Loại:` và tự che bí mật — `R-V2-09`, `OL-2026-11-26-A32`). Nếu ghi thủ công khi file vừa bị agent khác ghi thêm, đọc lại rồi ghi thêm; không bao giờ ghi đè cả file từ bản cũ trong bộ nhớ.

## OL-02 — Khi nào ghi (ngay trong lượt đó, trước khi làm tiếp)

| Loại | Khi |
|---|---|
| `REQUEST` | Owner giao việc mới, thêm yêu cầu, hoặc đổi hướng |
| `QUESTION` | Agent đã hỏi owner (AskUserQuestion hoặc hỏi bằng chữ) và owner đã trả lời |
| `CORRECTION` | Owner sửa agent, chê kết quả, hoặc bác một đề xuất |
| `APPROVAL` | Owner duyệt hoặc bác plan, phương án, kết quả review, nghiệm thu bằng lời tường minh. Im lặng, timeout hoặc tin của agent không cấp quyền. Quyết định dựa trên mandate trích đúng mã OL đã có |
| `RUNTIME_FEEDBACK` | Owner báo kết quả kiểm thử, build hoặc chạy ứng dụng, và kết quả đó làm đổi plan hoặc kết luận |

Không ghi: chào hỏi, "ok"/"tiếp tục", nhờ in một lệnh, câu hỏi chỉ cần giải thích mà không có quyết định nào. Phân vân thì ghi.

## OL-03 — Ghi gì (nguyên văn)

- **Lời owner:** nguyên văn, đúng ngôn ngữ owner dùng, giữ cả lỗi gõ.
- **Câu agent hỏi:** nguyên văn, đủ mọi lựa chọn (nhãn + mô tả), đánh dấu lựa chọn agent khuyên.
- **Câu owner trả lời:** nguyên văn, kể cả ghi chú tự do hay "Other".
- **Một dòng "Đã ghi vào":** agent hiểu thế nào, và đã ghi vào đâu (handoff / luật / plan / history).
- **Không chép secret.** Thay bằng `[REDACTED]`. Giữ nguyên ranh giới dữ liệu nhạy cảm của dự án đang mở, kể cả chuỗi kết nối, cấu hình xác thực và mã dùng một lần.
- **Phần dài thì tóm trong ngoặc vuông:** ảnh, log, đoạn dán dài, ví dụ `[dán 120 dòng log chạy]`, `[ảnh chụp màn hình thiết lập]`. Đoạn dán là **báo cáo của agent khác** thì tóm tắt, không chép (báo cáo agent là claim, `evidence-and-claims.md` EV-09). Đoạn dán là **chính ý kiến của owner** (owner soạn sẵn rồi dán) thì chép nguyên văn như lời owner.

## OL-04 — Mã mục

`OL-YYYY-MM-DD-<chữ agent><NN>`:

- Chữ agent: `C` Claude, `X` Codex, `A` Antigravity. Agent khác thì owner chọn một chữ chưa dùng và ghi vào bảng trong `docs/owner-log/README.md`.
- `NN` đếm số mục của agent đó trong ngày, bắt đầu từ `01`. Ngày theo giờ máy `+07:00`.
- Tiêu đề mục: `### OL-2026-11-11-C01 — <chủ đề ngắn>`.
- Trước khi ghi, grep `OL-<ngày>-<chữ>` trong file tháng để lấy số kế tiếp. Mã đã dùng thì không dùng lại.

## OL-05 — Dùng sổ

- Mục "Quyết định" của handoff, plan, và [`docs/CONTEXT_CONTINUITY.md`](../../docs/CONTEXT_CONTINUITY.md) **trích mã `OL-`** của mọi quyết định owner mà chúng ghi lại.
- **Bắt đầu phiên, sau compact, resume** (`team-workflow.md` TW-04): grep sổ của tháng này và tháng trước theo tên file handoff hoặc plan của task **cộng đọc 10 tiêu đề `### OL-` cuối cùng** (`R-V2-10`) để không bỏ lỡ quyết định mới nhất của owner.
- **Trước khi hỏi owner** (`control-plane-governance.md` CPG-09): grep theo chủ đề. Nếu owner đã trả lời rồi thì trích mã, chỉ hỏi lại "câu trả lời này còn đúng không".
- **Không bao giờ đọc cả file tháng.** Chỉ grep theo mã, tên file, hoặc từ khóa.
- Quyết định cũ hơn ngày 2026-11-11 không có mã `OL-` thì không có bản nguyên văn: nói rõ như vậy, không đoán ý owner.
- Sổ này **không thay** bảng quyết định sản phẩm `OD-xx` trong tài liệu kiến trúc (`control-plane-governance.md` CPG-08). `OD-xx` là quyết định đã chốt; sổ này lưu lời gốc dẫn tới quyết định. Nếu một `OD-xx` mới sinh ra từ một trao đổi đã ghi sổ, ghi kèm mã `OL-` ở bảng OD.
- Phân biệt với `docs/owner_review/` (TW-09): owner_review là bản dễ đọc **agent viết cho owner**; owner-log là **lời owner nói với agent**.

## OL-06 — Ghi bù từ transcript cũ

Khi ghi bù một trao đổi đã qua: vẫn dùng đúng loại ở OL-02, đặt ngày trong mã theo **ngày của trao đổi**, và thêm dòng `- **Ghi bù:** <thời điểm ghi bù> từ transcript <mã phiên>`. Câu agent hỏi không còn nguyên văn thì ghi `[tóm tắt: ...]`, không viết lại như thể nguyên văn.

## OL-07 — Kiểm tự động

Dùng `log_owner_dialogue.mjs` để kiểm khi ghi mục mới. Khi rà hồ sơ, đối chiếu mã duy nhất, ngày/tháng, nhãn bắt buộc, loại mục và liên kết từ handoff, lịch sử và báo cáo. Chạy `scan_secrets.mjs` để kiểm chuỗi nhạy cảm.

## OL-08 — Xác minh thẩm quyền khi đóng hoặc hoãn REQ

Với `DEFERRED` và `SUPERSEDED`, ghi `authorityEvidence` gồm `olId`, `decisionKind`, `verbatimExcerpt`, `excerptSha256`, `targetKeywords` và `dispositionVerb`. Chuẩn hóa xuống dòng LF và bỏ khoảng trắng hai đầu trích đoạn trước khi băm UTF-8. So đoạn nguyên văn trong đúng mục OL, loại quyết định được phép, đối tượng và hành động cụ thể. Một câu hỏi hoặc quyết định về đối tượng khác không cấp quyền. Dùng `--verify-plan` để phát hiện `ERR_INVALID_OL_AUTHORITY` và `ERR_SEMANTIC_AUTHORITY_MISMATCH`. Nếu ngữ nghĩa chưa xác định, chuyển thẩm định độc lập Gate 7 trước khi cấp grant.
