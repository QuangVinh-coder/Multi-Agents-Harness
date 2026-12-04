# Báo cáo QA S4 R1 (`QA_FAIL`) — `reform-w3-legacy-ui-test-fixtures`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa`
- **Candidate Revision:** `6b98eee7074ac648aed02a06176d55f13e57ee39f7e141a88131c1dcc8497fbc`
- **Frozen Finding Set:**
  - `F-01` (`TIER_B`): Khi `HARNESS_TEST_OFFLINE=1`, lệnh `return` tại `test_harness_end_to_end.mjs:1338` bỏ qua các assertion cuối của Ca 13 (`409` mismatch, `201` matching workspace, giá trị quota của 2 slot sau `201`). Cần dùng fixture `setLiveCodexProbeCacheForTest` thay vì `return` sớm.
- `QA_VERDICT: QA_FAIL`