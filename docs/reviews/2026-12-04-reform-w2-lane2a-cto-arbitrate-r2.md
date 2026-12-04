# Phân xử Chốt 3 Domain CTO S5 (`wave2_codex_2a`) — `reform-w2-lane2a` (R2 `RETURN_TO_FIX`)
- **Domain CTO:** `gemini:gemini-4-neon-xhigh-cto` (`conversationId: 1d678b27-425d-4800-ad05-eed3dab5d95d` · `readOnlyVerified: true`)
- **Candidate Revision:** `8bde3c570539054ac87ee0923b4d3ce494fe8dcbb9f233452187ca2b8d0e75b8`

Xác nhận [QA_R2_REPORT.md](file:///tmp/ah-ro-review-8944a108-0180-4190-8bdc-e9abceffdab9/.staging-readonly/QA_R2_REPORT.md) (5/6 finding `F-01..F-05` đã đóng) và lỗi **`F-06`** tại [chat_stream_runner_head.mjs](file:///tmp/ah-ro-review-8944a108-0180-4190-8bdc-e9abceffdab9/.staging-readonly/chat_stream_runner_head.mjs#L88-L103): nhánh `if (!antigravityRawVariant)` (dòng 91) bỏ qua hoàn toàn capability probe cho model hậu tố, làm lọt CLI thiếu `--sandbox` và các cờ an toàn bắt buộc.

**Chỉ thị sửa dứt điểm cho R3 (không sửa `antigravity_windows_subsystem_transport.mjs`):**
1. Trong `prepareAntigravityWindowsSubsystemChatLaunch` (`chat_stream_runner.mjs`), bỏ nhánh bỏ qua probe; **luôn** gọi `await transport.discoverChatCapabilities({ ...processOptions, requireEffortFlag: !antigravityRawVariant })` kèm `assertProbeStopped()`.
2. Chỉ chấp nhận khi `capability?.supported === true || (Boolean(antigravityRawVariant) && capability?.supportedWithoutEffort === true)`; ngược lại ném `createFileSystemError('ERR_CHAT_PRODUCTION_PROVIDER_UNSUPPORTED')`.
3. Bổ sung kiểm thử model hậu tố xác nhận probe luôn chạy, chặn khi thiếu `--sandbox` (`supported: false`), chấp nhận khi `supported: true` hoặc `supportedWithoutEffort: true`, và xác minh lại `AC-W2-2A-RUNTIME-WIRING`.

CTO_ARBITRATE_VERDICT: RETURN_TO_FIX
