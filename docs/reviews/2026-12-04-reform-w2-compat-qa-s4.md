# Báo cáo QA S4 Độc lập — Hotfix `reform-w2-hotfix-v30-and-legacy-compat` (`QA_PASS`)
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23f33-0ee3-7f33-abc8-5a9f83864849` · `readOnlyVerified: true`)
- **Candidate Revision:** `84925789ec18c62e1dca5feb000f475bb9bdea926bab64260d854daec2768c4a`

Đạt cả 5 tiêu chí trên revision `84925789ec18c62e1dca5feb000f475bb9bdea926bab64260d854daec2768c4a`.

1. Trong `handleWorkerAction`, khi dispatch mới, `assertProviderCompliance` kiểm trạng thái tài khoản và ranh giới dữ liệu trước `assertGrantProfileTuple` và `checkExecutionTuple`. F-24 được xét trước entitlement.
2. Cấu hình production không cấp hook nào có thể bật `allowLegacyFixture`. QA kiểm trực tiếp và xác nhận cả snapshot thiếu lẫn snapshot chỉ chứa `fixture-model` đều bị chặn khi dùng cờ production.
3. QA xác nhận danh mục thật `COMPLETE` chỉ có `gemini-4-hydrogen` chặn yêu cầu `gemini-4-neon` bằng `ENTITLEMENT_UNVERIFIED`, kể cả khi bật cờ fixture. Cả hai cách lưu `COMPLETE` đều đạt. Ngoại lệ danh mục chỉ có `fixture-model` cần hook fixture. `POLICY_BLOCKED` vẫn chặn.
4. Diff năm tệp test giữ đủ 1.324 vị trí assertion. Các thay đổi chỉ cập nhật schema đích `v30`, schema tương lai `v31` và liệt kê 15 cột trong ba lệnh `INSERT timeline_events`. Phép so sánh byte vẫn giữ nguyên.
5. `company-revision` xác nhận đúng bảy tệp. SHA-256 log khớp `33459b39915683d0b590cc60f28affafb45257d43cf573429b9daa4707a4f5dc`. Host ghi nhận 139/139 và 38/38 ca đạt. QA kiểm riêng bảy ca entitlement/policy trong bộ nhớ.

**Files read in full (C80)** — `account_capability_coordinator.mjs`, `BRANCH_HANDOFF.md`, `BRANCH_MANIFEST.json`. Đã rà toàn bộ diff của `orchestration_runtime.mjs` và năm tệp test.

QA_VERDICT: QA_PASS

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "PASS",
  "candidateRevision": "84925789ec18c62e1dca5feb000f475bb9bdea926bab64260d854daec2768c4a",
  "acceptanceResults": [
    {
      "id": "AC-W2-COMPAT-LEGACY-AND-V30",
      "status": "PASS",
      "evidenceClass": "RUNTIME_SYSTEM_VERIFICATION",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "node scratch/run_w2_compat_hotfix_and_finish_w2.mjs (10/10 compat + Stage 3.2 + Dynamic suites PASS)",
      "exitCode": 0,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/reform-w2-compat_verify.log",
      "rawOutputSha256": "33459b39915683d0b590cc60f28affafb45257d43cf573429b9daa4707a4f5dc"
    }
  ]
}
```
