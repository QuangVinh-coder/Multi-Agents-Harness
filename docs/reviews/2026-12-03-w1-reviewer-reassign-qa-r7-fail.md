# Báo cáo QA S4 Độc lập R7 — `reform-w1-reviewer-reassign`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23bd8-b5e9-7ee1-8a2c-93f29840e653` · `readOnlyVerified: true`)
- **Candidate Revision:** `a9e7d5f12bddb87bc35b330e4aac0b00cdd706f87fbb694a06cdadb23f93a52b`

**`CTO-R5-01` còn OPEN (`TIER_C`).** `F-01`, `F-02` và `CTO-R2-01` giữ trạng thái **CLOSED**.
Qua đọc trực tiếp mã R7 (`company_merge.mjs:559`), `evaluatePostReassignmentReviewerSet()` so từng CTO với QA và tác giả nhưng bỏ sót phép so giữa các CTO (`seenReviewerModelKeys`), khiến trên nhánh nhiều domain sau khi đổi QA, hai CTO hiện hữu có thể trùng `provider:model` dù khác effort. Cần đối chiếu mỗi CTO với các model reviewer đã gặp và xác nhận cả cổng đổi reviewer, `preCtoCheck` lẫn `integrate` đều từ chối trường hợp trùng model giữa hai domain.

QA_VERDICT: QA_FAIL
