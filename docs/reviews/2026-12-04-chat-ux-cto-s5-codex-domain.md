<!-- actor: antigravity:gemini-4-neon-xhigh-cto; domain: codex-backend-and-runtime-fixes; session: 683c8195-8454-4b2b-b6c4-ffb26145d7a2; read_only: true; candidateRevision: a6ed0f6cbba1609abb9cd692f43435a8dcc31bc50ca9acf0592aef6e9aa8d6c8 -->
# Báo cáo CTO Độc lập S5 — Miền Codex Backend & Runtime Fixes (`Lane 1 + Lane 3 + OL-2026-12-05-A02/A03 + Ca 20b.6/Ca 21b`)

- **Vai trò:** Independent CTO S5 (`antigravity:gemini-4-neon-xhigh-cto`, chỉ đọc 100%, khác hãng với tác giả `codex:gpt-6.2-sol-xhigh-executor`)
- **Ticket:** `chat-ux-streaming-viewer-and-provider-rotation` · **Threat Tier:** `TIER_C`
- **Unified Revision:** `a6ed0f6cbba1609abb9cd692f43435a8dcc31bc50ca9acf0592aef6e9aa8d6c8`
- **Hồ sơ QA đã đối chiếu:** `2026-12-04-chat-ux-wave1-lane1-qa-r2.md` (`QA_PASS`), `2026-12-04-chat-ux-wave2-lane3-qa-r2.md` (`QA_PASS`), `2026-12-05-chat-ux-runtime-fixes-qa.md` (`QA_PASS`), và `2026-12-04-chat-ux-wave2-lane4-qa-r2.md` (`QA_FAIL` R2 · `F-04`/`F-05` thuộc miền Frontend do Codex CTO phân xử riêng).

## 1. Tóm tắt xác minh Revision, Toàn vẹn & Kiến trúc (C80)

- `candidate_manifest.json`: **36/36** tệp khớp SHA-256 byte-for-byte trên working tree (`0` mismatch); **4/4** tệp bất biến (`br026_legacy_baseline.json`, `2026-12-02-phase3-hybrid-ux-prototype.html`, 2 tệp `X29-A`) nguyên vẹn từng byte; `Tools/AgentHarness/node_modules = false`; `0` `__pycache__` trước lượt kiểm CTO.
- `real_runtime_audit_report.json`: SHA-256 khớp `9d58753188fbcd57aa6fa62620036f0f7f815e6bdc8f4b92017cdf74f7e3c2d7`, `mockedComponents: []`, Same-Hash Windows Portable `6b3579ca4b9f710d85a8f4c0c9e9821e30ec5d0c165d2e108a5ad7da85b479a9`, `postPortableManifestVerified: true`.
- Đã kiểm đọc trực tiếp toàn bộ ranh giới bảo mật & kiến trúc: fail-closed `Opt-in = OFF`, chặn `FREE`/`WORK_CONFIDENTIAL -> PERSONAL`, tái kiểm sau jitter + Watchdog đa ứng viên, 2 điểm chat tương tác truyền `interactiveChatQuotaFloorPercent = 10` trong khi 5/5 điểm non-chat/worker bảo toàn `AC-REF-07`, `/viewer` CSP/`frame-ancestors 'none'`/`Referrer-Policy: no-referrer`, `project_file_reader.mjs` chống TOCTOU/UNC/ADS/symlink/bí mật (`403`)/`>512 KiB` (`413`)/Portable ngoài gói (`404`), `cli_activity_parser.mjs` (`activity-only -> ERR_CHAT_PROVIDER_NO_OUTPUT`), WSL2 1-spawn giữ mã `77`/`78`, và `harness_wsl_sign_in_account.py` onboarding `agy 1.5.24` (`POL-02`/`POL-03`).

## 2. Bảng chấm Scorecard `G1–G10` (`RS-02`)

| Cổng | Kết quả | Bằng chứng đo trực tiếp & đối chiếu |
|---|---|---|
| **G1 Quy trình** | **`PASS`** | Gate 7 R1/R2, `--verify-plan` = `exit 0` (`verified: true`, `planSha256: ec172950...`, `29` REQs), đủ `OL-2026-12-04-A18..A21` & `OL-2026-12-05-A01..A03`, độc lập chéo hãng `Codex != Antigravity QA != Antigravity XHigh CTO`. |
| **G2 Compile** | **`PASS`** | Tự chạy `node --check` 12/12 tệp `.mjs` backend `exit 0`; kiểm cú pháp Python `harness_wsl_sign_in_account.py` `exit 0`. |
| **G3 Test** | **`PASS`** *(kèm `ADVISORY` cổng `4795`)* | Tự chạy độc lập 9 suite lõi backend (`12/12` + `112/112` PASS); đợt gộp `26 REQ` đạt `322/326` + `11/11` `test_browser_interface` + `4/4` Playwright; xác minh trực tiếp `127.0.0.1:4795 Listen PID 11908` (server UAT của Owner) gây `ERR_INSTANCE_NO_FREE_PORT [4795]` cho `Ca 23.6–23.7`. |
| **G4 Test có thật** | **`PASS`** | Đầy đủ `RED -> GREEN` qua QA R1→R2 cho Lane 1, Lane 3, gói vá `A02/A03` (`11%..23%`, `agy 1.5.24`), `Ca 20b.6`, `Ca 21b`. |
| **G5 Truy vết yêu cầu** | **`PASS`** | Khớp `AC-UXR-01`, `02`, `04`, `06`, `07`, `08` (backend/runtime/Portable) & `OL-2026-12-05-A02/A03`; `AC-UXR-09` giữ `UAT_PENDING · OWNER-ONLY`. |
| **G6 Phạm vi** | **`PASS`** *(kèm `ADVISORY`)* | `36/36` SHA-256 khớp, `4/4` tệp bất biến nguyên byte, `0` `Tools/AgentHarness/node_modules`, `0` `__pycache__` trước lượt CTO. |
| **G7 Rủi ro tĩnh** | **`PASS`** | `scan_javascript_rules.mjs`: `131` tệp · `0` blocker · `19` advisory · `608` nợ cũ `BR-026` (`0` mới); `scan_secrets.mjs`: `490` tệp · `0/0`. |
| **G8 Tài liệu & trạng thái** | **`PASS`** | `build_architecture_graph.mjs --check` = `exit 0` (`84` nodes / `239` edges / `36` businessNodes / `0` drift); `.agents/rules/error-ledger.md:125` đã ghi Dual-RCA `IDE-08`. |
| **G9 Finding nặng** | **`PASS`** | `0` finding `Critical` / `Required` trong toàn miền Codex Backend & Runtime Fixes. |
| **G10 Runtime** | **`PASS`** | Zero-mock `REAL_RUNTIME` (`9d587531...`, `mockedComponents: []`): 4 tài khoản thật (`dquangvinh2005`, `bito148pro` 17–19%, `bito145pro` PRO, `cattuong500t` PRO), `agy 1.5.24` OAuth `761ms`, Same-Hash Windows Portable (`6b3579ca...`), `0` lỗi collector. |

## 3. Danh mục `TIER_A` `ADVISORY` (ghi nhận `docs/RISK_REGISTER.md`)

1. **`ADV-CTO-BE-01` (`TIER_A` · `orchestration_runtime.mjs:3114-3118`):** `resumableProfiles` cho nối checkpoint `PAUSED_QUOTA` nên bổ sung nhánh `OR (provider = 'antigravity' AND profile_id LIKE 'antigravity-wsl-%')` đồng bộ với `selectChatProfileForQuota:2915` (hiện fail-closed an toàn).
2. **`ADV-CTO-BE-02` (`TIER_A` · vệ sinh cây làm việc):** Dọn tệp untracked `undefined` và thư mục `Tools/AgentHarness/scripts/wsl/__pycache__` do bước `py_compile` của CTO sinh ra trước khi bàn giao/đóng gói.
3. **`ADV-CTO-BE-03` (`TIER_A` · cổng `4795`):** Chạy lại riêng `test_foundation.mjs` khi Owner tắt server UAT (`PID 11908`, cổng `4795`) nếu cần bản lưu `326/326`.

VERDICT: CTO_APPROVE


---

<!-- actor: antigravity:gemini-4-neon-xhigh-cto; domain: codex-backend-and-f04-f05-final-addendum; session: cb0d1f77-ff27-4be5-a1cf-9007911c8585; read_only: true; candidateRevision: 860b9f6cbb778822f11127b5fbdbf41cd0d4a670a0376e82c5ae605f3d2abc18 -->
## 4. Phụ lục CTO S5 Final Addendum — Xác nhận Revision cuối 860b9f6c... & Bản vá F-04/F-05 do Codex viết

- **Vai trò & Độc lập chéo hãng:** Independent CTO S5 Final Addendum (`antigravity:gemini-4-neon-xhigh-cto`, chế độ chỉ đọc 100%, khác hãng với tác giả bản vá `codex:gpt-6.2-sol-xhigh`)
- **Revision đối chiếu:** `a6ed0f6cbba1609abb9cd692f43435a8dcc31bc50ca9acf0592aef6e9aa8d6c8` → **`860b9f6cbb778822f11127b5fbdbf41cd0d4a670a0376e82c5ae605f3d2abc18`** (`lane4Revision: c96352637ce6f4370ccd30c26acac42abab5875543bc8437c321ac1fec47aca2`, `frontendDistRevision: f7ee022c3597e5d69a7a7b1ee1795ea864c380834ecb04544a22226e0af88a9b`)

### Kết quả kiểm định trực tiếp

1. **Tính bất biến miền Backend & Vệ sinh cây làm việc (`candidate_manifest.json` + đối chiếu SHA-256 trực tiếp trên đĩa):**
   - `changedFromPrev` chỉ gồm đúng **3 tệp** Frontend/Playwright: `Tools/AgentHarness/frontend/src/contracts/chat_events.ts` (`137cedca…` → `b24db582…`), `Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs` (`d9244f28…` → `7bd3432f…`) và `Tools/AgentHarness/test/test_phase3_mobile_and_approval_banner_playwright.mjs` (`95b43d60…` → `78044c2c…`).
   - **0 byte Backend thay đổi**; toàn bộ **36/36** mục `entries` và **4/4** mục `distEntries` khớp SHA-256 byte-for-byte trên working tree (`0` mismatch), bảo toàn 100% miền Backend đã được Antigravity CTO S5 (`683c8195…`) ký `CTO_APPROVE`.
   - `pycacheCount === 0` (`Tools/AgentHarness/scripts/wsl/__pycache__` không tồn tại), `strayUndefinedExists === false`, `harnessNodeModulesExists === false`, `immutableChecks` (`2/2` `true`) và `x29aChecks` (`2/2` `true`) đều đạt.

2. **Xác minh bản vá `F-04` (`Tools/AgentHarness/frontend/src/contracts/chat_events.ts:188-203`):**
   - `isValidUtcTimestamp` kiểm tra định dạng ISO-8601 bắt buộc múi giờ (`Z` hoặc `±HH:MM`) với biên giờ/phút/giây hợp lệ, đồng thời đối chiếu ngược ngày/tháng/năm lịch UTC thực tế qua `Date.UTC` (có xử lý năm `0–99` bằng `setUTCFullYear(year, month - 1, day)`) và `Number.isFinite(Date.parse(value))` — chặn dứt điểm các mốc lệch lịch như `2026-02-30T00:00:00Z`.
   - Toàn tệp `chat_events.ts` dùng **0** `any`. Đóng hoàn toàn `F-04` (`ADV-UXR-F04`).

3. **Xác minh bản vá `F-05` (Playwright Desktop & Mobile):**
   - `Tools/AgentHarness/test/test_phase3_desktop_playwright.mjs:407-483` (`verifyBottomCollapseAndScroll`) và `Tools/AgentHarness/test/test_phase3_mobile_and_approval_banner_playwright.mjs:208-229, 471-476` (`verifyMobileBottomCollapse`) đều đo trực tiếp `renderedLines = previewHeight / lineHeight` trên `.message-collapsed-preview-text` sau khi bấm thu gọn ở đáy, khẳng định `1.5 <= renderedLines <= 3.35` (2–3 dòng hiển thị) kèm clipping (`lineClamp === '3' || overflow === 'hidden'`) cho **cả Owner lẫn Orchestrator** (Desktop kiểm thêm giảm chiều cao khung và cuộn đầu tin trong vùng nhìn). Đóng hoàn toàn `F-05`.

4. **Đối chiếu gói bằng chứng cuối & Zero-Mock `REAL_RUNTIME`:**
   - `acceptance_evidence_gate_result.json`: `verified: true`, `verifiedArtifactsCount: 8`, `verifiedCriteriaIds: AC-UXR-01..08`, `isPartial: false`, `uatPendingItems: ["AC-UXR-09"]`, đúng `candidateRevision: 860b9f6cbb778822f11127b5fbdbf41cd0d4a670a0376e82c5ae605f3d2abc18`.
   - `real_runtime_audit_report.json` (SHA-256 `5ad13c4f2a77acfbfc99441327355be9704556244ab3b693df98a2335cf81a73`): khớp `candidateRevision: 860b9f6c…`, `frontendDistRevision: f7ee022c…`, `mockedComponents: []`, Same-Hash Windows Portable `1ec3d76a848146cc07cccc33a57f6332f5a5b711079267d798ed286589b7e0db` (`portableHasNodeModules: false`, `harnessHasNodeModules: false`, `manifestVerified: true`, `cleanRoomE2ePassed: true`), `postPortableManifestVerified: true`, và `0` lỗi collector ở cả Source lẫn Portable (`consoleErrors/pageErrors/httpErrors/requestFailures = []`).
   - 3 tệp log kiểm thử tự động trong `evidence_logs/` (`test_browser_interface.txt`, `playwright_desktop_and_mobile.txt`, `backend_and_contracts.txt`) tồn tại và khớp nguyên SHA-256 ghi trong handoff.

5. **Đối chiếu hồ sơ rủi ro & bàn giao:**
   - `docs/RISK_REGISTER.md` (dòng 41–44) đã đóng `ADV-CTO-BE-02` và `ADV-UXR-F04` khớp `860b9f6c…`, `f7ee022c…`, `1ec3d76a…`, giữ `ADV-CTO-BE-01` & `ADV-CTO-BE-03` ở trạng thái `ADVISORY` `TIER_A`.
   - `docs/handoff/2026-12-04-chat-ux-streaming-viewer-and-provider-rotation.md` đồng bộ đầy đủ với `candidateRevision: 860b9f6c…`, `lane4Revision: c9635263…`, `frontendDistRevision: f7ee022c…` và toàn bộ gói bằng chứng cuối.

VERDICT: CTO_APPROVE
