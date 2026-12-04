# Báo cáo QA S4 Độc lập (Vòng R3 — `QA_FAIL`) — `reform-w1-lane1c`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23e70-41d8-7922-91b4-56b479a0178a` · `readOnlyVerified: true`)
- **Candidate Revision:** `8b1f91a7fe14d77ab6b6121c072399200030f2b66eac4de1e5a8b01aeb973dc8`

**`AC-W1-1C-CAPABILITY-POOL` chưa đạt R3.** Hai finding còn mở là F-01 và F-03. QA tái hiện cả hai bằng fixture trong bộ nhớ trên mã ứng viên.

Revision tính lại từ bốn tệp khớp `8b1f91a7fe14d77ab6b6121c072399200030f2b66eac4de1e5a8b01aeb973dc8`. SHA-256 nguyên byte của log host khớp `47de87c81911d8b9a0d200eea3089c21631a553492f806f279902a39db33c46c`. Host ghi `VERIFY_W1_1C_R3_ALL_PASSED`, 16/16 test Phase 2 đạt và 0 JSCC blocker.

| Finding | Kết quả kiểm định |
|---|---|
| **F-01 · OPEN** | Khi chưa có `workspaceId`, `{}` trả đúng `FAILED/UNVERIFIED` và `ACCOUNT_IDENTITY_UNVERIFIED`. Nhưng `{account:{planType:"plus"}}` vẫn trả `COMPLETE/VERIFIED`, `capable=true`. Dòng 584 của `provider_capability_discovery.mjs` chấp nhận cả trường không định danh. |
| **F-02 · CLOSED** | Giữ kết luận R2 về chặn snapshot khác hồ sơ. |
| **F-03 · OPEN** | Nhóm hết hạn bị chặn, nhóm mới rỗng xóa quyền cũ và nhóm cũ thiếu mốc không ghi đè `USAGE_ENTITLEMENT_REFRESH_FAILED`. Tuy nhiên, khi đọc snapshot v2 còn hạn chứa quyền `VERIFIED` thiếu cả hai mốc và không có nhóm usage mới, dòng 1159 trả nguyên snapshot. Hồ sơ báo `capable=true`, Neon hiện `AVAILABLE` và xuất hiện trong `pool.models`. |
| **F-04 · CLOSED** | Với danh mục cũ và nhóm còn hạn, Neon và provider cùng `ENTITLEMENT_UNVERIFIED`, `pool.models` rỗng, `capable=false`. |
| **F-05 · CLOSED** | Giữ kết luận R2 về standby và `projectId`. |
| **F-06 · CLOSED** | Khi usage đổi trong lúc refresh, phản hồi `UPDATED` có cùng revision ở `capabilities`, `profile.capabilities` và mọi `modelChoices`. |
| **F-07 · CLOSED** | Hai instance cùng `profileId` nhưng khác thư mục chạy tuần tự. Antigravity native chờ Codex nhả lease trong `finally` sau lỗi. Đã kiểm cả nhánh `broker.acquireProbeLease`. Nối broker runtime thuộc Lane 2A. |

### Files read in full (C80)

`provider_capability_discovery.mjs` (1–1622), `usage_probes.mjs` (1–811), `antigravity_windows_subsystem_transport.mjs` (1–890), `global_account_pool_service.mjs` (1–1145). Đã đọc trọn báo cáo QA R2 và phán quyết CTO S5 R2.

QA_VERDICT: QA_FAIL

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "FAIL",
  "candidateRevision": "8b1f91a7fe14d77ab6b6121c072399200030f2b66eac4de1e5a8b01aeb973dc8",
  "acceptanceResults": [
    {
      "id": "AC-W1-1C-CAPABILITY-POOL",
      "status": "FAIL",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "host-overlay-verify",
      "exitCode": 1,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/reform-w1-lane1c_verify.log"
    }
  ]
}
```
