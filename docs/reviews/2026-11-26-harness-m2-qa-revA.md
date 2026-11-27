## QA độc lập · TASK-2026-1126-HARNESS-M2

Candidate Revision A `cfb5e63e3632a83fae791bf578c31d75c5f0bc4b559ead92dab6c64d51916e69` · `codex-sol-tester-m2`

- **F-M2-01 · Nhánh `LOCAL_CLI` trả 502.** `runWindowsGrantCheck` gọi `approve`, trong khi CLI hỗ trợ `issue <spec.json>` và `verify`. CLI thoát với mã `2` và in hướng dẫn sử dụng. Harness thiếu `ERR_INVARIANT_RESEARCHER` trong stderr nên trả `502 ERR_WINDOWS_GRANT_CHECK_FAILED`, thay vì kết quả từ chối `403` dự kiến. Candidate B cần ghi spec JSON trong thư mục tạm và gọi `issue <spec.json>`. Điền `slot.slotId`, `slot.provider` và `ownerApprovalOlId` hợp lệ theo regex `^OL-\d{4}-\d{2}-\d{2}-[A-Z]\d{2}$` trong CLI đính kèm. Giữ `RESEARCHER` với `gpt-6.2-sol` để E2E xác nhận `source: LOCAL_CLI`, mã `403` và `ERR_INVARIANT_RESEARCHER`. [Harness]((<D:/UnityProject/Do an 3/Do an 3/Tools/AgentHarness/src/core/harness_engine.mjs:665>)) · [CLI](<D:/UnityProject/Do an 3/Do an 3/.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs>)
- **F-M2-02 · Antigravity mất số liệu sử dụng ở trạng thái LIVE.** `getUsageSnapshot()` gán cứng `usedPct: null` cho mọi model, kể cả khi `simulateOfflinePlatform` là `null` hoặc `'codex'`. Candidate B cần trả giá trị sử dụng hiện có của từng model và chỉ ép `null` khi mô phỏng Antigravity offline. Kiểm thử với ít nhất một model có số liệu để xác nhận cả ba trạng thái. [Harness](<D:/UnityProject/Do an 3/Do an 3/Tools/AgentHarness/src/core/harness_engine.mjs:633>)

Kết luận dựa trên hai trích đoạn đính kèm. Kết quả 8/8 được cung cấp chạy qua `STANDALONE_SQLITE_GRANT_CHECK` và chưa bao phủ `LOCAL_CLI`. Lượt QA này không chạy lại test hay xác minh hash từ workspace.

**VERDICT: QA_FAIL**