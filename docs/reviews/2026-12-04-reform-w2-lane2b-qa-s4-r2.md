# Báo cáo QA S4 Độc lập (Vòng R2 — `QA_FAIL`) — `reform-w2-lane2b`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23f04-834e-7871-be07-5d28e034e7aa` · `readOnlyVerified: true`)
- **Candidate Revision:** `137aa1cb58e264ca3fb500327b19e920a83b069326b7d670edd52ce16f252f44`

**QA S4 R2 — `reform-w2-lane2b` đóng 2/3 finding.** F-02 còn mở vì supervisor mới không thu hồi được intent khi tiến trình cũ đã chết sau `CLAIM`, trước `spawn`.

QA tính lại revision từ 25 tệp, khớp `137aa1cb58e264ca3fb500327b19e920a83b069326b7d670edd52ce16f252f44`. SHA-256 nguyên byte của log Host khớp `17813b4f6d103586ed84fe3fae9b053949f0a9fcdba20235c26ff8872b4cbaa0`. Host ghi 92/92 test đạt trong 5 tệp test.

| Finding | Trạng thái | Bằng chứng |
|---|---|---|
| F-01 | CLOSED | `BEHAVIOR-13` xác nhận consumer báo HTTP 500, giữ danh sách rỗng và nạp đúng dữ liệu khi nhận 200. `BEHAVIOR-34` kiểm cổng nghiệm thu thưởng wave với cả hai trường hợp thiếu và có verifier Dedicated Server. |
| F-02 | OPEN | QA chạy `reconcileWorkers()` trên SQLite trong bộ nhớ từ trạng thái `RESERVED`, PID rỗng. Worker chuyển `FAILED_TO_START`, nhưng intent vẫn `CLAIMED` và lane vẫn `OPEN`. Test R4 chỉ đạt sau khi `launchGate.reject()` cho tiến trình cũ chạy `catch`, rồi test tự chèn intent mới bằng SQL. [Test R4](D:/Multi-Agents-Harness/agents/branches/feature/lane2-w2-lane2b-rules-and-tests/codex-gpt-6.2-sol-xhigh/Tools/AgentHarness/test/test_dynamic_model_entitlement_and_dispatch.mjs:455) · [Supervisor](D:/Multi-Agents-Harness/Tools/AgentHarness/src/core/worker_supervisor.mjs:760) |
| F-03 | CLOSED | Test lấy hash Business Spec, cấp grant, lưu capability của profile vào SQLite v30 rồi mở lại qua HTTP. API trả đúng `AVAILABLE`, `ENTITLEMENT_UNVERIFIED`, `POLICY_BLOCKED`. |

Theo Chốt 2, F-02 vẫn chặn AC-REF-08 trên luồng phục hồi bắt buộc. Đây là lần `QA_FAIL` liên tiếp thứ hai, cần chuyển CTO phân xử theo Chốt 3.

### Files read in full (C80)

`2026-12-04-reform-w2-lane2b-qa-s4-r1.md`, `test_agent_behavior_reliability_40_cases.mjs`, `test_dynamic_model_entitlement_and_dispatch.mjs`, `BRANCH_HANDOFF.md`.

QA_VERDICT: QA_FAIL

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "FAIL",
  "candidateRevision": "137aa1cb58e264ca3fb500327b19e920a83b069326b7d670edd52ce16f252f44",
  "acceptanceResults": [
    {
      "id": "AC-W2-2B-RULES-AND-TESTS",
      "status": "FAIL",
      "evidenceClass": "RUNTIME_SYSTEM_VERIFICATION",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "node scratch/run_w2_2b_r4_and_qa_r2.mjs (Lane 2B R4 5/5 suites PASS)",
      "exitCode": 1,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/reform-w2-lane2b_r4_verify.log",
      "rawOutputSha256": "17813b4f6d103586ed84fe3fae9b053949f0a9fcdba20235c26ff8872b4cbaa0"
    }
  ]
}
```
