# Báo cáo QA S4 Độc lập (Vòng R2 — `QA_FAIL` · `Escalation Cap = 2`) — `reform-w1-lane1c`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23d9c-7bf0-74f0-a207-fabd98f019e6` · `readOnlyVerified: true`)
- **Candidate Revision:** `2485e6bb7e9cd81838d4bfabb528428399e88ed369929589c0b5787996ffad7b`

**`AC-W1-1C-CAPABILITY-POOL` chưa đạt.** Revision tính lại từ bốn tệp khớp `2485e6bb7e9cd81838d4bfabb528428399e88ed369929589c0b5787996ffad7b`. F-02 và F-05 đã đóng. Năm finding còn lỗi chặn.

| Finding | Kết quả kiểm định R2 |
|---|---|
| F-01 · OPEN | Codex đã chặn workspace lệch và `account:null`. Khi `account/read` trả `{}` và hồ sơ chưa có workspace ID, fixture vẫn nhận `COMPLETE/VERIFIED` dù thiếu danh tính. [provider_capability_discovery.mjs:700](/D:/Multi-Agents-Harness/agents/branches/feature/lane3-w1-lane1c-capability-pool/gemini-4-neon-high/Tools/AgentHarness/src/core/provider_capability_discovery.mjs:700) |
| F-02 · CLOSED | Chiếu snapshot v2 của hồ sơ A sang B trả `SNAPSHOT_PROFILE_MISMATCH`, `snapshotRevision:null` và danh sách effort rỗng. |
| F-03 · OPEN | Khi refresh usage thất bại và nhóm `LIVE` cũ thiếu mốc thời gian, snapshot trả `USAGE_ENTITLEMENT_REFRESH_FAILED` nhưng hồ sơ vẫn hiện `AVAILABLE`. Nhóm mới rỗng cũng giữ quyền cũ. [global_account_pool_service.mjs:449](/D:/Multi-Agents-Harness/agents/branches/feature/lane3-w1-lane1c-capability-pool/gemini-4-neon-high/Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs:449) · [provider_capability_discovery.mjs:1067](/D:/Multi-Agents-Harness/agents/branches/feature/lane3-w1-lane1c-capability-pool/gemini-4-neon-high/Tools/AgentHarness/src/core/provider_capability_discovery.mjs:1067) |
| F-04 · OPEN | Với danh mục Antigravity cũ và nhóm quyền còn hạn, cùng model Neon hiện `AVAILABLE` trong `pool.models` và `ENTITLEMENT_UNVERIFIED` trong `modelChoices`. [provider_capability_discovery.mjs:1479](/D:/Multi-Agents-Harness/agents/branches/feature/lane3-w1-lane1c-capability-pool/gemini-4-neon-high/Tools/AgentHarness/src/core/provider_capability_discovery.mjs:1479) |
| F-05 · CLOSED | Standby nhận `null` thành công. Cả chuỗi và object đều giữ đúng `projectId`. |
| F-06 · OPEN | Khi usage đổi trong lúc refresh, revision bên trong `profile` khớp nhau, nhưng `capabilities.snapshotRevision` ở cấp ngoài khác `profile.modelChoices[].snapshotRevision` trong cùng phản hồi `UPDATED`. [global_account_pool_service.mjs:996](/D:/Multi-Agents-Harness/agents/branches/feature/lane3-w1-lane1c-capability-pool/gemini-4-neon-high/Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs:996) |
| F-07 · OPEN | Single-flight đã dùng chung. Runtime tạo pool thiếu broker, nên Codex và Antigravity native vẫn đi qua `runProbe(null)` mà không giữ lease. [orchestration_runtime.mjs:1968](/D:/Multi-Agents-Harness/Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs:1968) · [global_account_pool_service.mjs:230](/D:/Multi-Agents-Harness/agents/branches/feature/lane3-w1-lane1c-capability-pool/gemini-4-neon-high/Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs:230) |

Log Host khớp SHA-256 đã giao, ghi **16/16 PASS**, 0 blocker JSCC. QA kiểm F-01–F-06 bằng fixture trong bộ nhớ và truy vết F-07 trên đường gọi sản phẩm. R2 là lần `QA_FAIL` liên tiếp thứ hai, chuyển CTO phân xử theo Escalation Cap.

### Files read in full (C80)

| Tệp ứng viên | Dòng đã đọc |
|---|---:|
| `usage_probes.mjs` | 1–811 |
| `antigravity_windows_subsystem_transport.mjs` | 1–890 |
| `provider_capability_discovery.mjs` | 1–1561 |
| `global_account_pool_service.mjs` | 1–1072 |

QA_VERDICT: QA_FAIL

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "FAIL",
  "candidateRevision": "2485e6bb7e9cd81838d4bfabb528428399e88ed369929589c0b5787996ffad7b",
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
