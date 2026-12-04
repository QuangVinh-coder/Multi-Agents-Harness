# Báo cáo QA S4 Độc lập R10 — `reform-w1-reviewer-reassign`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23c06-e87e-73f3-8266-68de6fdd9647` · `readOnlyVerified: true`)
- **Candidate Revision:** `c541d6ffdc5ee8dea0f3b48c1ec3e0e963da27e450ed88e062a18acfe26729da`

**`F-01` còn OPEN (`TIER_C`).** `F-02`, `CTO-R2-01` và `CTO-R5-01` giữ trạng thái **CLOSED**.
1. Tuổi lượt thực thi (`company_merge.mjs:805`): không mặc định `slotAttemptIdsAtReassignment` thành `[]` khi thiếu trên bản ghi cũ và bắt buộc đối chiếu `Date.parse(executionRecord.updatedAt) >= Date.parse(reassignmentRecord.at)`.
2. Tra phiên Codex chạy trên lane (`company_merge.mjs:743`): `BRANCH_MANIFEST.json` và `agents/branches/.control/launch/*.json` lưu `threadId` cho Codex, cần đọc cả `threadId` lẫn `conversationId`.
3. Thu hồi khóa (`company_merge.mjs:682`): bọc cả `readdirSync` để lỗi khác `ENOENT` ném đúng `ERR_CREDENTIAL_PURGE_FAILED`, và khớp chính xác số lượng ca kiểm trong `BRANCH_HANDOFF.md`.

QA_VERDICT: QA_FAIL
