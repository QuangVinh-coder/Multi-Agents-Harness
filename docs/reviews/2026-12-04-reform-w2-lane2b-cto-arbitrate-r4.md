# Phân xử Chốt 3 Domain CTO S5 (`wave2_codex_2b`) — `reform-w2-lane2b` (R4 `RETURN_TO_FIX`)
- **Domain CTO:** `gemini:gemini-4-neon-xhigh-cto` (`conversationId: e5152da1-6d00-4c22-8293-36ad88b2b9f3` · `readOnlyVerified: true`)
- **Candidate Revision:** `137aa1cb58e264ca3fb500327b19e920a83b069326b7d670edd52ce16f252f44`

Xác nhận phán quyết **Chốt 3 (`Escalation Cap = 2`)** cho `reform-w2-lane2b` (`137aa1cb58e264ca3fb500327b19e920a83b069326b7d670edd52ce16f252f44`):

1. **Chứng cứ:** Theo [QA_2B_R2_REPORT.md](file:///tmp/ah-ro-review-26487b5a-93f0-472e-99aa-3f413b5067a9/.staging-readonly/QA_2B_R2_REPORT.md), `F-01` và `F-03` đã đóng; `F-02` (`AC-REF-08`) là lỗi thật ngoài phạm vi Lane 2B. Đối chiếu [worker_supervisor_reconcile.mjs](file:///tmp/ah-ro-review-26487b5a-93f0-472e-99aa-3f413b5067a9/.staging-readonly/worker_supervisor_reconcile.mjs#L18-L23) xác nhận nhánh `!row.pid` chỉ đổi `worker_runs -> FAILED_TO_START`, bỏ sót thu hồi `lane_resume_intents -> PENDING`, `lanes -> READY_TO_RESUME` (kèm lease nếu có).
2. **Hướng xử lý:** Chấp thuận hotfix cô lập 1 tệp `reform-w2-hotfix-supervisor-reconcile` đi đủ cổng QA/CTO để sửa `reconcileWorkers()` nguyên tử.
3. **Điều kiện R5:** Sau khi hotfix tích hợp, Lane 2B R5 bỏ workaround `launchGate.reject()` và SQL `INSERT` trong `test_dynamic_model_entitlement_and_dispatch.mjs`, kiểm chứng phục hồi hard-crash thật (`RESERVED`, `pid=NULL`) qua `reconcileWorkers()` rồi tái kiểm QA S4.

CTO_ARBITRATE_VERDICT: RETURN_TO_FIX
