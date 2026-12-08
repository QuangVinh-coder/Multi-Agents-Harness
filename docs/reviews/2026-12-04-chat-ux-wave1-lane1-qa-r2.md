<!-- actor: antigravity:gemini-4-neon-high-qa; subagent: 48bdc315-77c1-484d-ad02-aa8e5c27c220; read_only: true; lane1Revision: 9d53fc21464b18cadb7f9565aded7a44e3c083e4415dcaea0584887e7bd98320 -->
# Báo cáo QA Độc lập — Wave 1 · Lane 1 (`lane1-per-provider-rotation-and-agy-usage`) · Vòng 2 (`R2`)

- **Ticket:** `chat-ux-streaming-viewer-and-provider-rotation`
- **Plan:** `docs/plans/2026-12-04-plan-chat-ux-streaming-viewer-and-provider-rotation.md`
- **Tác giả (`authorLineage`):** `codex:gpt-6.2-sol-xhigh-executor`
- **QA độc lập (`actorId`):** `antigravity:gemini-4-neon-high-qa` (khác hãng, phiên sạch `48bdc315-77c1-484d-ad02-aa8e5c27c220`, 100% chỉ đọc)
- **Threat Tier:** `TIER_C`
- **Candidate Revision (`lane1Revision`):** `9d53fc21464b18cadb7f9565aded7a44e3c083e4415dcaea0584887e7bd98320`

## 1. Xác minh Revision, Phạm vi & Tĩnh/An toàn
- **SHA-256 8/8 tệp (Cây làm việc & Nhánh ảo `agents/branches/feature/lane1-per-provider-rotation-and-agy-usage/codex-gpt-6.2-sol-xhigh`):** Khớp 8/8 byte-for-byte (`9d53fc21464b18cadb7f9565aded7a44e3c083e4415dcaea0584887e7bd98320`).
- **Cú pháp (`node --check`):** `8/8` PASS.
- **JSCC (`scan_javascript_rules.mjs`):** `129` tệp · **`0` blocker** · `19` advisory · `608` nợ cũ `BR-026` (`0` mới).
- **Secrets (`scan_secrets.mjs`):** `482` tệp · **`0/0`**.

## 2. Frozen Finding Set R1 (`F-01..F-05`)

| Mã Finding | Mức độ | Trạng thái R2 | Bằng chứng R2 |
|---|---|---|---|
| **`F-01`** | `Critical` | **`CLOSED`** | `allowsVerifiedQuotaFailover` giữ tương thích `PRO + VERIFIED_COMPLIANT` (`test_orchestration.mjs` 2/2 `F-05` PASS); `readQuotaPlanSnapshot` rơi về `latestLive` cùng workspace sau 429 `UNKNOWN` trên `plan_type = NULL`; `policyBlockedReason` chỉ gắn khi `!wake && !originalCanRotate`. |
| **`F-02`** | `Required` | **`CLOSED`** | `(isOriginal \|\| rotationEnabled)` chỉ thu thập reset từ `isOriginal` khi `!rotationEnabled` (`test_orchestration.mjs` `Ca 21` PASS + `Probe 2` PASS). |
| **`F-03`** | `Critical` | **`CLOSED`** | `waitingForQuota: !discoverProviderCapabilities \|\| Boolean(quotaWait)` mở thông đường xoay trên cả Codex & Antigravity WSL2 có Schema v2 `COMPLETE` khi Opt-in ON và vẫn chặn khi Opt-in OFF (`Probe 3` PASS). |
| **`F-04`** | `Critical` (`TIER_C`) | **`CLOSED`** | `checkChatRotationAfterJitter` tái kiểm quyền/phân loại, gọi `probeProfile(..., { forceRefresh: true })`, gắn `minimumUsageObservedAtUtc` và phục hồi qua `restoreChatRotationWatchdog` không xóa vĩnh viễn `#2` (`Probe 5A-1/2/3`, `8A`, `8B` PASS). |
| **`F-05`** | `Required` | **`CLOSED`** | `supportsQuotaModel` hỗ trợ đầy đủ Schema v2 (model, effort, `explicitlyRejectedModels`, `identityRevision`, `validUntilUtc`, entitlement Antigravity) (`Probe 6` 4/4 biến thể PASS). |

## 3. Bằng chứng chạy thực tế QA R2
- **Bộ hồi quy Node (`node --test`):** **`143/143` PASS** (`0` fail, `0` skip, `exit 0`), gồm `test_orchestration.mjs` (`41/41`), `test_phase3_stage32_multi_account_watchdog_and_hardening.mjs`, `test_phase0_provider_containment.mjs`, `test_phase2_usage_parser_and_watchdog.mjs`, `test_phase2_account_pool_and_capabilities.mjs`, `test_dynamic_model_entitlement_and_dispatch.mjs`, `test_live_chat_and_file_difference_endpoints.mjs`, `test_phase2_compliance_and_providers.mjs`, `test_phase2_multi_session_and_continuity.mjs`.
- **Đối kháng độc lập:** **`14/14` PASS** (`Probe 1A`, `1B`, `2`, `3`, `5A-1/2/3`, `6` x4, `7`, `8A`, `8B`), **`0` finding mới**.

VERDICT: QA_PASS
