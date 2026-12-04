# Phán quyết Phân xử Domain CTO S5 (`wave1_gemini_1c`) — `reform-w1-lane1c` R2
- **Domain CTO:** `codex:gpt-6.2-sol-xhigh-cto` (`threadId: 01a23e5d-b4c7-7403-9c86-9695ed08e974` · `readOnlyVerified: true`)
- **Candidate Revision:** `2485e6bb7e9cd81838d4bfabb528428399e88ed369929589c0b5787996ffad7b`
- **Decision:** `RETURN_TO_FIX`

### Phân xử Domain CTO S5 · `wave1_gemini_1c`

**`RETURN_TO_FIX` cho `reform-w1-lane1c` R2** (`2485e6bb7e9cd81838d4bfabb528428399e88ed369929589c0b5787996ffad7b`). Revision tính lại khớp hồ sơ QA. Hai lượt `QA_FAIL` liên tiếp chạm `Escalation Cap = 2`. `F-02` và `F-05` đã `CLOSED`. Phán quyết dựa trên đối chiếu tĩnh và hồ sơ QA.

### Năm điểm bắt buộc đóng ở R3

1. **F-01** — Chỉ trả `COMPLETE/VERIFIED` khi `account/read` xác nhận danh tính, workspace khớp nếu đã khai báo, và danh mục đã đọc hết trang. `{}` hoặc tài khoản thiếu định danh phải trả `FAILED/UNVERIFIED` với `ACCOUNT_IDENTITY_UNVERIFIED`, kể cả khi hồ sơ chưa có workspace ID.
2. **F-03** — Chặn quyền Antigravity khi dữ liệu hết hạn hoặc thiếu mốc xác nhận còn hạn. Khi refresh thất bại, giữ `USAGE_ENTITLEMENT_REFRESH_FAILED` xuyên các lần đọc, chặn hydrate từ nhóm cũ. Nhóm mới rỗng phải xóa quyền model cũ.
3. **F-04** — Dùng cùng kết quả đánh giá theo hồ sơ cho `pool.models`, `modelChoices`, trạng thái provider và `capable`, kể cả với danh mục Antigravity cũ. Chỉ đưa model vào `pool.models` khi lựa chọn tương ứng là `AVAILABLE`.
4. **F-06** — Trong phản hồi `UPDATED`, dùng một snapshot hiệu lực sau khi hợp nhất usage. Revision ở `capabilities`, `profile.capabilities` và `profile.modelChoices[]` phải trùng khi usage đổi giữa lúc refresh.
5. **F-07** — Trong `global_account_pool_service.mjs`, khi `broker == null`, Codex và Antigravity native phải giữ lease từ hàng đợi cấp module theo `profileId`, xuyên các instance và khi rebind. Nhả lease trong `finally` và giữ hỗ trợ `broker.acquireProbeLease`. Việc nối `broker` tại `orchestration_runtime.mjs:1968` thuộc riêng Lane 2A (`AC-W2-2A-RUNTIME-WIRING`).

### Files read in full (C80)

- `2026-12-04-reform-w1-lane1c-qa-s4-r1.md`, `2026-12-04-reform-w1-lane1c-qa-s4-r2.md`, `2026-12-03-reform-integration-contract.md`
- Nhánh R2: `provider_capability_discovery.mjs`, `global_account_pool_service.mjs`, `usage_probes.mjs`, `antigravity_windows_subsystem_transport.mjs`
- Cây chính: `model_policy.mjs`

ARBITRATION_DECISION: RETURN_TO_FIX
