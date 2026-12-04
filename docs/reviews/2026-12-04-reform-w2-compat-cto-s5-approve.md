# Báo cáo Cross-Provider Domain CTO S5 (`wave2_hotfix_compat` · `CTO_APPROVE`) — `reform-w2-hotfix-v30-and-legacy-compat`
- **Domain CTO:** `gemini:gemini-4-neon-xhigh-cto` (`conversationId: 663950fe-a1e3-4d98-b97f-fb51c5aa3fb8` · `readOnlyVerified: true`)
- **Candidate Revision:** `84925789ec18c62e1dca5feb000f475bb9bdea926bab64260d854daec2768c4a`

Đối chiếu 7 diff và bằng chứng ([QA_COMPAT_REPORT.md](file:///tmp/ah-ro-review-32273275-6678-483d-bb6c-20b5fdf75410/.staging-readonly/QA_COMPAT_REPORT.md), [HOST_VERIFY.json](file:///tmp/ah-ro-review-32273275-6678-483d-bb6c-20b5fdf75410/.staging-readonly/HOST_VERIFY.json), SHA-256 khớp `33459b39...4f5dc`, rev `84925789...8c4a`): xác nhận KHÔNG làm yếu entitlement ở production.

- **G1 Phạm vi (PASS):** Đúng 7 tệp (2 nguồn, 5 test), sạch, không thay đổi ngoài scope.
- **G2 Entitlement production (PASS):** [account_capability_coordinator.mjs.diff](file:///tmp/ah-ro-review-32273275-6678-483d-bb6c-20b5fdf75410/.staging-readonly/diffs/Tools/AgentHarness/src/models/orchestration/account_capability_coordinator.mjs.diff) siết `allowLegacyFixture === true`; production không cấp hook bật cờ fixture, giữ fail-closed.
- **G3 Fixture & probe (PASS):** Chỉ miễn snapshot thiếu/1-model `fixture-model` khi có hook; catalog `COMPLETE` thật và `POLICY_BLOCKED` luôn chặn. [orchestration_runtime.mjs.diff](file:///tmp/ah-ro-review-32273275-6678-483d-bb6c-20b5fdf75410/.staging-readonly/diffs/Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs.diff) chỉ bỏ auto-probe khi dùng `probeProfileSnapshot` hoặc CLI `process.execPath`.
- **G4 Compliance F-24 (PASS):** `assertProviderCompliance` chạy trước `assertGrantProfileTuple` tại `handleWorkerAction`, xét trạng thái/ranh giới dữ liệu trước entitlement.
- **G5 Schema v30 & test (PASS):** 5 diff ([test_orchestration.mjs.diff](file:///tmp/ah-ro-review-32273275-6678-483d-bb6c-20b5fdf75410/.staging-readonly/diffs/Tools/AgentHarness/test/test_orchestration.mjs.diff), [test_live_chat_and_file_difference_endpoints.mjs.diff](file:///tmp/ah-ro-review-32273275-6678-483d-bb6c-20b5fdf75410/.staging-readonly/diffs/Tools/AgentHarness/test/test_live_chat_and_file_difference_endpoints.mjs.diff), [test_phase3_chat_message_deltas.mjs.diff](file:///tmp/ah-ro-review-32273275-6678-483d-bb6c-20b5fdf75410/.staging-readonly/diffs/Tools/AgentHarness/test/test_phase3_chat_message_deltas.mjs.diff), [test_project_stacks.mjs.diff](file:///tmp/ah-ro-review-32273275-6678-483d-bb6c-20b5fdf75410/.staging-readonly/diffs/Tools/AgentHarness/test/test_project_stacks.mjs.diff), [test_user_experience_endpoints.mjs.diff](file:///tmp/ah-ro-review-32273275-6678-483d-bb6c-20b5fdf75410/.staging-readonly/diffs/Tools/AgentHarness/test/test_user_experience_endpoints.mjs.diff)) chỉ cập nhật `v30`/`v31` và 15 cột `timeline_events`; giữ nguyên assertion byte-identical.
- **G6 An toàn biên (PASS):** Short-circuit `!hasCompleteCatalog` an toàn `null`; `profile` kiểm tồn tại trước `assertProviderCompliance`.
- **G7 Kiểm thử host (PASS):** 139/139 compat + 38/38 Stage 3.2/Dynamic PASS, 0 fail/skip.
- **G8 JSCC (PASS):** 0 blocker (121 tệp), `accLines=225`.
- **G9 Secrets (PASS):** 0 chắc / 0 nghi vấn (448 tệp).
- **G10 Đối chiếu QA (PASS):** Khớp QA độc lập `QA_PASS`.

CTO_VERDICT: CTO_APPROVE
