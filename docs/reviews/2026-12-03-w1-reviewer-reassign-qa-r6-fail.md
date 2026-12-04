# Báo cáo QA S4 Độc lập R6 — `reform-w1-reviewer-reassign`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23bca-24c0-7ca1-a336-362e7de93f93` · `readOnlyVerified: true`)
- **Candidate Revision:** `31575abb618a92f0f57b93f4f56229e61a11747363d139dd2c89ad0aae808ef6`

 **`CTO-R5-01` còn OPEN (`TIER_C`).** `F-01`, `F-02` và `CTO-R2-01` giữ trạng thái **CLOSED**.
Nếu hồ sơ nhánh lưu reviewer ở vai còn lại bằng định danh tài khoản cũ (ví dụ `reform-w1-lane1b` lưu `gemini:dquangvinh2005-ultra` trong khi `AssignmentGrant` ghi cả `TESTER` và `CTO` dùng `gemini-4-neon`), `canonicalActorModelKey()` trả `null` và `.filter(Boolean)` bỏ qua reviewer đó khỏi phép so sánh. Cần xác định model của reviewer hiện hành từ phân công có thẩm quyền hoặc từ chối đổi khi chưa xác định được trước khi xoay khóa.

QA_VERDICT: QA_FAIL
