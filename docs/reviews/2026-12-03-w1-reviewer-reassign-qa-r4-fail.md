# Báo cáo QA S4 Độc lập R4 — `reform-w1-reviewer-reassign`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23bba-aa00-7050-aba1-db48690d468f` · `readOnlyVerified: true`)
- **Candidate Revision:** `3627aaab2b0e920cd1704058c2382543b4dd1fd9f6e8bde8f53f05b813936400`
- **Finding:** `CTO-R2-01-MANDATORY-FIELDS` (`TIER_C`): R4 để `roleTag` và `effort` là tùy chọn khi người gọi lược bỏ trường đó khỏi chuỗi `nextReviewerIdentifier` (`!parsedReviewer.roleTag` và `slotEffort && parsedReviewer.effort`). Cần bắt buộc mặt có đủ cả `effort` (khi slot khai `effort`) lẫn `roleTag` (`qa|tester|s4` hoặc `cto|s5`), và bổ sung 2 ca kiểm từ chối khi vắng `effort` và vắng `roleTag`.

QA_VERDICT: QA_FAIL
