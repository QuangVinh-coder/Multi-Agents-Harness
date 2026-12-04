# Báo cáo QA S4 Độc lập — Hotfix `reform-w2-hotfix-supervisor-reconcile` (`QA_PASS`)
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23f14-75b4-70b2-8dfc-5065ff992ad0` · `readOnlyVerified: true`)
- **Candidate Revision:** `2b4a6ca7a42e0e1139c1ff1c1869c6233423d20642f77def5d08aca6ebdedf80`

**F-02 đã đóng trong phạm vi hotfix `reconcileWorkers()`.** `company-revision` xác nhận đúng một tệp mã tại revision `2b4a6ca7a42e0e1139c1ff1c1869c6233423d20642f77def5d08aca6ebdedf80`.

QA kiểm độc lập bằng SQLite trong bộ nhớ cho cả `RESERVED` và `START_UNKNOWN` với `pid=NULL`. Trong cùng `withImmediateTransaction`, worker chuyển sang `FAILED_TO_START`, intent `CLAIMED` của run về `PENDING`, `claimed_by_run_id` thành `NULL` và lane `OPEN` về `READY_TO_RESUME`. Khi ép cập nhật lane lỗi, cả ba thay đổi đều rollback và broker chưa nhận lệnh nhả lease.

Với broker mô phỏng, QA xác nhận lệnh nhả chỉ chạy sau commit, đúng thư mục, project, claim, phiên bản lease và định danh tiến trình chủ. Intent của run khác giữ nguyên. Đối soát lần hai không nhả lặp.

Log host khớp SHA-256 `199790ad944daa49f453bf78962aedf81ec2d1461672dd5c23a92cc20aff70f2`, ghi `HARD_CRASH_AFTER_CLAIM_RECONCILE_PASS`, 37/37 ca hồi quy đạt, 0 JSCC blocker và 0/0 secret. Phục hồi qua khởi động sản phẩm và dispatch lại qua API còn chờ Lane 2B R5.

**Files read in full (C80)**  
`worker_supervisor.mjs` (859 dòng), `BRANCH_HANDOFF.md`, `BRANCH_MANIFEST.json`, `reform-w2-hf_verify.log`.

QA_VERDICT: QA_PASS

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "PASS",
  "candidateRevision": "2b4a6ca7a42e0e1139c1ff1c1869c6233423d20642f77def5d08aca6ebdedf80",
  "acceptanceResults": [
    {
      "id": "AC-W2-HF-SUPERVISOR-RECONCILE",
      "status": "PASS",
      "evidenceClass": "RUNTIME_SYSTEM_VERIFICATION",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "node scratch/run_w2_resume_phase_b_to_h2.mjs (Hotfix worker_supervisor reconcileWorkers PASS)",
      "exitCode": 0,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/reform-w2-hf_verify.log",
      "rawOutputSha256": "199790ad944daa49f453bf78962aedf81ec2d1461672dd5c23a92cc20aff70f2"
    }
  ]
}
```
