# Báo cáo QA S4 Độc lập (Vòng R4 — `QA_PASS`) — `reform-w1-lane1c`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23e7b-d8c0-7ab1-8295-1c69e41c499d` · `readOnlyVerified: true`)
- **Candidate Revision:** `7c1ec5167f161dbe71cfdd1fe0e2d03956ff54fca7a257a5b2292774fd2f22f0`

**`AC-W1-1C-CAPABILITY-POOL` đạt ở R4.** Cả 7 finding trong Frozen Finding Set đã đóng.

### Files read in full (C80)

- [provider_capability_discovery.mjs](D:/Multi-Agents-Harness/agents/branches/feature/lane3-w1-lane1c-capability-pool/gemini-4-neon-high/Tools/AgentHarness/src/core/provider_capability_discovery.mjs) — đủ 1.661 dòng.
- [Báo cáo QA S4 R3](D:/Multi-Agents-Harness/docs/reviews/2026-12-04-reform-w1-lane1c-qa-s4-r3.md) — toàn văn.

| Finding | Trạng thái | Bằng chứng |
|---|---|---|
| F-01 | CLOSED tại R4 | QA kiểm độc lập bằng fixture JSON-RPC trong bộ nhớ. Với danh mục model có dữ liệu, cả `{}` và `{account:{planType:'plus'}}` đều trả `FAILED/UNVERIFIED`, `ACCOUNT_IDENTITY_UNVERIFIED`, `capable=false`. |
| F-03 | CLOSED tại R4 | Với snapshot v2 có quyền `VERIFIED`, thiếu cả hai mốc thời gian và không có nhóm usage mới, Neon và provider đều trả `ENTITLEMENT_UNVERIFIED`, `pool.models=[]`, `capable=false`. Khi quyền còn hạn và có đủ hai mốc, Neon trả `AVAILABLE`, xuất hiện trong pool, `capable=true`. |
| F-02, F-04, F-05, F-06, F-07 | CLOSED từ R3 | Kế thừa kết quả QA R3. |

**Revision tính lại từ 4 tệp** khớp `7c1ec5167f161dbe71cfdd1fe0e2d03956ff54fca7a257a5b2292774fd2f22f0`.

**SHA-256 nguyên byte của log Host** khớp `962c6f98689e51550040b57df2677da50e89e3c6bcd98b2b538b4e8806c41be7`. Host ghi nhận `VERIFY_W1_1C_R3_ALL_PASSED`, `VERIFY_W1_1C_R4_ALL_PASSED`, 16/16 test Phase 2 đạt và 0 JSCC blocker.

QA_VERDICT: QA_PASS

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "PASS",
  "candidateRevision": "7c1ec5167f161dbe71cfdd1fe0e2d03956ff54fca7a257a5b2292774fd2f22f0",
  "acceptanceResults": [
    {
      "id": "AC-W1-1C-CAPABILITY-POOL",
      "status": "PASS",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "host-overlay-verify",
      "exitCode": 0,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/reform-w1-lane1c_verify.log",
      "rawOutputSha256": "962c6f98689e51550040b57df2677da50e89e3c6bcd98b2b538b4e8806c41be7"
    }
  ]
}
```
