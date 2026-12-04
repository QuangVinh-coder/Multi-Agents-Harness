# Báo cáo QA S4 Độc lập (Vòng R3 — `QA_PASS`) — `reform-w2-lane2b`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23f37-3da6-79b0-b1f8-cd3dfbbffd35` · `readOnlyVerified: true`)
- **Candidate Revision:** `aa474a58a7905c6a8a22ef9849e51f9ee4768fcbb0da59a231cc8fae95d09177`

**QA S4 R3 · `reform-w2-lane2b` · R5 đóng đủ 3/3 finding.**

| Finding | Kết quả | Bằng chứng |
|---|---|---|
| F-02 / AC-REF-08 | CLOSED | QA chạy `reconcileWorkers()` của ROOT trên SQLite trong bộ nhớ. Từ `RESERVED` với `pid=NULL`, cùng một giao dịch chuyển worker sang `FAILED_TO_START`, trả intent gốc `CLAIMED → PENDING`, xóa `claimed_by_run_id` và chuyển lane `OPEN → READY_TO_RESUME`. Lần đối soát thứ hai xử lý 0 worker. |
| F-01 | CLOSED | `BEHAVIOR-13` giữ danh sách rỗng khi HTTP trả 500 và nạp dữ liệu khi trả 200. `BEHAVIOR-34` kiểm cả hai trường hợp thiếu và có verifier Dedicated Server. |
| F-03 | CLOSED | Ca Business Spec → grant → SQLite v30 → HTTP vẫn kiểm đủ `AVAILABLE`, `ENTITLEMENT_UNVERIFIED`, `POLICY_BLOCKED`. |

Trong ca `after-claim`, lượt cũ vẫn treo. Test không gọi `launchGate.reject()` hay dùng SQL `INSERT` tạo intent thay thế. Sau khi broker thu hồi lease, supervisor thứ hai dùng lại request ID gốc. Chỉ một intent đạt `DISPATCHED`, với đúng một lần spawn mô phỏng.

QA tính lại revision **25 tệp** bằng `company-revision`, khớp `aa474a58a7905c6a8a22ef9849e51f9ee4768fcbb0da59a231cc8fae95d09177`. SHA-256 nguyên byte của log khớp `697251ccc7ad66ce9e7e041984a26bdfad163065bac0bb24320871285f6f3c5a`. Host ghi **92/92 test đạt** trên 5 tệp, 0 bỏ qua.

**Files read in full (C80)**

`2026-12-04-reform-w2-lane2b-qa-s4-r2.md`, `2026-12-04-reform-w2-lane2b-cto-arbitrate-r4.md`, `test_dynamic_model_entitlement_and_dispatch.mjs`, `BRANCH_HANDOFF.md`.

QA_VERDICT: QA_PASS

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "PASS",
  "candidateRevision": "aa474a58a7905c6a8a22ef9849e51f9ee4768fcbb0da59a231cc8fae95d09177",
  "acceptanceResults": [
    {
      "id": "AC-W2-2B-RULES-AND-TESTS",
      "status": "PASS",
      "evidenceClass": "RUNTIME_SYSTEM_VERIFICATION",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "node scratch/run_w2_compat_hotfix_and_finish_w2.mjs (Lane 2B R5 92/92 PASS)",
      "exitCode": 0,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/reform-w2-lane2b_r5_verify.log",
      "rawOutputSha256": "697251ccc7ad66ce9e7e041984a26bdfad163065bac0bb24320871285f6f3c5a"
    }
  ]
}
```
