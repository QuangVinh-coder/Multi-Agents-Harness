# Báo cáo QA S4 Độc lập (`QA_FAIL`) — `reform-w1-lane1c`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23d64-4c10-7f80-a8e0-adfa33fe3b6d` · `readOnlyVerified: true`)
- **Candidate Revision:** `ae6f1fa198557dd626a885a23fdc33cb530f7fac09f05758c2a5d64e15fb3381`

**AC-W1-1C-CAPABILITY-POOL không đạt.** Tôi đã tính lại revision từ manifest và nội dung bốn tệp. Kết quả khớp `ae6f1fa198557dd626a885a23fdc33cb530f7fac09f05758c2a5d64e15fb3381`.

### Lỗi chặn còn mở

| ID | Kết quả đối chiếu hợp đồng v1 |
|---|---|
| F-01 | Codex yêu cầu workspace A, `account/read` trả B hoặc `account:null`, nhưng snapshot vẫn ghi A, `COMPLETE/VERIFIED`. Model vắng mặt có thể bị kết luận sai `UNSUPPORTED_BY_ACCOUNT`. `provider_capability_discovery.mjs:614` |
| F-02 | Khi chiếu snapshot đã xác minh của hồ sơ A lên hồ sơ B cùng provider, kết quả mang `profileId` B và `AVAILABLE`. `provider_capability_discovery.mjs:908` |
| F-03 | Nhóm quyền Antigravity đã hết hạn vẫn biến model thành `AVAILABLE`. Khi refresh usage thất bại, nhóm cũ tiếp tục đi vào snapshot mới. `provider_capability_discovery.mjs:863`, `global_account_pool_service.mjs:597` |
| F-04 | Với dữ liệu Antigravity cũ chỉ có danh mục, cùng một model hiện `AVAILABLE` trong `pool.models` và `ENTITLEMENT_UNVERIFIED` trong `modelChoices`. Nhánh tương thích tự tạo quyền `VERIFIED`. `provider_capability_discovery.mjs:983` |
| F-05 | Standby truyền `null` và gây `TypeError`. Caller truyền chuỗi `projectId` cũng nhận lại `projectId:null`. `orchestration_runtime.mjs:6226`, `global_account_pool_service.mjs:781` |
| F-06 | Sau khi cập nhật quyền từ usage, `capabilities.snapshotRevision` và `modelChoices[].snapshotRevision` khác nhau trong cùng phản hồi. `global_account_pool_service.mjs:311` |
| F-07 | Refresh Codex gọi probe trực tiếp. Native cũng đi qua nhánh bỏ qua broker lease. Map single-flight chỉ bảo vệ trong một instance dịch vụ. `global_account_pool_service.mjs:582`, `orchestration_runtime.mjs:1987` |

**Biên đã kiểm bằng fixture trong bộ nhớ.** Cursor lặp trả `PARTIAL/UNVERIFIED`. Model thiếu effort trả `[]/null` ở v2. Hai hồ sơ giữ riêng effort/Fast. Quota 0% trả `WAIT_RESOURCE` và model đã xác minh vẫn `AVAILABLE`. Argon và Claude trong Antigravity đều `POLICY_BLOCKED`.

**Log Host** khớp SHA-256 đã giao, ghi 16/16 test đạt, 0 blocker, 19 advisory và **0 lỗi BR-026 mới** trên 608 nợ cũ. Lượt QA độc lập chưa xác minh CLI thật vì sandbox chặn tạo tiến trình con.

### Files read in full (C80)

| Tệp ứng viên | Dòng đã đọc |
|---|---|
| `usage_probes.mjs` | 1–811 |
| `provider_capability_discovery.mjs` | 1–1220 |
| `antigravity_windows_subsystem_transport.mjs` | 1–890 |
| `global_account_pool_service.mjs` | 1–832 |

QA_VERDICT: QA_FAIL

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "FAIL",
  "candidateRevision": "ae6f1fa198557dd626a885a23fdc33cb530f7fac09f05758c2a5d64e15fb3381",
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
