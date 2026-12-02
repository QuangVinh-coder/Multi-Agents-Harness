# CONTEXT_CONTINUITY — Hồ sơ kế thừa ngữ cảnh liên tục cho Multi-Agents-Harness

> **Mục đích.** Ghi các mốc đã nghiệm thu và dẫn tới nguồn hiện hành khi mở phiên mới. Đọc cùng [STATUS](STATUS.md).

---

## 1. Lịch sử chặng đã hoàn tất & được Owner nghiệm thu (`ACCEPTED`)

| Chặng | Mã task | Nội dung cốt lõi | Trạng thái | Quyết định Owner |
|---|---|---|---|---|
| **M2 / M2.1 / M2.2** | `TASK-2026-1126-HARNESS-M2` | Ứng dụng Windows Portable Agent Harness lõi, SQLite WAL, 16 ca E2E, Replay/Timeline, Circuit-Breaker `<15%`, A/B Shadow Diff, Remote Bridge, Voice-to-Ticket | `COMPLETED` | `OL-2026-11-27-A03` |
| **M3.1 Foundation** | `TASK-2026-1127-HARNESS-M3-1` | 7 module lõi (`fs_safe`, `data_dir_resolver`, `instance_lock`, `vcs_adapter`, `workspace_isolation_a31`, `three_way_sync`, `rollback_journal`), `73/73` PASS | `COMPLETED` | `OL-2026-11-27-A12` |
| **M3.2 Orchestration** | `TASK-2026-1127-HARNESS-M3-2` | 10 module điều phối (`model_policy`, `usage_probes`, `profile_broker`, `worker_supervisor`, `steering_router`, `harness_supervisor`, `event_stream`, `storage_janitor`, `integration_receipt_bridge`, `startup_doctor`), SQLite `user_version = 24`, đóng `RK-030`, `30/30` PASS | `COMPLETED` | `OL-2026-11-27-A20` |
| **M3.3 Stacks + Chat-First UI** | `TASK-2026-1127-HARNESS-M3-3` | Mở rộng stack Unity (`.meta`/GUID + `Library` riêng)/Python/Native + đa-VCS + đóng `RK-031` (`17/17` PASS) & Giao diện Chat-First + CDP `Ca 20b.1..20b.5` | `COMPLETED` | `OL-2026-11-27-A30` |
| **Đợt 1 — Plan Fix UX M3.3** | `TASK-2026-1127-HARNESS-M3-3-UX` | Đủ 8 hạng mục UX (Browse Windows, Remote Tailscale/LAN + QR SVG + PWA 0 APK, Merge Rules/Skills không ghi đè, Trang `Accounts & Usage`, mở khóa `+ Add account`, kéo cạnh trên `.composer`, `Lịch sử đoạn chat`, `Startup Doctor`, SSE HTTP non-secure SHA-256), **`83/83` PASS** + Clean-Room `100%` | `COMPLETED` | `OL-2026-11-27-A30` |
| **Cải tổ — Phase 0** | `MASTER-PLAN-2026-12-01 · Phase 0` | Containment P0 (`Slice 0A → 0B → 0C`): `AUD3-01/02/07/08/10`, `POL-04`/`F-19`, `F-24`, `F-16`, đóng `RK-035`, mở `RK-036` → Phase 1B. Commit riêng **`cac245bc4ee7754c15bfef2d38e3e5111e3b90bf`** (local, chưa `git push`). QA độc lập vòng 2 **`QA_PASS`** (`110/110` offline PASS, `0/0` secrets, `0` vi phạm `BR-026` mới) | `ACCEPTED (PHASE 0)` | `OL-2026-12-01-A01`, `OL-2026-12-01-A04` |
| **Cải tổ — Phase 1A** | `MASTER-PLAN-2026-12-01 · Phase 1A` | Reform the Factory (`Slice 1A-1 → 1A-4` + gói hoàn thiện `3.1`/`ADV-01`/`ADV-06` + sửa `F-01` `Ca 21b`). **Đã chốt commit cục bộ riêng `07e53f9bd6cb174b2da68dbce50a04d9588c1364`** (`44` tệp, chưa `git push`, loại trừ 4 tệp `X31–X33`, bảo toàn nguyên `X29-A`). QA độc lập delta R2 (`d99c82d8...`) ký **`QA_PASS`** + CTO độc lập ký **`CTO_APPROVE`**. | `COMMITTED (07e53f9b)` | `OL-2026-12-02-A01`, `OL-2026-12-02-A02` |
| **Cải tổ — Phase 1B** | `MASTER-PLAN-2026-12-01 · Phase 1B` | Runtime Reliability (`Slice 1B-1 → 1B-4`): Scoped `workspaceAllowlist` (`SCOPED_PROJECT_ROOT` lọc VCS/build/secret/oversized + giữ Unity `.meta`), sửa dứt điểm `RK-036` hộp thoại Windows thật (`IFileDialog.Show(IntPtr.Zero)`, `MainWindowHandle != 0`, abort/close kill), Rewind (`"undefined"`, `WAITING_USAGE` 409, `UNCERTAIN`), Edit Message, server-confirmed `POST /api/chat/compact`, Cancel, `workspace_write` lane UI & Diff sau F5 (`N07`), `runStartupReconciler()` hợp nhất + `reconcileLeases()` + bỏ self-quarantine `ownerPid` (`AUD3-03`) + Worker Supervisor tree kill & `STOP_UNVERIFIED` (`AUD3-05`/`N10`) + `GET /api/orchestration/status` chỉ đọc (`peekReady`) & `POST /api/steering/consume`, SQLite v26 + `VACUUM INTO` backup + cascade trigger, bỏ blocking `spawnSync('powershell.exe')` (`RSK-08`, `test_project_stacks` từ ~83s → `1.63s`), đóng `RK-033`/`RK-034`, `.portable` + `default-model-policy` tự nâng cấp tách khỏi `owner-model-policy-override.json` (`N16` `FIX_VERIFIED`). **QA độc lập R2 (`b4093f3f...`) ký `QA_PASS` (`229/229` offline PASS + `7/7` đối kháng)** + **CTO độc lập (`ac7f08ba...`) ký `CTO_APPROVE` (`G1–G10` 10/10 PASS)** + **Owner UAT ĐẠT toàn bộ giao diện (gồm `RK-036` desktop thật) & CLI (`26/26` PASS, Clean-Room `ok: true` `65ac9e9d...`)**. | `ACCEPTED (CHỜ COMMIT PHASE 1B)` | `OL-2026-12-02-A01`, `OL-2026-12-02-A02`, `OL-2026-12-02-A03` |

---

## 2. Những nguyên tắc Owner đã chốt (KHÔNG ĐƯỢC QUÊN · KHÔNG HỎI LẠI)

1. **Harness dùng chung (`OL-2026-11-27-A30`, `OL-2026-11-30-X44`):** Repo độc lập tại `D:\Multi-Agents-Harness`. Luật và skills dùng chung điều phối đa dự án. Quy định chuyên môn đến từ dự án đích. Hỗ trợ Unity, Node, Python và Native được chọn qua adapter khi có marker tương ứng.
2. **Merge Rules & Skills KHÔNG GHI ĐÈ (`OL-2026-11-27-A26`):** Khi mở bất kỳ dự án nào, `Global Harness Core` và `Project-Local` được merge chỉ đọc trong bộ nhớ — tuyệt đối không ghi đè hay xóa luật của dự án đó; nếu trùng tên giữ nguyên cả 2 nguồn (`core/...` và `project/...`).
3. **Bọc CLI có sẵn, không viết lại LLM agent loop (`OL-2026-11-27-A28`):** Mở rộng bằng cách bọc trực tiếp `agy.exe`, `codex.exe`, `claude.exe` và Custom CLI trên lõi Node.js 24 ESM.
4. **Quyết định cải tổ `Q1–Q6` & `BR-026` (`OL-2026-12-01-A01`, chi tiết tại [Master Plan](plans/2026-12-01-plan-harness-reform-master-plan.md)):**
   - **`Q1`:** Hợp nhất `X28`, `X29-A`, phần còn hiệu lực `M4.1/M4.2` vào 1 Master Plan duy nhất; tách Phase 1 thành **Phase 1A (`Reform the Factory`)** và **Phase 1B (`Runtime Reliability`)**; bảo toàn hồ sơ `X29-A` & Plan cũ cho đến khi hoàn tất truy vết chuyển giao.
   - **`Q2`:** Dùng **Playwright trong `devDependencies` chỉ cho Development & QA** (cấm đóng gói vào Windows Portable production); kiểm thử tương tác thật (cấm `node.click()`, `force: true`, API bypass); phân biệt Mobile viewport vs điện thoại/4G thật (`UAT_PENDING`).
   - **`Q3`:** Phase 0–2 ổn định backend/runtime/UI hiện hữu; Phase 3 so sánh prototype 9 tiêu chí (`React+TS+Vite` vs `Preact` vs `Vanilla`) và trình Owner duyệt trước migration; TypeScript không thay thế runtime schema validation.
   - **`Q4` / `BR-026`:** **TUYỆT ĐỐI KHÔNG VIẾT TẮT** trong mọi tên tự định nghĩa (biến, hàm, lớp, tệp, mã lỗi mới `ERROR_*`, tên import tự đặt); giữ nguyên hợp đồng ngoài bắt buộc (`resetAtUtc`, `remainingPct`, `authDir`, `db`, `m32`, `node:*`). Tinh giản comment tiếng Việt tự nhiên (bỏ lặp hiển nhiên, bỏ 4 lượt humanizer). Scanner chặn 100% vi phạm mới; lập Legacy Baseline và xóa sạch 100% nợ `BR-026` trước cuối Phase 3.
   - **`Q5`:** Thay polling 30s bằng **Adaptive Watchdog** (`resetAt` + single-flight + backoff + jitter + kiểm tra sớm có giới hạn + nút làm mới thủ công), tuân thủ `ordinaryUsageAllowed`.
   - **`Q6`:** Tạm dùng **Checkpoint + `WAIT_RESOURCE`** trong khi `BR-011` (chuyển tài nguyên hợp lệ cùng hãng) đang mở; chuyển khác hãng bắt buộc xác nhận Owner trên cả Desktop & Mobile; Official Credits cần xác nhận chi phí; cấm tự hạ model, cấm rò `BUSINESS → PERSONAL`, cấm né Usage Limits, cấm cố đốt quota thật.
5. **Chống vòng lặp (`BR-024`) & Kỷ luật bằng chứng:** Tối đa **5 phương pháp khắc phục thực sự khác nhau** cho cùng một lỗi, không reset lịch sử thất bại khi đổi model/agent/grant/session; cấm nghiệm thu giả (`SKIP`/`NOT_RUN`/`API_FIXTURE`/mock ≠ `PASS`); kiểm soát 10 cấp độ trong Lõi 1.
6. **Điều phối và kiểm thử trên Windows.** Tra cách khởi chạy và chờ tiến trình trong [skill điều phối](../.agents/skills/agent-orchestrate/SKILL.md) và giữ nguyên quy tắc tiết kiệm ngữ cảnh `X31–X33`.
7. **Bắt buộc xuất Markdown hướng dẫn nghiệm thu step-by-step (`OL-2026-12-02-A01`):** Kể từ `2026-12-02`, mỗi khi agent làm một chức năng mới, bản sửa hành vi hoặc hoàn tất một chặng, **bắt buộc** xuất 1 tệp Markdown hướng dẫn nghiệm thu từng bước (bấm nút nào / chạy lệnh nào + tiêu chí PASS đo được cho từng bước) trong `docs/owner_review/YYYY-MM-DD-huong-dan-nghiem-thu-<slug>.md` trước khi báo xong (đã ghi vào `CE-08` và `agent-plan-executor`).

---

## 3. Context Checkpoint — Mốc chuyển giao Phase 0 → Phase 1A (`2026-12-01 23:41 +07:00`)

### 3.1. Kết quả Phase 0, Bằng chứng & Trạng thái UAT trung thực

- **Master Plan đang áp dụng:** [`docs/plans/2026-12-01-plan-harness-reform-master-plan.md`](plans/2026-12-01-plan-harness-reform-master-plan.md)
- **Git commit chốt Phase 0 (local, chưa `git push`):** **`cac245bc4ee7754c15bfef2d38e3e5111e3b90bf`** (`18` tệp Phase 0; giữ nguyên ngoài commit 4 tệp chưa commit của Owner theo `X31–X33`: `AGENTS.md`, `.agents/rules/team-workflow.md`, `.agents/skills/agent-orchestrate/SKILL.md`, `docs/owner-log/2026-12.md`).
- **Bằng chứng tự động QA độc lập vòng 2 (`489a0b7c-5fbe-4814-9fe3-8d83db7a4e38`, read-only):**
  - 3 bộ test Phase 0 mới (`control_plane_safety` 3 + `provider_containment` 3 + `security_containment` 2): **8/8 PASS**.
  - 5 bộ hồi quy cốt lõi (`scanner` 15 + `stacks` 17 + `ux` 17 + `live_chat` 12 + `orchestration` 41): **102/102 PASS** (`110/110` tổng).
  - `node Tools/AIControlPlane/scan_secrets.mjs`: **270 tệp · `CHẮC = 0 · NGHI VẤN = 0`** (exit 0).
  - `node Tools/AIControlPlane/scan_javascript_rules.mjs`: **35 tệp · `0` blocker · `8` advisory** (`JSCC-FILE-LENGTH` tồn đọng, exit 0), `0` vi phạm `BR-026` mới.
- **Đối chiếu trung thực `102` vs baseline `106` & các test chưa chạy / lỗi thời:**
  - 4 ca chênh thuộc `test_harness_end_to_end.mjs`: `Ca 2` (PASS nhưng **`SUPERSEDED`**: đòi `70/30`), `Ca 3` (PASS nhưng **`SUPERSEDED`**: cấm Researcher dùng Codex + `Carbon`/`Argon`), `Ca 7` (**FAIL đúng chủ đích do Phase 0 `F-24`** chặn `acc1-business -> acc1-personal`), `Ca 16` (PASS, còn hiệu lực).
  - 7 ca ngoại tuyến khác trong `test_harness_end_to_end.mjs`: `Ca 1, 4, 9, 10, 12, 14` PASS (6/6); `Ca 5` **FAIL đúng chủ đích do Phase 0 `F-24`**.
  - 5 ca chưa chạy trong `test_harness_end_to_end.mjs`: `Ca 6, 11` (live CLI — không đốt quota), `Ca 8` (đóng gói Portable — chạy ở Phase 1B), `Ca 13` (live + lỗi thời `F-24`), `Ca 15` (live + lỗi thời `AUD3-07` `?keepAwakePath=`).
  - `test_foundation.mjs` (`25` top-level test, `Ca 23.6–23.7` biên dịch C#/đóng gói Portable nặng — chạy trọn ở Phase 1B); `test_browser_interface.mjs` (`10` subtest CDP cũ — rà & thay dần bằng Playwright thật ở Phase 1A).
- **Trạng thái UAT thực tế trên `http://127.0.0.1:4790` (`AH-Phase0-UAT`, đã dừng `PID 13448` & `PID 7088`):**
  - **Owner đã kiểm đạt (`OL-2026-12-01-A03`):** đăng nhập cục bộ (`1.1`, `1.3`) + 4/4 chốt API Phần B (`415 ERROR_UNSUPPORTED_MEDIA_TYPE`, `403 ERROR_INVALID_ORIGIN`, `400 ERROR_KEEP_AWAKE_PATH_NOT_ALLOWED`, `429 ERROR_POLICY_CONSUMER_AUTOMATIC_ROTATION_BLOCKED`; kèm lượt smoke trước đó `429 ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED`).
  - **Lỗi tồn đọng tái hiện thực tế (`REPRODUCED_CURRENT` → `RK-036`, giao Phase 1B):** Bước `4.1` (`Chọn thư mục trên Windows...`) treo ở dòng chờ, `powershell.exe` (`PID 7088`, `SessionId = 1`, `Responding = True`) có `MainWindowHandle = 0` do mã cũ `X11–X12` (`hypertext_transfer_protocol_controller.mjs:348`, `windowsHide: true` + Form `Opacity = 0`, `ShowInTaskbar = $false`). Bắt buộc sửa dứt điểm và kiểm bằng thao tác thật trên Windows desktop (cấm mock).
  - **Owner chưa thực hiện thủ công (`UAT_NOT_EXECUTED_BY_OWNER` — KHÔNG đánh dấu Owner PASS):** Bước `1.2` (nhập sai 6 lần trên trình duyệt), `2.1–2.3` (bấm panel), `3.1–3.6` (Remote Access qua LAN/Tailscale & thu hồi token trên thiết bị thứ hai — mới phủ bằng test tự động `test_phase0_security_containment.mjs`), `5.1` (bấm Đăng xuất).

### 3.2. Finding đã sửa, Phương pháp thất bại (KHÔNG LẶP LẠI) & Ngân sách đã dùng

- **Finding Phase 0 đã sửa và xác minh (`QA_PASS` R2):** `F-01` (`TIER_C`: rò guard `allowSameProviderAutomaticRotation` ở `validateChatInput`, `checkWaitingChatUsage`, `createCoordinatorAuthoredHandoff`, `sendChatMessage` idempotent `PAUSED_QUOTA` retry), `F-02` (`TIER_B`: lệch mã `RSK-01..10` so với Master Plan §9.3), `F-03` (`TIER_B`: 5 tên viết tắt mới vi phạm `BR-026`), `ADV-01` (comment `scan_secrets.mjs`), `ADV-02` (`deadline exceeded` → `TURN_TIMEOUT` trong `codex_turn.mjs`).
- **Phương pháp / bẫy kỹ thuật đã thất bại — cấm lặp lại:**
  1. `node:test` chạy các hook `t.after()` theo thứ tự **FIFO** (không phải LIFO): đăng ký `rmSync` trước `application.close()` gây `EPERM` Windows trên tệp SQLite đang mở và treo tiến trình Node. Luôn dọn tài nguyên bằng `try { ... } finally { await application.close(); cleanup(); }` kèm `agent: false` / `Connection: close`.
  2. Chặn `allowSameProviderAutomaticRotation` chỉ ở `selectChatProfileForQuota` là **thiếu**: bắt buộc khóa đồng bộ trên tất cả nhánh chat/handoff/idempotent retry.
  3. Đặt `const token = "<jwt>"` trong fixture test làm `scan_secrets.mjs` báo 2 finding (`JWT` + `token =`); dùng tên biến trung tính (`headerValue`) khi cần test riêng từng luật.
  4. Kiểm thử hộp thoại Windows bằng mock `system.pickFolder` bỏ lọt 100% lỗi `MainWindowHandle = 0` (`RK-036`).
- **Lịch sử sử dụng ngân sách:** Phase 0 dùng 1 đợt triển khai dọc (`0A → 0B → 0C`) + 1 subagent QA độc lập read-only (`489a0b7c-5fbe-4814-9fe3-8d83db7a4e38`, 2 vòng: R1 `QA_FAIL` → sửa dứt điểm → R2 `QA_PASS`); **0** tiêu hao quota thật của Codex/Antigravity CLI.

### 3.3. Rủi ro, Blocker, Nợ kỹ thuật & Trạng thái `X29-A`

- **Rủi ro & nợ còn mở:** `RSK-01..RSK-10` (chi tiết trong [`docs/RISK_REGISTER.md`](RISK_REGISTER.md)), `RK-032` (Phase 3), `RK-033` / `RK-034` / `RK-036` (Phase 1B), `ADV-03` (bền vững danh sách token Remote qua hard crash + mặc định `keepAwakeStatePath`, chuyển Phase 1B–3), nợ viết tắt `BR-026` trong mã nền cũ (lập Legacy Baseline ở Phase 1A, dọn 100% trước cuối Phase 3).
- **Blocker trung thực:** `BR-011` (chưa có xác nhận văn bản cho phép xoay consumer cùng hãng → giữ `POLICY_BLOCKED`), spike Codex Phương án A (`accountSession/list` + cô lập `app-server`, Phase 2), spike Antigravity `--app_data_dir`/WSL (Phase 2), `UAT_PENDING` (COM dialog thật Phase 1B, OAuth/MFA thật Phase 2, điện thoại 4G thật Phase 3).
- **Bảo toàn `X29-A` & việc chưa tích hợp:**
  - `agents/branches/fix/lane1-x29a-researcher-policy/codex-gpt-6.2-sol-high/BRANCH_MANIFEST.json` (SHA-256 `852D0B7BB210D8FCB4F80395613612D306E1A16231E10F9B70CF7D8DFBFD90D1`) — nguyên trạng (`PAUSED_PRESERVED`).
  - `agents/branches/.control/grants/company-x29-a-researcher-policy.json` (SHA-256 `D8F7AC402986119A88C444E09346ABF4BA0FF24E9D78AA27B9D0F4B038425BEE`) — nguyên trạng (`1/4` Executor).
  - 4 tệp chưa commit của Owner (`X31–X33`): `AGENTS.md`, `.agents/rules/team-workflow.md`, `.agents/skills/agent-orchestrate/SKILL.md`, `docs/owner-log/2026-12.md` — giữ nguyên ngoài commit Phase 0.

### 3.4. Phạm vi, Phụ thuộc, Quyền hạn & Exit Gate **Phase 1A (`Reform the Factory`)**

- **Quyền hạn:** Owner đã cấp quyền tự chủ toàn phần cho **Phase 1A** theo `OL-2026-12-01-A04` (không cần xin duyệt lại từng lát trong Master Plan; áp dụng **Independent Bootstrap 6 bước**, không tự `git push`, không chạm 4 tệp `X31–X33`, bảo toàn `X29-A` đến khi hoàn tất Bảng kiểm Chuyển giao §5.2).
- **Phụ thuộc đầu vào:** Phase 0 commit `cac245b` (đã xong).
- **Các lát triển khai Phase 1A (`Reform the Factory` — cả Hệ thống A & B):**
  1. **Slice 1A-1 — Unified Policy & Role Catalog (`RSK-06`, `N11`, `X28`/`X29-A`):** 1 nguồn Policy duy nhất (`model_policy.mjs` + `model-policy.json`), xóa hoàn toàn luật 70/30 (`ERR_ALLOCATION_70_30_VIOLATION`), gỡ hard-pin cấm Researcher dùng Codex (`ERR_INVARIANT_RESEARCHER`), tên `Carbon`/`Argon` cũ và ép `EXECUTOR` trong `validateChatInput`; bổ sung `MAINTAINER` & `PLANNER`; đồng bộ API/CLI/HTTP/Voice và cập nhật các test oracle lỗi thời (`Ca 2, 3, 5, 7, 13, 15` thuộc phạm vi chính sách mới); sửa `rules_and_skills_catalog.mjs` quét động đủ 17/17 luật và giữ Unity skill cho dự án Unity.
  2. **Slice 1A-2 — Unified Grant, QA Verdict & 10-Level Anti-Loop / 5-Strategy Ledger (`RSK-03`, `N05`, `N06`, `BR-024`):** Hợp nhất QA verdict + grant consumption về 1 nguồn thẩm quyền; cấm re-issue grant reset `consumedTurns`; fail-closed khi resume thiếu grant; triển khai Finding & 5-Strategy Attempt Ledger (`findingId`, `canonicalFingerprint`, `aliasLineage`, kiểm soát trùng `REMEDIATION_STRATEGY`, dao động A↔B, 10 cấp độ, không reset khi đổi model/agent/grant/session); sửa `manage_virtual_branch.mjs` & `watchdog_runner.mjs`.
  3. **Slice 1A-3 — AC/Evidence Gate, `run_research` Hash Lock & Preflight (`RSK-01`, `N01`, `N02`, `N08`):** Hợp nhất AC/Evidence Gate (`company_merge.mjs` + `integration_receipt_bridge.mjs`) yêu cầu đủ bằng chứng theo từng AC, chặn `SKIP`/`NOT_RUN`/`API_FIXTURE` cho tiêu chí bắt buộc, khóa SHA-256 ứng viên và dọn tệp tạm credential; khóa `planSha256` trong `run_research.mjs`; dựng bước Preflight <1s cho nhánh ảo.
  4. **Slice 1A-4 — `BR-026` Scanner + Legacy Baseline & Real Testing Infra (`Q2`, `Q4`, `N03`, `N04`, `N16`):** Mở rộng `scan_javascript_rules.mjs` quét toàn repo (`src/`, `test/`, `Tools/AIControlPlane/`, `.agents/skills/**/scripts/`), chặn cứng 100% vi phạm viết tắt `BR-026` mới + xuất file Legacy Baseline cho vi phạm cũ; cài **Playwright trong `devDependencies` only** (`package.json`, tuyệt đối không vào Portable) + test `N03` (overlay real-input `FIX_VERIFIED`) & `N04` (`INFRA_READY`/`RED_VERIFIED`); dựng Clean-Room có `m32` (`N16` `INFRA_READY`/`RED_VERIFIED`).
- **Exit Gate Phase 1A (ĐÃ HOÀN TẤT — `2026-12-02 01:02 +07:00`):**
  - `N01`, `N02`, `N03`, `N05`, `N06`, `N08`, `N11` = **`FIX_VERIFIED`**; `N04`, `N16` = **`INFRA_READY`** + **`RED_VERIFIED`**; `0` policy drift `70/30` / Researcher; `scan_javascript_rules.mjs` (`68` tệp) **`0` blocker** với `br026_legacy_baseline.json` khóa chặt từ `git archive cac245b` (`611` nợ cũ → `610`, `0` nợ mới); `scan_secrets.mjs` (`278` tệp) **`0/0`**.
  - **Independent QA (`9c5d62b3-fba3-4ba0-b47b-35c36dff5446`):** đóng toàn bộ 9 finding (`F-01`..`F-08` vòng 1 + hồi quy 1 dòng `F-09` vòng 2 tại `assignment_grant.mjs:485`), ký **`QA_PASS` (`10/10` Gates, `133/133` tests PASS)**.
  - **Independent CTO (`a4bb4898-d92c-40f8-85c6-fab1b5a71cfc`):** đối chiếu khớp `13/13` SHA-256 (gồm `X29-A` nguyên vẹn), xác nhận xử lý `Escalation Cap = 2` (`F-09` đóng hoàn toàn không cần waiver), chạy Windows Portable `clean_room_smoke_test.mjs` (`ok: true`, `packageSha256: d170ee7e80c33f15ccd057c1db6f09a3cc1653e572d797e0a9130fd6c4792804`, `0` `node_modules`/Playwright), ký **`CTO_APPROVE` (`G1–G10` 10/10 PASS, `0` finding chặn)**.
  - **Bài học kỹ thuật Phase 1A (KHÔNG LẶP LẠI):** (1) `inspectTreePath` trả `kind: 'absent'` (không phải `'missing'`) khi đường dẫn chưa tồn tại; (2) `mergeSlotHistoryEntry` phải bảo toàn `sourceSlot?.transferredToSlotId` khi nạp lại `historicalSlotStateById` để đổi tên nối tiếp không cộng dồn kép lượt và mở rộng song song không bị nhiễm `infraAborts`; (3) sinh `br026_legacy_baseline.json` từ `git archive cac245b` rồi quét cây làm việc hiện tại đảm bảo toán học `0` nợ mới; (4) `server.mjs` `runCli()` yêu cầu `TEMP`/`TMP`/`TMPDIR` tách khỏi `HARNESS_DATA_DIR`.

---

## 4. Context Checkpoint — Mốc chuyển giao Phase 1A → Phase 1B (`2026-12-02 06:11 +07:00`)

### 4.1. Trạng thái Revision, Chốt Commit Phase 1A & Bảo toàn tài sản

- **Chuỗi commit cục bộ (chưa `git push`):**
  - Phase 0: **`cac245bc4ee7754c15bfef2d38e3e5111e3b90bf`** (`18` tệp Phase 0).
  - Phase 1A: commit cục bộ riêng ngay sau `cac245b` (`44` tệp Phase 1A gồm `Slices 1A-1 → 1A-4` + gói hoàn thiện delta `3.1`/`ADV-01`/`ADV-06` + bản vá `F-01` `Ca 21b`).
- **4 tệp chưa commit của Owner (`X31–X33` — GIỮ NGUYÊN NGOÀI COMMIT PHASE 1A/1B):** `AGENTS.md`, `.agents/rules/team-workflow.md`, `.agents/skills/agent-orchestrate/SKILL.md`, `docs/owner-log/2026-12.md`.
  - **44 tệp Phase 1A chưa commit (`Slices 1A-1 → 1A-4` + gói hoàn thiện delta `3.1`/`ADV-01`/`ADV-06`):**
    - *Cấu hình, luật & tài liệu (`13` tệp):* `.agents/config/model-policy.json`, `.agents/rules/codex-execution-contract.md`, `.agents/rules/company-workflow.md`, `.agents/rules/control-plane-governance.md`, `.agents/rules/owner-dialogue-log.md`, `.agents/rules/review-scorecard.md`, `.agents/rules/vietnamese-comment-standard.md`, `.agents/skills/agent-handoff/SKILL.md`, `.agents/skills/agent-plan-executor/SKILL.md`, `Tools/AgentHarness/HUONG_DAN_SU_DUNG.md`, `docs/CONTEXT_CONTINUITY.md`, `docs/RISK_REGISTER.md`, `docs/STATUS.md`, `docs/owner_review/README.md`, `docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-1a.md`, `docs/plans/2026-12-01-plan-harness-reform-master-plan.md` (`16` tệp gồm cả docs).
    - *Control Plane & Harness Core/UI (`17` tệp):* `.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs`, `codex_turn.mjs`, `company_merge.mjs`, `manage_virtual_branch.mjs`, `watchdog_runner.mjs`; `.agents/skills/agent-research/scripts/run_research.mjs`; `Tools/AIControlPlane/scan_javascript_rules.mjs`, `br026_legacy_baseline.json`, `acceptance_evidence_gate.mjs`, `remediation_attempt_ledger.mjs`; `Tools/AgentHarness/scripts/clean_room_smoke_test.mjs`; `Tools/AgentHarness/src/controllers/browser/workspace_controller.js`; `Tools/AgentHarness/src/core/acceptance_evidence_gate.mjs`, `remediation_attempt_ledger.mjs`, `integration_receipt_bridge.mjs`, `model_policy.mjs`, `rules_and_skills_catalog.mjs`; `Tools/AgentHarness/src/models/harness_engine.mjs`, `orchestration/orchestration_runtime.mjs`; `package.json`, `package-lock.json`.
    - *Kiểm thử (`7` tệp):* `Tools/AgentHarness/test/test_browser_interface.mjs`, `test_harness_end_to_end.mjs`, `test_orchestration.mjs`, `test_phase1a_gate_research_preflight.mjs`, `test_phase1a_grant_and_antiloop.mjs`, `test_phase1a_playwright_and_cleanroom.mjs`, `test_phase1a_unified_policy_and_catalog.mjs`.
- **Hồ sơ `X29-A` (đã đối chiếu SHA-256 ngày 2026-12-02 — NGUYÊN VẸN 100%):**
  - `agents/branches/fix/lane1-x29a-researcher-policy/codex-gpt-6.2-sol-high/BRANCH_MANIFEST.json`: `852D0B7BB210D8FCB4F80395613612D306E1A16231E10F9B70CF7D8DFBFD90D1`.
  - `agents/branches/.control/grants/company-x29-a-researcher-policy.json`: `D8F7AC402986119A88C444E09346ABF4BA0FF24E9D78AA27B9D0F4B038425BEE`.
- **Server UAT cổng `4790` (`PID 25820`, `Tools/AgentHarness/src/server.mjs`):** Đã dừng sạch (`PORT_4790_IN_USE=False`).

### 4.2. Phản hồi nghiệm thu của Owner, Kết quả Delta `3.1`/`ADV-01`/`ADV-06` & Kiểm định còn dở

- **Phản hồi UAT Phase 1A của Owner (`OL-2026-12-02-A02`):**
  - Đã xác minh máy chủ cổng `4790` chạy đúng live candidate Phase 1A (`Tools/AgentHarness/src/server.mjs`).
  - `3.1` UI: thiếu vai `MAINTAINER`; `Gemini 4 Carbon` còn hiện `OWNER-LOCKED`; Codex chưa mở đầy đủ model theo từng tài khoản (**đã xác nhận thuộc Phase 2 `ACC-05`**, không mở rộng scope Phase 1A).
  - `B.1` (nguyên văn): `1) 50/50 + RESEARCHER Codex + MAINTAINER -> 200 live_usage_dynamic`; `2) Chặn Claude max thiếu provider -> 403 ERR_FORBIDDEN_EFFORT`; `3) Chặn effort bịa Codex -> 403 ERR_POLICY_EFFORT_FORBIDDEN` *(không suy diễn vượt mức về kiểm tra provider)*.
  - `B.2`: `12/12` PASS (`0` fail/skip/cancelled), `scan_javascript_rules.mjs`: `68` tệp · `0` blocker · `8` advisory · `610` nợ cũ `BR-026`, `scan_secrets.mjs`: `279` tệp · `CHẮC = 0 · NGHI VẤN = 0`.
- **Hoàn thiện delta Phase 1A đã code & tự kiểm xong (`Orchestrator`):**
  - **`3.1` (`OL-2026-11-30-X12`):** Gỡ khóa thực thi `ownerLocked: true` / `ERR_CARBON_OWNER_LOCKED` và nhãn `OWNER-LOCKED` khỏi `model-policy.json`, `model_policy.mjs`, `assignment_grant.mjs`, `harness_engine.mjs`, `workspace_controller.js`, `company-workflow.md`, `control-plane-governance.md`, `HUONG_DAN_SU_DUNG.md`; bổ sung `Planner` & `Maintainer` vào `ROLES` (9 vai) & `FALLBACK_POLICY`, ẩn model Argon đã sunset khỏi dropdown UI; thêm Playwright chuột thật mở `Role Routing Matrix` xác nhận `MAINTAINER`/`PLANNER`/`Gemini 4 Carbon` mở khóa.
  - **`ADV-01`:** Chuyển bản gốc `remediation_attempt_ledger.mjs` vào `Tools/AgentHarness/src/core/remediation_attempt_ledger.mjs` (để Windows Portable đóng gói cùng; `Tools/AIControlPlane/remediation_attempt_ledger.mjs` tái xuất); nối trực tiếp vào `company_merge.mjs` (`company-init` kiểm chu trình `dependencyEdges`, `company-remediation` & `company-rca` cưỡng chế trùng chiến lược/RCA sau 2 `QA_FAIL`/trần 5 chiến lược `BR-024`, `company-qa` chặn dao động A↔B `ERROR_ACCEPTANCE_OSCILLATION_DETECTED`, `company-integrate` chặn `tradeoffConflict`); sửa `watchdog_runner.mjs:369` tuân thủ `opts.autoRestartOnStall`. *(Phần tích hợp ledger vào SQLite chat/worker của Hệ thống B ghi rõ là hạng mục Phase 1B/2.)*
  - **`ADV-06`:** Siết fail-closed trên `acceptance_evidence_gate.mjs`, `company_merge.mjs` (`init`/`verdict`/`integrate`) và `integration_receipt_bridge.mjs` (`companyProof`): từ chối mọi ticket/receipt thiếu hoặc rỗng `requiredAcceptanceCriteria: []` (`ERROR_ACCEPTANCE_CRITERIA_REQUIRED` / `ERR_COMPANY_RECEIPT_MISMATCH`).
- **Bằng chứng QA độc lập delta R2 (`d99c82d8-5998-4de8-8c23-e64b455e6c97`, `QA_PASS`):**
  - Vòng 1 bắt được `F-01` (`TIER_B`, `test_browser_interface.mjs:1686` `Ca 21b` thiếu sao chép `assignment_grant.mjs` cạnh `company_merge.mjs`). Đã vá `F-01` và kiểm lại vòng 2: **`11/11` `test_browser_interface.mjs` PASS** (gồm `Ca 21b`), **`13/13` Phase 1A PASS**, **`41/41` orchestration PASS**, **`13/13` E2E offline subset PASS**, **`6/6` ca đối kháng độc lập PASS**, Windows Portable `clean_room_smoke_test.mjs` **`ok: true`** (`packageSha256: 876cb701f66910396e9b1d43aa3ad7f57d62faa17e5af111bec086043f86b692`, `0` rò `node_modules`/Playwright), `scan_javascript_rules.mjs`: **`69` tệp · `0` blocker · `8` advisory · `610` nợ cũ `BR-026`**, `scan_secrets.mjs`: **`280` tệp · `CHẮC = 0 · NGHI VẤN = 0`**.
  - Đã cập nhật đồng bộ `docs/RISK_REGISTER.md` (đóng `ADV-06`, chốt ranh giới `ADV-01` & `3.1`), `docs/plans/2026-12-01-plan-harness-reform-master-plan.md`, `docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-1a.md`, `docs/STATUS.md` và `docs/CONTEXT_CONTINUITY.md` (đóng `A-01`).

### 4.3. Ngân sách đã dùng, Finding/Bài học mới & Trạng thái Phase 1B / Phase 2

- **Ngân sách đã dùng đến mốc này:**
  - Phase 0: 1 đợt triển khai dọc + 1 QA độc lập read-only (2 vòng → `QA_PASS`).
  - Phase 1A (`1A-1 → 1A-4`): 1 đợt triển khai dọc + 1 QA độc lập (`9c5d62b3...`, 3 vòng đóng `F-01`..`F-09` → `QA_PASS`) + 1 CTO độc lập (`a4bb4898...` → `CTO_APPROVE`).
  - Phase 1A delta (`3.1`/`ADV-01`/`ADV-06`): 1 đợt sửa mục tiêu + 1 lượt QA độc lập delta (`9c5d62b3...`, bị ngắt `429` trước khi chốt verdict). **0** tiêu hao quota thật của Codex/Antigravity CLI.
- **Bài học kỹ thuật mới từ gói delta (KHÔNG LẶP LẠI):**
  - `test_browser_interface.mjs` (`Ca 21b`, dòng 1686) chỉ chép `Tools/AgentHarness/` (từ Portable) và `company_merge.mjs` — không chép `Tools/AIControlPlane/` → các lõi dùng chung như `acceptance_evidence_gate.mjs` và `remediation_attempt_ledger.mjs` phải đặt bản gốc trong `Tools/AgentHarness/src/core/` và để `Tools/AIControlPlane/` tái xuất.
  - `manage_virtual_branch.mjs` yêu cầu tên thư mục task khớp `lane[1-9]-<slug>` (không chấp nhận `lane0-` hay `lane-` thiếu số).
  - Các nguyên nhân gốc Phase 1B đã khảo sát sẵn (không cần quét lại từ đầu ở phiên mới):
    - **`RK-036` (hộp thoại chọn thư mục Windows bị ẩn):** `hypertext_transfer_protocol_controller.mjs:15-110, 348` dùng `windowsHide: true` + `Form` có `Opacity = 0`, `ShowInTaskbar = $false`, không bơm message loop / không gọi `SetForegroundWindow` nên Windows Foreground Lock ẩn hộp thoại (`MainWindowHandle = 0`); đồng thời cần hủy tiến trình PowerShell khi request/panel bị abort. Bắt buộc sửa dứt điểm và kiểm bằng thao tác thật trên Windows desktop (cấm mock).
    - **`AUD3-04` / `N16`:** `Tools/AgentHarness/src/server.mjs:51-73` `productionOrchestration()` nhánh mặc định thiếu `workspaceAllowlist` an toàn (Scoped Project Tracking Policy theo Master Plan §1.4).
    - **Rewind `"undefined"` (`AUD3-17`):** `workspace_view.js:654` đọc `file.relativePath` trong khi backend/controller dùng `file.file`.
    - **`GET /api/orchestration/status` nuốt steering:** `orchestration_runtime.mjs:4979-4985` gọi `steering.takeReady(...)` ngay trong đường `GET`.
    - **`AUD3-03` brick broker & thiếu Startup Reconciler hợp nhất:** `orchestration_runtime.mjs:5027, 5080-5089` và `worker_supervisor.mjs` chưa nối `windows_m4_guard.exe` / `requestSoftStop` triệt để.
    - **Blocking `spawnSync('powershell.exe')` (`RSK-08`):** `profile_broker.mjs:27, 71` và `safe_file_system_operation.mjs:1233` (khiến `test_project_stacks.mjs` mất ~83s).
- **Ranh giới giữ nguyên cho Phase 2 (KHÔNG làm tràn vào Phase 1A/1B):** Global Account Pool tách khỏi `projectId`, mở động toàn bộ model/effort/Fast theo từng tài khoản Codex & Antigravity (`ACC-05`), Multi-Workspace Discovery (`ACC-02`/`ACC-03`), Usage Parser động + Adaptive Watchdog (`Q5`), `BR-011` (`POLICY_BLOCKED`).
- **Quy định vĩnh viễn bắt buộc giữ (`OL-2026-12-02-A01`):** Mọi chức năng mới, bản sửa hành vi hoặc chặng bàn giao đều PHẢI có tài liệu Markdown hướng dẫn nghiệm thu step-by-step trong `docs/owner_review/YYYY-MM-DD-huong-dan-nghiem-thu-<slug>.md` (nêu rõ thao tác bấm nút/lệnh và tiêu chí PASS đo được).

---

## 5. Context Checkpoint — Mốc bàn giao Phase 1B (`OWNER UAT ĐẠT`) → Phase 2 (`2026-12-02 08:06 +07:00`)

- **Chuỗi commit cục bộ (chưa `git push`):**
  - Phase 0: **`cac245bc4ee7754c15bfef2d38e3e5111e3b90bf`** (`18` tệp).
  - Phase 1A: **`07e53f9bd6cb174b2da68dbce50a04d9588c1364`** (`44` tệp).
  - Phase 1B: đang nằm trong working tree chưa commit (`23` tệp mã/test đã qua `QA_PASS` R2 + `CTO_APPROVE` `G1–G10` + **Owner UAT ĐẠT toàn bộ tại `OL-2026-12-02-A03`**, cộng các tệp hồ sơ đóng mốc và `docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-1b.md`).
- **Kết quả Owner UAT trực tiếp (`OL-2026-12-02-A03`):**
  - Toàn bộ hạng mục trên giao diện đạt (đã đóng `RK-036` sang **`FULL_ACCEPTED`** trên desktop thật).
  - API/DB: `SQLite user_version -> 26`, `Dispatch lane-uat-1b-f5 -> 201`, `POST /api/chat/compact (short session) -> 200 false NOTHING_TO_COMPACT`.
  - Test + Clean-Room + Scanner: `26/26` PASS (`3.43s`), `clean_room_smoke_test.mjs` `ok: true` (`packageSha256: 65ac9e9d075c65fba3cd2e4cb17e4309f0490d7312abd3625390744fd8ed25fc`), `scan_javascript_rules.mjs` `73` tệp · `0` blocker · `9` advisory · `610` nợ cũ `BR-026`.
- **Tài sản bảo toàn 100% nguyên trạng:**
  - 4 tệp `X31–X33` của Owner (tuyệt đối KHÔNG gộp vào commit Phase 1B/2): `AGENTS.md`, `.agents/rules/team-workflow.md`, `.agents/skills/agent-orchestrate/SKILL.md`, `docs/owner-log/2026-12.md`.
  - 2 tệp `X29-A`: `BRANCH_MANIFEST.json` (`852D0B7BB210D8FCB4F80395613612D306E1A16231E10F9B70CF7D8DFBFD90D1`) & `company-x29-a-researcher-policy.json` (`D8F7AC402986119A88C444E09346ABF4BA0FF24E9D78AA27B9D0F4B038425BEE`).
- **Bài học kỹ thuật Phase 1B (KHÔNG LẶP LẠI):**
  1. `execFileSync` trong cùng tiến trình Node chặn event loop không cho `http.createServer` nhận request của chính bài kiểm thử — luôn dùng `execFile` bất đồng bộ khi kiểm thử hộp thoại Windows hoặc tiến trình song song với server cục bộ.
  2. `options` trong `workspace_view.js:291` là `Object.entries` (không tạo thẻ `<option>`); khi cập nhật `<select>` động phải tạo trực tiếp `createHtmlElement('option', ...)` và thêm placeholder bị disable khi có `>= 2` lựa chọn chưa chọn sẵn.
  3. Khi sửa/xóa bảng `worker_runs` trong SQLite có trigger `trg_tasks_before_delete_cascade`, phải `DROP TRIGGER IF EXISTS` trước khi `DROP TABLE` và tạo lại trigger sau khi `ALTER TABLE ... RENAME TO`.
  4. Không cache vô thời hạn `startTimeMs` của PID tiến trình ngoài (tránh nguy cơ tái sử dụng PID Windows); chỉ dùng hằng thời gian khởi chạy cho chính `process.pid`.
- **Bước tiếp theo ngay khi mở phiên mới:**
  1. Kiểm tra cổng `4790` (dừng server UAT nếu Owner chưa tắt) và chạy `scan_secrets.mjs` (`0/0`).
  2. Tạo **Git commit cục bộ riêng cho Phase 1B** (chưa `git push`, loại trừ tuyệt đối 4 tệp `X31–X33`, giữ nguyên SHA-256 `X29-A`).
  3. Khởi động **Phase 2 (`Account Pool, Providers & Continuity`)** theo [Master Plan](plans/2026-12-01-plan-harness-reform-master-plan.md): Global Account Pool tách khỏi `projectId` (`ACC-01..10`), chọn động toàn bộ model/effort/Fast theo tài khoản sống (`ACC-05`, chuyển `N04` từ `RED_VERIFIED` sang `FIX_VERIFIED`), Usage Parser động (`1/2/N` bucket, 20 `PlanType`, `ordinaryUsageAllowed`) + Adaptive Watchdog (`Q5`), Spike Codex Phương án A (`accountSession/list` + cô lập `app-server` theo workspace) & Antigravity WSL, Multi-Session Authority (`session_authority_leases` + `task_ownership_leases`), compliance `POL-01..10` (`BR-011` vẫn `POLICY_BLOCKED`, không tự đốt quota thật), QA/CTO độc lập + xuất hướng dẫn nghiệm thu step-by-step Phase 2 (`OL-2026-12-02-A01`).

---

## 6. Context Checkpoint — Mốc hoàn tất Phase 2 (`QA_PASS` R3 + `CTO_APPROVE`) · Chờ Owner UAT & Mở Phase 3 (`2026-12-02 09:42 +07:00`)

- **Chuỗi commit cục bộ (chưa `git push`):**
  - Phase 0: **`cac245bc4ee7754c15bfef2d38e3e5111e3b90bf`** (`18` tệp).
  - Phase 1A: **`07e53f9bd6cb174b2da68dbce50a04d9588c1364`** (`44` tệp).
  - Phase 1B: **`ed3e04a4624e238a6a2c7d8336b2b02570d869fe`** (`29` tệp, đã chốt cục bộ đầu phiên sau khi dừng cổng `4790` và kiểm `scan_secrets.mjs` `0/0`).
  - Phase 2: đang ở working tree **chưa commit** (chờ Owner UAT theo [`docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-2.md`](owner_review/2026-12-02-huong-dan-nghiem-thu-phase-2.md)).
- **Bằng chứng độc lập kép Revision R3 (`21/21` SHA-256 khớp, có Escalation Cap = 2 → CTO `RETURN_TO_FIX` → QA R3):**
  - **Independent QA R3 (`fa0d105a-07a3-4df4-b8ea-0eb27e247cc0`):** đóng trọn `F-01`, `F-02`, `F-03` (`12/12` tổ hợp chuyển trạng thái tuân thủ bị cấm trả `403 ERROR_COMPLIANCE_PROHIBITED`), ký **`QA_PASS`** — **`242/242`** test ngoại tuyến PASS (`0` fail/skip/cancel), `scan_javascript_rules.mjs`: `84` tệp · `0` blocker · `12` advisory · `610` nợ cũ `BR-026` (`0` nợ mới), `scan_secrets.mjs`: `301` tệp · `0/0`, `clean_room_smoke_test.mjs`: `ok: true` (`packageSha256: 5b7f75c322d9eb8a135c441305c2dbbce36909aa973fb55eaacfef2e016a4400`, `0` rò Playwright/`node_modules`).
  - **Independent CTO (`16e2f84c-b795-4b31-9cc7-d76dd78469f7`, model `pro`, chỉ đọc):** đọc xác minh trực tiếp 20/20 tệp production + bản vá `F-02` + WSL helpers + spikes, ký **`CTO_APPROVE` (`G1–G10` 10/10 PASS, `0` finding chặn)**; `ADV-P2-03` đã đóng ngay bằng chạy lại `build_architecture_graph.mjs` (`48` nodes, `115` edges, đồng bộ SHA-256 R3 `B0450E2E...`); `ADV-P2-01` & `ADV-P2-02` (`TIER_A`) đã ghi vào `docs/RISK_REGISTER.md` cho Phase 3.
- **Cập nhật Revision R4 sau UAT Owner (`OL-2026-12-02-A05` — `2026-12-02 10:38 +07:00`):**
  - Sửa lỗi dropdown `Orchestrator Model` hiển thị `"undefined"` (`workspace_view.js` + `provider_capability_discovery.mjs`), bổ sung badge `Ưu tiên #<số>` + ẩn `Fast 1.5x` cho `UNKNOWN` (`panels.js`), bổ sung assertion Playwright thật `renderedModelLabels` & `Ưu tiên #1 <-> #2`, và sửa đúng route `POST /api/approvals/cross-provider` + `?taskId=` trong hướng dẫn UAT.
  - **Independent QA R4 (`fa0d105a...`)** ký **`QA_PASS`** (`24/24` PASS, `21/21` SHA-256 khớp, Clean-Room `ok: true` `c3957042...`, `scan_javascript_rules` `84` tệp `0` blocker / `0` nợ mới `BR-026`, `scan_secrets` `302` tệp `0/0`) & **Independent CTO (`16e2f84c...`)** bảo lưu **`CTO_APPROVE`** trên Revision R4.
- **Tài sản bảo toàn 100% nguyên trạng:**
  - 4 tệp `X31–X33` của Owner (tuyệt đối giữ ngoài commit Phase 2): `AGENTS.md`, `.agents/rules/team-workflow.md`, `.agents/skills/agent-orchestrate/SKILL.md`, `docs/owner-log/2026-12.md`.
  - 2 tệp `X29-A`: `BRANCH_MANIFEST.json` (`852D0B7B...`) & `company-x29-a-researcher-policy.json` (`D8F7AC40...`).
- **Bài học kỹ thuật Phase 2 (KHÔNG LẶP LẠI):**
  1. `isSafeId` yêu cầu ký tự đầu là chữ/số (`^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$`) → sentinel Global Account Pool luôn là `'global-account-pool'` (cấm `'__global__'`).
  2. Chặn nâng quyền trạng thái tuân thủ (`updateProfile`) phải khóa bất biến 2 lớp: (a) cấm thoát khỏi `PROHIBITED`/`POLICY_BLOCKED` sang **bất kỳ** trạng thái nào khác (kể cả `UNKNOWN`/`EXPIRED`), và (b) cấm mọi trạng thái ngoài `ALLOWED`/`CONDITIONAL` nâng lên `ALLOWED`/`CONDITIONAL`; đồng thời `formatGlobalProfileView` phải fail-closed trên cả `EXPIRED`/`UNKNOWN`.
  3. Trên Windows hiện hành: `codex.exe 0.170.0` chưa mở `accountSession/list` (chạy Phương án B với `CODEX_HOME`/`app-server` cô lập riêng từng workspace), và `agy.exe 1.5.21 --app_data_dir` vẫn dùng chung đăng nhập Google máy chủ (bắt buộc cách ly WSL2, cấm fallback `agy.exe`).
  4. **Bài học UAT `OL-2026-12-02-A05` (đã chốt vào `.agents/rules/error-ledger.md`):** (a) Test Playwright cho mọi `<select>` bắt buộc kiểm cả `option.textContent` (cấm `undefined`/`null`/`NaN`/`[object Object]`), không chỉ kiểm `option.value`; (b) Mọi nút đổi thứ tự (`↑/↓`) phải có phản hồi trực quan ngay trên thẻ (`Ưu tiên #N`) và phải bấm thật trong Playwright; (c) 100% lệnh HTTP/CLI trong mọi tài liệu `docs/owner_review/*-huong-dan-nghiem-thu-*.md` phải được chạy kiểm chứng sống trên `createHarnessServer` cổng `0` trước khi gửi Owner, và luôn tách riêng hồ sơ cho ca phá hủy (`PROHIBITED`/xóa).
- **Bước tiếp theo sau khi Owner UAT Phase 2:**
  1. Ghi nhận kết quả UAT vào `docs/owner-log/2026-12.md`, dừng server UAT cổng `4790` nếu còn chạy, kiểm `scan_secrets.mjs` (`0/0`).
  2. Tạo **1 Git commit cục bộ riêng cho Phase 2** (chưa `git push`, loại trừ tuyệt đối 4 tệp `X31–X33`, bảo toàn `X29-A`).
  3. Mở **Phase 3 (`Hybrid UX, Delta SSE, Mobile UAT, xử lý ADV-P2-01/02 & dọn 100% 610 nợ cũ BR-026`)**.
