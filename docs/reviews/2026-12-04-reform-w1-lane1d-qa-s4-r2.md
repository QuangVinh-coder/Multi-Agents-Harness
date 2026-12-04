# Báo cáo QA S4 Độc lập (Vòng R2 — `QA_FAIL`) — `reform-w1-lane1d`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23e5d-b512-7242-9dc1-38c253451adb` · `readOnlyVerified: true`)
- **Candidate Revision:** `c7bcfaa7368f5e011dd637c06ec396214304c92f98d2e5f6219228ee358186ab`

**QA S4 R2 · `reform-w1-lane1d`** — Đóng 2/4 finding. F-02 và F-03 còn tái hiện được.

Đã tính lại revision từ 8 tệp, khớp `c7bcfaa7368f5e011dd637c06ec396214304c92f98d2e5f6219228ee358186ab`. SHA-256 nguyên byte của log host khớp `f8a07a6c54952e0ff6ada6e357bd3d9b152bd66a40d13aad4e532417cc8bfac2`. Host ghi nhận `tsc --noEmit` và `vite build` đều `exit 0`.

| Finding | Kết quả kiểm chứng độc lập |
|---|---|
| **F-01 · CLOSED** | Với `modelChoices: []`, cả `UNVERIFIED` và `FAILED` đều trả `ENTITLEMENT_UNVERIFIED` cho model trong catalog Antigravity v2. |
| **F-02 · OPEN** | Khi catalog hồ sơ trả `supportedEfforts: []` nhưng danh mục tổng hợp còn `high`, choice trả đúng `efforts: []`, `defaultEffort: null`. Tuy nhiên, `effortsFor` lấy lại `high` từ `poolModel.efforts`, khiến select effort vẫn bật. `role_routing_matrix.tsx:175,271` |
| **F-03 · OPEN** | Với hồ sơ `ACTIVE`, choice `gemini-4-argon-preview` mang `POLICY_BLOCKED/MODEL_SUNSET` bị lọc khỏi danh sách hồ sơ. Khi policy vẫn liệt kê model này, Role Routing dựng lại option với `disabled: false`. Ca đổi provider sang Antigravity đã chuyển chính model đó cho `updateRole` để lưu. `role_routing_matrix.tsx:44,107,138,238` |
| **F-04 · CLOSED** | Kiểm logic ghi/đọc với storage trong bộ nhớ. Dự án A khôi phục `fast: true` cho đúng hồ sơ/model, dự án B trả `false`, và A trả `false` khi model mất quyền Fast. F5 trên trình duyệt chưa được chạy. |

### Files read in full (C80)

Đã đọc đến EOF cả 8 tệp R2: `account_usage.ts`, `workspace_state.ts`, `desktop_workspace.tsx`, `accounts_and_usage.tsx`, `antigravity_wsl_environments.tsx`, `role_routing_matrix.tsx`, `chat_composer.tsx`, `chat_session.tsx`. Đã đọc toàn bộ hợp đồng tích hợp v1 và báo cáo QA R1.

QA_VERDICT: QA_FAIL

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "FAIL",
  "candidateRevision": "c7bcfaa7368f5e011dd637c06ec396214304c92f98d2e5f6219228ee358186ab",
  "acceptanceResults": [
    {
      "id": "AC-W1-1D-FRONTEND-TYPECHECK",
      "status": "FAIL",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "host-overlay-verify",
      "exitCode": 1,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/reform-w1-lane1d_verify.log"
    }
  ]
}
```
