<!-- actor: antigravity:gemini-4-neon-high-qa; subagent: 236d22a7-665a-4d18-8943-b2ef16c9527a; read_only: true; lane1Revision: 1439df5be1c3834045ed402b94193b60fdbffe25d1698245de96e150683e1470 -->
# Báo cáo QA Độc lập — Wave 1 · Lane 1 (`lane1-per-provider-rotation-and-agy-usage`) · Vòng 1 (`R1`)

- **Ticket:** `chat-ux-streaming-viewer-and-provider-rotation`
- **Plan:** `docs/plans/2026-12-04-plan-chat-ux-streaming-viewer-and-provider-rotation.md`
- **Tác giả (`authorLineage`):** `codex:gpt-6.2-sol-xhigh-executor`
- **QA độc lập (`actorId`):** `antigravity:gemini-4-neon-high-qa` (khác hãng, phiên sạch, 100% chỉ đọc)
- **Threat Tier:** `TIER_C`
- **Candidate Revision (`lane1Revision`):** `1439df5be1c3834045ed402b94193b60fdbffe25d1698245de96e150683e1470`

## Bảng trạng thái từng hạng mục Wave 1 · Lane 1

| Hạng mục / AC mốc Lane 1 | Trạng thái | Lớp bằng chứng (`EV-10`) | Tóm tắt xác minh trực tiếp của QA |
|---|---|---|---|
| **Hash revision & phạm vi 8 tệp** | `PASS` | `VALIDATOR_DETERMINISTIC_TEST` | `lane1Revision` khớp đúng `1439df5b...`; `node --check` `8/8` PASS. |
| **Tĩnh, bí mật & chuẩn JSCC** | `PASS` | `VALIDATOR_DETERMINISTIC_TEST` | `scan_javascript_rules.mjs`: `0` blocker / `0` BR-026 mới; `scan_secrets.mjs`: `0/0`. |
| **`D1` (`E-01..E-03`) — `owner-rotation-policy.json` & `provider_compliance_gate.mjs`** | `PASS` | `VALIDATOR_DETERMINISTIC_TEST` | Fail-closed mặc định/hỏng JSON, atomic `0o600`, `0` SQLite migration (`v30`), chặn cứng `FREE`, khác hãng, `revocations`, `WORK_CONFIDENTIAL → PERSONAL`. |
| **`D1` — Hòa giải công tắc & tương thích ngược `PRO + VERIFIED_COMPLIANT`** | **`FAIL`** | `RUNTIME_SYSTEM_VERIFICATION` | **`F-01`:** `test_orchestration.mjs` fail 2 ca `F-05` (`944`, `1921`) và gãy failover/Watchdog sau probe 429 `UNKNOWN` trên `plan_type = NULL`. |
| **`D1` (`E-06`) — Tách thứ tự ưu tiên theo từng hãng** | `PASS` | `VALIDATOR_DETERMINISTIC_TEST` | `reorderProfiles(..., { provider })` tách độc lập theo hãng, xuất `providerPriorityRank`, giữ bền vững qua restart. |
| **`D2` (`E-04`) — Ngưỡng `<= 10%` trên hồ sơ Schema v2 `COMPLETE`** | **`FAIL`** | `RUNTIME_SYSTEM_VERIFICATION` | **`F-03`:** Cả Antigravity WSL2 lẫn Codex có Schema v2 `COMPLETE` đều ném `QUOTA_THRESHOLD_BLOCKED` ngay tại `validateChatInput(..., { discoverProviderCapabilities: false })`. |
| **`D2` (`E-04`) — Jitter `20–45s` & tái kiểm quota `LIVE` ngay sau jitter** | **`FAIL`** | `RUNTIME_SYSTEM_VERIFICATION` | **`F-04`:** `armChatRotationJitter` không đo lại quota `LIVE` sau jitter (`probeCalls = []`); cache 60s hết hạn trong jitter 35s làm xóa vĩnh viễn `#2`; quota `#2` tụt `5%` vẫn spawn bằng số đo cũ. |
| **`D2` — Lọc hồ sơ đích hỗ trợ model/effort (`supportsQuotaModel`)** | **`FAIL`** | `RUNTIME_SYSTEM_VERIFICATION` | **`F-05`:** `supportsQuotaModel` bỏ qua Schema v2 (`schemaVersion: 2`), chọn nhầm hồ sơ không hỗ trợ model/effort rồi hủy xoay. |
| **`D2` (`E-05`) — Watchdog đa ứng viên & `Ca 21`** | **`FAIL`** | `RUNTIME_SYSTEM_VERIFICATION` | **`F-02` & `F-01`:** `test_orchestration.mjs:1095` (`Ca 21`) fail do thu thập mốc reset hồ sơ phụ khi `!rotationEnabled`. |
| **`D7` (`E-13`, `E-14`) — 1-spawn WSL2 (`77`/`78`), skip `agy models` < 15p & `staleWindows`** | `PASS` | `VALIDATOR_DETERMINISTIC_TEST` | 1-spawn giữ nguyên mã `77`/`78` với `0` lần chạy `agy`, skip `agy models` có điều kiện + `forceCatalogRescan`, `staleWindows` chỉ hiển thị. |

## Frozen Finding Set R1

1. **`F-01` (`Critical`):** `harness_supervisor.mjs:238, 426-430, 436, 474-480, 497-499` & `orchestration_runtime.mjs:2018` — `oldRotationContract` luôn `false` làm fail `test_orchestration.mjs` `F-05` (`944`, `1921`); đọc `latest` (`UNKNOWN` sau 429) thay vì rơi về `latestLive` khi `plan_type` là `NULL` làm gãy failover + Watchdog đa ứng viên; gắn `policyBlockedReason: 'POLICY_SAME_PROVIDER_AUTOMATIC_ROTATION_BLOCKED'` sai khi Opt-in ON đang chỉ chờ jitter/reset.
2. **`F-02` (`Required`):** `harness_supervisor.mjs:443-452` — thu thập mốc reset của hồ sơ phụ (`!isOriginal`) cả khi `!rotationEnabled`, làm fail `test_orchestration.mjs:1095` (`Ca 21`: `'2026-11-27T10:00:02.000Z'` thay vì `'2026-11-27T10:00:04.000Z'`).
3. **`F-03` (`Critical`):** `orchestration_runtime.mjs:2950-2964, 3003-3004` — tiền kiểm `validateChatInput(..., { discoverProviderCapabilities: false })` truyền `waitingForQuota: Boolean(quotaWait)` (= `false`), khiến mọi hồ sơ Codex & Antigravity có Schema v2 `COMPLETE` ném `QUOTA_THRESHOLD_BLOCKED` trước khi `selectChatProfileForQuota` kịp chạy.
4. **`F-04` (`Critical`, `TIER_C`):** `orchestration_runtime.mjs:3488-3533, 3600-3665` — `armChatRotationJitter` không đo lại quota `LIVE` tươi sau khi hết jitter; cache 60s hết hạn giữa jitter 20–45s khiến `cancelChatRotationJitter` xóa vĩnh viễn `#2` và treo chờ `#1`; quota `#2` tụt `5%` trong lúc chờ jitter vẫn bị spawn bằng số đo cũ.
5. **`F-05` (`Required`):** `orchestration_runtime.mjs:2294-2301` — `supportsQuotaModel` chỉ kiểm `capabilities?.status === 'LIVE'`, bỏ qua `capabilities_json` Schema v2 (`schemaVersion === 2`), chọn nhầm hồ sơ không hỗ trợ model/effort rồi hủy xoay.

VERDICT: QA_FAIL
