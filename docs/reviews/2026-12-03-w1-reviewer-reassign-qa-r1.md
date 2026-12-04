# Báo cáo QA S4 Độc lập R1 — `reform-w1-reviewer-reassign`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23ba5-c60c-7990-b467-a395f73ae401` · `readOnlyVerified: true`)
- **Candidate Revision:** `de02bda4605c2a213bb1dc382c549955573ef6ee4ad2057c3067e7e4ffbbdada`
- **Findings:**
  - `F-01` (`TIER_C`): Khi đổi reviewer bằng `reassignCompanyReviewer()`, cần xoay khóa xác thực mới trong `credentialHashes` và thu hồi hiệu lực khóa cũ để người cũ không ký dưới tên người mới.
  - `F-02` (`TIER_C`): Khi đổi reviewer sau khi đã có verdict `PASS`/`APPROVE` trên cùng revision, `preCtoCheck()` và `integrate()` phải vô hiệu hóa chữ ký trước thời điểm `REVIEWER_REASSIGNMENT` và chỉ chấp nhận chữ ký của reviewer mới sau mốc đổi người.

QA_VERDICT: QA_FAIL
