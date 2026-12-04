# Báo cáo Domain CTO S5 R11 (`REJECT`) — `reform-w1-reviewer-reassign`
- **Domain CTO:** `codex:gpt-6.2-sol-xhigh-cto` (`threadId: 01a23c17-d14b-7421-bcc2-23d97f488f4b` · `readOnlyVerified: true`)
- **Candidate Revision:** `d109faecbf05cbf9ab6a0ae262da63fbb65688ac9d55c04e6c2bd8a41748b319`

**F-01 (`Required`, `TIER_C`) vẫn mở** trên revision `d109faecbf05cbf9ab6a0ae262da63fbb65688ac9d55c04e6c2bd8a41748b319`:
1. Khi đổi reviewer, `company_merge.mjs` lưu `assignedSlotId` và mốc lượt nhưng chưa lưu `assignedGrantId` và cấu hình `(provider, model, effort)` của reviewer mới, đồng thời chưa đối chiếu chúng với cả `AssignmentGrant` hiện hành lẫn checkpoint launcher khi ký/tích hợp (nếu cấp lại AssignmentGrant giữ nguyên `slotId` nhưng đổi cấu hình reviewer, lượt mới của cấu hình khác vẫn thỏa cổng ký).
2. `G10`: Bằng chứng nghiệm thu cần chạy lượt launcher thực tế (`new_codex_thread.mjs`) sau khi đổi reviewer và kiểm ca từ chối khi cấp lại grant với cùng mã slot nhưng cấu hình reviewer khác.
3. `G1`: Phiên CTO R12 cần đọc trọn 100% tệp ứng viên theo `C80`.

CTO_VERDICT: CTO_REJECT
