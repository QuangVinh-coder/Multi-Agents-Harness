# Báo cáo QA S4 Độc lập (Vòng R1 — `QA_FAIL`) — `reform-w2-lane2a`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23ed6-8759-71f2-b308-9895a4ebc35d` · `readOnlyVerified: true`)
- **Candidate Revision:** `98ac6221651b8bfbc1513787997796bacd6c27b488e09986b1a9958d31da37ae`

**R1 có 6 finding còn mở.** `company-revision` tính lại đúng `98ac6221651b8bfbc1513787997796bacd6c27b488e09986b1a9958d31da37ae` trên 9 tệp. QA độc lập với `authorLineage`. SHA-256 nguyên byte của log khớp `c707fb7c2164de2e446f7dd0d7de0c40ecd4bd7e414cb6918a0e71dc02a9da9b`. Host ghi 44/44 PASS, 0 JSCC blocker, 0 BR-026 mới và secrets 0/0.

| ID | Mức | Bằng chứng và tác động |
|---|---|---|
| F-01 | B | `orchestration_runtime.mjs:6226` kiểm policy tĩnh trước snapshot. Với model mới, QA đo được `AVAILABLE` ở evaluator nhưng validator cấp grant trả `ERR_PROVIDER_MODEL_MISMATCH`. Worker cũng kiểm tĩnh tại `worker_supervisor.mjs:465`. |
| F-02 | B | SQLite trong bộ nhớ tái hiện việc thêm cạnh đã thỏa khi giữ nguyên checkpoint/grant. Intent cũ thành `CANCELLED`, `INSERT OR IGNORE` bỏ lượt thay thế. Lane báo `READY_TO_RESUME` nhưng không còn intent để nhận. |
| F-03 | B | API nhận cạnh chỉ có `contractIdentifier`. SQLite xác nhận truy vấn đánh thức của `recordIntegration` bỏ qua cạnh có `producer_lane_id = NULL`. Lane kẹt `WAIT_DEPENDENCY` dù producer xuất đúng hợp đồng. |
| F-04 | C | `authorizeWorkspaceWrite` tại dòng 2340 chỉ so role/provider/model/effort. Chat ghi workspace có thể dùng profile hoặc Fast khác với slot đã duyệt. |
| F-05 | C | Chốt trước spawn chat gọi `assertWorkerStopped`, nhưng truy vấn tại `dependency_readiness_coordinator.mjs:183` bỏ sót `START_UNKNOWN`. Lane có thể mở lượt ghi khi worker cũ còn chưa rõ trạng thái. |
| F-06 | B | Chat WSL kiểm help bắt buộc có `--effort` trước khi dựng argv từ `rawVariant`. CLI chỉ công bố biến thể hậu tố bị từ chối. |

Đã lần đủ sáu đường refresh/backfill và xác nhận `broker` nối vào pool. Test Node xác nhận native single-flight, fencing danh tính, rollback chu trình và argv Phase 0. Rà mã xác nhận `recordIntegration` không lồng giao dịch, claim/reserve nguyên tử và cả ba script gọi evaluator chung.

### Files read in full (C80)

`account_capability_coordinator.mjs`, `dependency_readiness_coordinator.mjs`, `codex_turn.mjs`, `run_research.mjs`, `manage_virtual_branch.mjs`, `BRANCH_HANDOFF.md`. Đã đọc diff của bốn tệp runtime/controller.

QA_VERDICT: QA_FAIL

```json acceptance-evidence
{
  "schemaVersion": 1,
  "status": "FAIL",
  "candidateRevision": "98ac6221651b8bfbc1513787997796bacd6c27b488e09986b1a9958d31da37ae",
  "acceptanceResults": [
    {
      "id": "AC-W2-2A-RUNTIME-WIRING",
      "status": "FAIL",
      "evidenceClass": "RUNTIME_SYSTEM_VERIFICATION",
      "environmentKind": "REAL_CLI_PROCESS",
      "verifierKind": "CLI_PROCESS_E2E",
      "evidenceLevel": "CLI_REAL_PROCESS",
      "command": "node scratch/verify_wave2_host.mjs (Lane 2A 44/44 PASS)",
      "exitCode": 1,
      "rawOutputPath": "C:/Users/Vinh/.gemini/antigravity/brain/61a798f5-522b-40ff-8f1f-d6aa78ff86e9/scratch/reform-w2-lane2a_verify.log",
      "rawOutputSha256": "c707fb7c2164de2e446f7dd0d7de0c40ecd4bd7e414cb6918a0e71dc02a9da9b"
    }
  ]
}
```
