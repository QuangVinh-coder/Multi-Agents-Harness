# Báo cáo QA S4 Độc lập (`QA_FAIL`) — `reform-w1-lane1d`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23d75-ec3b-7620-9232-5e6ed53ded72` · `readOnlyVerified: true`)
- **Candidate Revision:** `a1160975a56064730844a9a1e45e4d803914e49ba217d5f8e7cf894a44ec077a`

**QA S4 · `reform-w1-lane1d`** — Đã tính lại revision từ 8 tệp ứng viên, khớp `a1160975a56064730844a9a1e45e4d803914e49ba217d5f8e7cf894a44ec077a`.

**`AC-W1-1D-FRONTEND-TYPECHECK` đạt.** TypeScript kiểm cả 8 tệp trên mã nền, trả 0 lỗi. SHA-256 của log Host khớp yêu cầu, `tsc --noEmit` và Vite đều `exit 0`. Kiểm độc lập BR-026 ghi nhận **0 lỗi mới**, 608 nợ cũ. Ca hồi quy Phase 3 về workspace, quota 0% và dữ liệu hỏng đạt 1/1. Tương thích Playwright 3.1/3.2 vẫn chưa được xác minh trên revision này.

**Bốn lỗi chặn còn mở**

| Mã | Bằng chứng trên ứng viên |
|---|---|
| F-01 | Với snapshot Antigravity v2 có `entitlement.status = UNVERIFIED`, `modelChoices = []` và model chỉ xuất hiện trong catalog, hàm trả `AVAILABLE`. Thẻ tài khoản và Composer vì thế nhận sai quyền. `account_usage.ts:460` |
| F-02 | Cùng ca trên, `supportedEfforts = []` sinh `low/medium/high`, mặc định `low`. Hợp đồng §1.4 yêu cầu danh sách rỗng và mặc định `null`. Role Routing cũng tự sinh ba mức này. `account_usage.ts:348`, `role_routing_matrix.tsx:172` |
| F-03 | Render React với một hồ sơ `ACTIVE` có model `POLICY_BLOCKED` cho thấy option vẫn chọn được. Khi đổi provider mà mọi option đều bị vô hiệu, handler còn lấy option đầu để lưu route. `role_routing_matrix.tsx:108`, `role_routing_matrix.tsx:220` |
| F-04 | Lựa chọn lưu theo dự án thiếu `fast`. Sau F5, workspace khởi tạo Fast bằng `false`, làm mất lựa chọn đã bật dù cùng hồ sơ, model và effort. `chat_composer.tsx:27`, `desktop_workspace.tsx:137` |

### Files read in full (C80)

Đã đọc từ dòng 1 đến EOF của **8/8** tệp trong `Tools/AgentHarness/frontend/src/`. Dưới đây là dòng cuối có nội dung. Log Host tính thêm phần rỗng sau ký tự xuống dòng cuối.

| Tệp | Dòng | Tệp | Dòng |
|---|---:|---|---:|
| `contracts/account_usage.ts` | 580 | `contracts/workspace_state.ts` | 106 |
| `application/desktop_workspace.tsx` | 523 | `panels/accounts_and_usage.tsx` | 482 |
| `panels/antigravity_wsl_environments.tsx` | 534 | `panels/role_routing_matrix.tsx` | 255 |
| `chat/chat_composer.tsx` | 652 | `chat/chat_session.tsx` | 416 |

QA_VERDICT: QA_FAIL

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "FAIL",
  "candidateRevision": "a1160975a56064730844a9a1e45e4d803914e49ba217d5f8e7cf894a44ec077a",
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
