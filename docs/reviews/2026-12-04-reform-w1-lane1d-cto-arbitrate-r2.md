# Phán quyết Phân xử Domain CTO S5 (`wave1_gemini_1d`) — `reform-w1-lane1d` R2
- **Domain CTO:** `codex:gpt-6.2-sol-xhigh-cto` (`threadId: 01a23e64-50ba-78f3-868b-c51089a18c07` · `readOnlyVerified: true`)
- **Candidate Revision:** `c7bcfaa7368f5e011dd637c06ec396214304c92f98d2e5f6219228ee358186ab`
- **Decision:** `RETURN_TO_FIX`

**CTO S5 · `reform-w1-lane1d` R2** (`c7bcfaa7368f5e011dd637c06ec396214304c92f98d2e5f6219228ee358186ab`)

Xác nhận **F-01 và F-04 đã CLOSED** theo QA R2. F-04 được xác minh bằng storage trong bộ nhớ. Sau hai vòng `QA_FAIL`, R3 giới hạn ở hai sửa đổi trong `role_routing_matrix.tsx`:

1. **F-02 (L167–177).** Trong `effortsFor`, ưu tiên effort `AVAILABLE` từ choice của model. Khi `profileChoices.length > 0` hoặc hồ sơ `ACTIVE` có choice cho model, giữ kết quả `[]` nếu thiếu effort khả dụng. Chỉ dùng `poolModel.efforts` khi thiếu choice để select effort không bật nhầm.
2. **F-03 (L44, L93, L138, L238).** Giữ choice `POLICY_BLOCKED`, kể cả lý do `MODEL_SUNSET`, khi `evaluateProviderModelAvailability` tính khả dụng. Nếu policy còn khai báo model bị chặn hoặc khai tử, ẩn option hoặc đặt `disabled: true` để thao tác đổi provider không chọn và lưu model đó qua `updateRole`.

### Files read in full (C80)

- [QA R1](/D:/Multi-Agents-Harness/docs/reviews/2026-12-04-reform-w1-lane1d-qa-s4-r1.md) và [QA R2](/D:/Multi-Agents-Harness/docs/reviews/2026-12-04-reform-w1-lane1d-qa-s4-r2.md).
- [role_routing_matrix.tsx](/D:/Multi-Agents-Harness/agents/branches/feature/lane4-w1-lane1d-react-ui/gemini-4-neon-high/Tools/AgentHarness/frontend/src/panels/role_routing_matrix.tsx), dòng 1–284.
- `account_usage.ts`, `workspace_state.ts`, `desktop_workspace.tsx` trong nhánh R2 và `desktop_preferences.ts` trên cây chính.

ARBITRATION_DECISION: RETURN_TO_FIX
