# Báo cáo QA S4 Độc lập R12 (`FAIL`) — `reform-w1-reviewer-reassign`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23c2a-d63f-7622-b8b6-8680fddb1406` · `readOnlyVerified: true`)
- **Candidate Revision:** `11e15b616d4e442d904c43a2784a58a02f48ffe3cad017eab0c1e39ccf5b797d`

**F-01 / QA-R12-01 còn OPEN (`Required`, `TIER_C`):** R12 đã chặn đúng trường hợp CTO R11 nêu khi cấp lại grant cùng `slotId` nhưng đổi `effort`. Tuy nhiên, `assignment_grant.mjs:583` cho phép bên gọi truyền tường minh `rawSpec.grantId`, nên nếu grant hiện hành đổi vai trò của slot từ `TESTER` sang `EXECUTOR` và giữ nguyên `grantId`, `slotId`, `provider`, `model`, `effort`, `verifyAssignedReviewerSessionExecuted` chưa đối chiếu `assignedSlot.role` với `TESTER` (cho QA) hoặc `CTO` (cho CTO) và chưa đối chiếu `tableSha256` bất biến.

`F-02`, `CTO-R2-01` và `CTO-R5-01` giữ trạng thái **CLOSED**.

QA_VERDICT: QA_FAIL
