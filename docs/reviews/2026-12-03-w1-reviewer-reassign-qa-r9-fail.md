# Báo cáo QA S4 Độc lập R9 — `reform-w1-reviewer-reassign`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23bfd-9339-7ae0-987b-184262eb96e3` · `readOnlyVerified: true`)
- **Candidate Revision:** `0694aee6d9cf43c037833ebed94541b5701a75c071f964b3598a63e3b5a4d387`

**`F-01` còn OPEN (`TIER_C`).** `F-02`, `CTO-R2-01` và `CTO-R5-01` giữ trạng thái **CLOSED**.
1. `verifyAssignedReviewerSessionExecuted()` (`company_merge.mjs:734`) mới chỉ so `threadId`/`conversationId` với lịch sử chứ chưa đối chiếu với bản ghi thực thi thực tế của lượt chạy trên slot (`agents/branches/.control/launch/grant-threads/<threadId>.json` hoặc `BRANCH_MANIFEST.json` khớp `taskId`, `slotId`, `attemptId` mới trong `consumedAttemptIds`), nên khi bộ đếm đã tăng, một UUID giả khác vẫn thỏa điều kiện.
2. `purgeRevokedCredentialFiles()` (`company_merge.mjs:691`) nuốt mọi ngoại lệ của `unlinkSync`, khiến lỗi xóa thực sự (`EBUSY`/`EPERM`) vẫn báo đổi reviewer thành công khi tệp khóa cũ còn trên đĩa.

QA_VERDICT: QA_FAIL
