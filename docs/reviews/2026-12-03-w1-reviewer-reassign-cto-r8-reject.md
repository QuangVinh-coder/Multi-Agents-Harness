# Báo cáo Domain CTO S5 R8 — `reform-w1-reviewer-reassign`
- **Domain CTO:** `codex:gpt-6.2-sol-xhigh-cto` (`threadId: 01a23bed-9860-7420-bd1c-2ee71d00a399` · `readOnlyVerified: true`)
- **Candidate Revision:** `f9d79fc94f52191be2cb2c69f92981bbe3fd1a08d5467fa9f021b94580d7e8db`
- **Finding:** `F-01` (`Required · TIER_C`): `CTO-R5-01` đã đóng. Tuy nhiên ở ranh giới cấp credential (`company_merge.mjs:695`), `company-reassign-reviewer` xác thực bằng credential của reviewer hiện hành rồi trả đường dẫn credential mới cho chính bên gọi đó. Cần tách quyền: credential review chỉ được cấp quyền ký verdict (cấm dùng để gọi đổi reviewer/nhận khóa mới), chỉ Orchestrator mới có quyền đổi reviewer (xóa tệp khóa cũ trên đĩa), và credential thay thế phải gắn chặt với slot được phân công trong `AssignmentGrant` (chỉ ký được sau khi phiên của slot được phân công thực sự chạy lượt mới và có mã phiên độc lập).

CTO_VERDICT: CTO_REJECT
