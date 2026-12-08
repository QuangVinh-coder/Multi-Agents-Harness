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

---

## 7. Context Checkpoint — Mốc bàn giao Chặng 3.0 (`STAGE_3.0_ACCEPTED`) → Chặng 3.1 Production (`2026-12-02 13:31 +07:00`)

- **Chuỗi commit cục bộ (chưa `git push`):**
  - Phase 0: **`cac245bc4ee7754c15bfef2d38e3e5111e3b90bf`** (`18` tệp).
  - Phase 1A: **`07e53f9bd6cb174b2da68dbce50a04d9588c1364`** (`44` tệp).
  - Phase 1B: **`ed3e04a4624e238a6a2c7d8336b2b02570d869fe`** (`29` tệp).
  - Phase 2: **`78653310935150d3d0753a0eb3e4c87fe7ddf5ae`** (`48` tệp, gồm cả luật tự học tự động `IDE-08`, chưa `git push`).
  - Chặng 3.0 (đang ở working tree chưa commit):
    - `docs/owner_review/2026-12-02-phase3-hybrid-ux-prototype.html` (`SHA-256: 9141A46C22552D3B812D896165A469D13E6C678E0685BA6E13DA2A385A7C67C5`)
    - `docs/research/2026-12-02-phase3-q3-frontend-comparison.md` (`SHA-256: 9D81A13EF36FE9635286E1B20FDF86C0FBAD12AC32362ED3E01F970F406ABAD4`)
    - Cập nhật hồ sơ chốt phiên: `docs/STATUS.md`, `docs/CONTEXT_CONTINUITY.md`, `.agents/rules/error-ledger.md`.
- **Tài sản bảo toàn 100% nguyên trạng:**
  - 4 tệp `X31–X33` của Owner (tuyệt đối KHÔNG gộp nhầm khi commit): `AGENTS.md`, `.agents/rules/team-workflow.md`, `.agents/skills/agent-orchestrate/SKILL.md`, `docs/owner-log/2026-12.md`. *(Lưu ý: Owner đã duyệt ở `OL-2026-12-02-A14` chỉ sửa đúng câu chữ §2 của `AGENTS.md` cho quyết định `React + TypeScript + Vite` build tĩnh trong khi bảo toàn mọi thay đổi `X31–X33` của Owner.)*
  - Hồ sơ nhánh `X29-A`: `BRANCH_MANIFEST.json` (`852D0B7B...`) & `company-x29-a-researcher-policy.json` (`D8F7AC40...`).
- **Toàn bộ quyết định đã khóa cho Phase 3 (`OL-2026-12-02-A10..A16` — KHÔNG hỏi lại):**
  1. **Công nghệ Frontend `Q3`:** **`React + TypeScript + Vite` build tĩnh** đặt tại `Tools/AgentHarness/frontend/` → xuất `dist/`, `package_windows.mjs` chỉ đóng gói `dist/` (Windows Portable production **`0 node_modules`**, **`0` bước build runtime**). Giữ nguyên backend Node.js 24 ESM, SQLite `v27` và toàn bộ kết quả Phase 0–2.
  2. **2 cổng bắt buộc trước tệp TSX production đầu tiên:**
     - Cập nhật đúng câu chữ `AGENTS.md` §2 (dev/build/test lockfile vs Portable `0 node_modules` / `0` build, bảo toàn `X31–X33`).
     - Mở rộng `Tools/AIControlPlane/scan_javascript_rules.mjs` quét `.ts`/`.tsx` + bổ sung `tsc --noEmit` bắt buộc + không lạm dụng `any`/ép kiểu + giữ runtime schema validation cho mọi payload API/SSE + đưa nợ `BR-026` (`610 → 0`) về `0` trước nghiệm thu Phase 3.
  3. **Giao diện đã chốt:** Phong cách **Soft Navy Charcoal** (`#141C27` nền tổng thể, `#171F2B` Chat, `#1B2634` Sidebar/Control Center, `#222F40` Card/Timeline, `#1E2B3A` Composer, `#151E2A` Input/Dropdown, `#203B40` vùng chọn, `#304052` viền, `#E3EAF2` tiêu đề, `#CDD7E3` nội dung, `#9EADC0` phụ, `#53C7B7` accent chính, `#142A2A` chữ trên nút accent, `#739CC6` focus/active, `#86C8A6`/`#D9B878`/`#E09393` trạng thái), giữ nguyên Light Mode; bố cục Desktop 3-vùng resize/collapse/fullscreen/nhớ `localStorage` + Mobile Bottom Nav 4 tab + Global Approval Banner toàn app; `Enter` gửi tin (`Shift+Enter`/`Ctrl+Enter` xuống dòng); `% còn lại` căn phải; `ACC-09` chỉ mở khi click (tuyệt đối không hover tự bung); **bổ sung nút Thu gọn / Mở rộng trên khối phản hồi của Orchestrator trong khung Chat (`OL-2026-12-02-A16`)**; tách rõ `Model/Effort đang thực thi` vs `Lượt tiếp theo` + Context Usage trung thực; 3 Adaptive Tracks (`Auto` mặc định, `Fast` không vượt cổng an toàn); Custom Roles Form ↔ JSON chung schema do cả Owner và Orchestrator quản lý theo Project (kế thừa chống lặp 10 tầng & trần 5 chiến lược).
  4. **Bảng phân bổ Agent/Model/Effort đã duyệt (`OL-2026-12-02-A11..A13`):**
     - **ORCHESTRATOR:** Antigravity — `gemini-4-neon` (`high`). *(Mốc hồi cửa sổ 5h Gemini là `13:53 +07:00`; giữ số lượt tối thiểu, đẩy script Git/test/scanner/Playwright chạy tất định.)*
     - **Codex (`C:\Users\Vinh\.codex` · Workspace `Ctuet` `BUSINESS / team` · Fast Mode `ON` `-c service_tier="fast"`, xếp hàng tuần tự 1 lượt/lần, dừng an toàn khi hết quota thường — không tự tiêu credits):**
       - Chặng 3.1 (Delta SSE + Nền React/TS/Vite + Hybrid UX Desktop Core + nút thu gọn phản hồi Orchestrator): Planner `gpt-6.2-astra medium` → Executor `gpt-6.2-sol high` → QA `gpt-6.2-astra medium` → CTO `gpt-6.2-astra high`.
       - Chặng 3.2 (Mobile Bottom Nav + Global Approval Banner + Remote Hardening + `RK-032` + `ADV-P2-01/02`): Executor `gpt-6.2-sol high` → QA `gpt-6.2-astra medium` → CTO `gpt-6.2-astra high`.
       - Chặng 3.3 (3 Adaptive Tracks + Custom Roles Form/JSON + Continuous Learning): Planner `gpt-6.2-astra medium` → Executor `gpt-6.2-sol high` → QA `gpt-6.2-astra medium` → CTO `gpt-6.2-astra high`.
       - Chặng 3.4 (Dọn 100% nợ cũ `BR-026` `610 → 0`): Executor `gpt-6.2-sol medium` → QA `gpt-6.2-sol high`.
       - Pilot Unity mẫu (cô lập): Executor `gpt-6.2-sol high` → QA `gpt-6.2-astra medium`.
       - Pilot Unity thực tế (dự án Unity thật của Owner — trình phạm vi xin duyệt trước khi ghi mã thật): Researcher `gpt-6.2-astra medium` → Planner `gpt-6.2-astra medium` → Executor `gpt-6.2-sol high` → QA `gpt-6.2-astra medium` → CTO `gpt-6.2-astra high`.
       - Final Release (Full Regression, Exploratory, Clean-Room Portable, Hướng dẫn UAT Desktop & Mobile): QA `gpt-6.2-astra high` → CTO `gpt-6.2-astra xhigh`.
- **Bài học kỹ thuật Chặng 3.0 (`IDE-08`, KHÔNG LẶP LẠI):**
  - **TUYỆT ĐỐI CẤM** để Codex tự khởi chạy `msedge.exe`, `chrome.exe`, `firefox.exe`, Playwright hay WSL bên trong Windows sandbox của Codex (sẽ gây lỗi `STATUS_BREAKPOINT 0x80000003` bật popup `msedge.exe - Application Error` trên màn hình Owner). Mọi prompt giao Codex đều phải ghi rõ chỉ chạy `node --check` / unit / DOM test, còn Playwright Microsoft Edge thật luôn do Orchestrator chạy ngoài sandbox.
  - Phải đọc lại đúng 9 tiêu chí Master Plan §2 (dòng 101–109) thay vì tự tóm tắt lại, và kiểm Delta SSE bằng cách xác minh nối tăng dần vào cùng 1 Text node (`appendData`).
- **Bước tiếp theo ngay khi mở phiên mới:** Triển khai tự chủ từ **Chặng 3.1** (bắt đầu bằng sửa câu chữ `AGENTS.md` §2 bảo toàn `X31–X33` + mở rộng `scan_javascript_rules.mjs` cho `.ts`/`.tsx` + `tsc --noEmit` → sau đó dựng `Tools/AgentHarness/frontend/` React+TS+Vite + Delta SSE backend/SQLite/frontend + Hybrid UX Desktop Core gồm nút thu gọn phản hồi Orchestrator → QA + CTO độc lập).

---

## 8. Context Checkpoint — Mốc tạm dừng an toàn quota Chặng 3.1 (`PAUSED_QUOTA_WAIT · 2026-12-02 14:58 +07:00`)

- **Lý do dừng đúng luật (`CPG-02` & `OL-2026-12-02-A11..A13`):** Cửa sổ 5h Codex (`C:\Users\Vinh\.codex` · `Ctuet` `BUSINESS / team` · Fast ON) đạt **`95%` đã dùng (`5%` còn lại)**, 7d `15%` đã dùng, `ordinaryUsageAllowed: true`, `spendControlReached: false` — dừng trước ngưỡng 100% để **tuyệt đối không tiêu paid credits**. Mốc hồi cửa sổ 5h Codex: **`2026-12-02 16:55:48 +07:00`** (`resetsAt: 1796205348`).
- **Đã hoàn tất & xác minh XANH 100% trên host (chưa commit — không tự `git push`):**
  1. **Cổng tiên quyết 1 (`AGENTS.md` §2):** Đã cập nhật đúng câu chữ phân tách `devDependencies` (lockfile dev/build/test) vs Portable production (`0 node_modules`, `0` bước build runtime), bảo toàn nguyên vẹn `X31–X33`.
  2. **Cổng tiên quyết 2 (`scan_javascript_rules.mjs` + `scan_typescript_declarations.mjs` + `tsc --noEmit`):** Dùng **`typescript@5.9.3`** (in-process `ts.createSourceFile`, đổi từ `7.0.2` bị named pipe `EPERM` trong sandbox Windows); `19/19` test scanner PASS, `tsc --noEmit` `0` lỗi, `vite build` `188ms`, `scan_javascript_rules.mjs` **`113` tệp · `0` blocker · `12` advisory · `610` nợ cũ `BR-026` (`0` mới)**, `scan_secrets.mjs` **`325` tệp · `0/0`**.
  3. **SQLite `v28` + Delta SSE (`S31-AC-03..05`):** Bảng `chat_message_deltas` + `chat_message_deltas.mjs` + `chat_stream_runner.mjs` + `orchestration_runtime.mjs` + `event_stream.mjs`; **`79/79` test PASS** (`6/6` Delta SSE `256` vs `512` chunk: tỷ lệ byte SSE **`1.996×`**, SQLite logic **`2.000×`**, WAL **`2.069×`**, `0` GET history theo chunk; `41/41` orchestration; `12/12` live chat; `17/17` UX; `3/3` Phase 1B SQLite/Portable).
  4. **React + TypeScript + Vite Hybrid UX Desktop Core + `frontend_distribution.mjs` + `package_windows.mjs` + `clean_room_smoke_test.mjs`:** Đã cài đầy đủ `Tools/AgentHarness/frontend/` (`dist/` build tĩnh, `0 node_modules` trong `Tools/AgentHarness/`), **`5/5`** desktop contracts PASS, **`4/4`** frontend distribution PASS, **Phase 1B Playwright (`2/2` PASS)**, **Phase 2 Playwright (`1/1` PASS)**, **`EC-MVC-06` / `Ca 20b.5` Portable / `Ca 21b` Diff & Rollback PASS**, bao gồm Soft Navy Charcoal + Light Mode, 3-vùng resize/collapse/fullscreen/F5, `running-model` metadata thật từ server, nút thu gọn phản hồi Orchestrator (`OL-2026-12-02-A16`), `% còn lại` căn phải, `ACC-09` click-only, reorder `#1/#2`.
- **Tài sản bảo toàn 100% SHA-256 nguyên trạng:**
  - `Tools/AIControlPlane/br026_legacy_baseline.json`: `6BF581DF8EE4B020F6E4D53144F08A0B476E7280D25673C47C9C61657B73709D`
  - `docs/owner_review/2026-12-02-phase3-hybrid-ux-prototype.html`: `9141A46C22552D3B812D896165A469D13E6C678E0685BA6E13DA2A385A7C67C5`
  - `docs/research/2026-12-02-phase3-q3-frontend-comparison.md`: `9D81A13EF36FE9635286E1B20FDF86C0FBAD12AC32362ED3E01F970F406ABAD4`
  - `X29-A`: `BRANCH_MANIFEST.json` (`852D0B7B...`) & `company-x29-a-researcher-policy.json` (`D8F7AC40...`).
- **Bài học kỹ thuật mới của Chặng 3.1 (`IDE-08`, KHÔNG LẶP LẠI):**
  1. `typescript@7.0.2` gọi compiler ngoài qua Windows named pipe (gây `EPERM` trong sandbox) — giữ khóa **`typescript@5.9.3`** cho in-process AST `ts.createSourceFile` + `tsc --noEmit`.
  2. Trên Node 24 Windows, `child.disconnect()` trong `clean_room_smoke_test.mjs` gây `Detected unsettled top-level await` (`exit 13`) — luôn dùng message IPC tường minh `{ type: 'shutdown' }` + `once(child, 'exit')` và tăng retry `removeTempDir` cho `EPERM` tạm thời của Windows.
  3. Giữ Bearer token trong bộ nhớ JS (không lưu `sessionStorage`) vừa an toàn hơn trước XSS vừa đảm bảo `page.reload({ waitUntil: 'networkidle' })` và `#login-form` tương thích 100% mà vẫn khôi phục đủ trạng thái server/layout sau đăng nhập lại.
- **Đúng 4 việc nhỏ để hoàn tất Chặng 3.1 sau khi hồi cửa sổ 5h (`16:55:48 +07:00`):**
  1. `clean_room_smoke_test.mjs:186`: tăng retry/delay trong `removeTempDir` để xử lý `EPERM` tạm thời của Windows khi xóa `cleanAppDir` sau khi Clean-Room E2E đã PASS.
  2. `Tools/AgentHarness/frontend/src/chat/chat_session.tsx`: hiển thị `<li>Không có tệp bị ảnh hưởng.</li>` khi `rewind.files.length === 0` để `<ul data-testid="rewind-file-list">` có chiều cao > 0 và `visible` trên Playwright (`test_phase3_desktop_playwright.mjs:342` source & portable).
  3. `Tools/AgentHarness/frontend/src/application/desktop_workspace.tsx`: sửa mở `nav-role-routing` ngay sau khi đóng `WorkspaceTools` để `[data-role="MAINTAINER"]` hiển thị đúng (`test_phase1a_playwright_and_cleanroom.mjs:190`).
  4. 5 assertion nhỏ còn lại trong `test_browser_interface.mjs`: `Ca 20b.2:726` (khóa composer sau xóa tài khoản), `Ca 20b.3:809` (quota 5h/7d live), `Ca 20b.4:981` (`fast=on` trên steering prefix), `Ca 20b.6:1219` (trailing space đường dẫn), `Ca 21b:1626` (CDP evaluate).
  5. Sau đó: Orchestrator chạy 100% Playwright Edge + Clean-Room → **QA độc lập (`gpt-6.2-astra medium`)** → **CTO độc lập (`gpt-6.2-astra high`)** → tiếp Chặng **3.2 → 3.3 → 3.4 (`BR-026 = 0`) → Pilot Unity mẫu → trình phạm vi xin cấp quyền Pilot Unity thực tế** + xuất Hướng dẫn nghiệm thu Markdown (`OL-2026-12-02-A01`).

---

## 9. Context Checkpoint — HOÀN TẤT CHẶNG 3.1 (`QA_PASS` R3 + `CTO_APPROVE` R3 · `READY_FOR_STAGE_3.2`, `2026-12-02 16:42 +07:00`)

- **Kết quả chính thức Chặng 3.1 (`Hybrid Desktop Core & Delta SSE` — Revision R3):**
  - **Plan:** [`docs/plans/2026-12-02-plan-phase3-stage-3-1-hybrid-desktop-and-delta-sse.md`](plans/2026-12-02-plan-phase3-stage-3-1-hybrid-desktop-and-delta-sse.md).
  - **Chữ ký độc lập kép trên đúng Revision R3 (`115/115` SHA-256 khớp manifest `0F62B19E0708016FC4D9063B8EBE7B3692B9F25CEB7F704586201117A949D3D9`):**
    - **QA độc lập R3 (`gpt-6.2-astra medium`, read-only):** [`docs/reviews/2026-12-02-stage-3-1-qa-r3.md`](reviews/2026-12-02-stage-3-1-qa-r3.md) ký **`QA_PASS`** (đóng trọn `F-01..F-04`, `F-06`, Vite `cacheDir`, 2 điểm AST; giữ `F-05` native click ở `UAT_PENDING · OWNER-ONLY`).
    - **CTO độc lập R3 (`gpt-6.2-astra high`, read-only):** [`docs/reviews/2026-12-02-stage-3-1-cto-review-r3.md`](reviews/2026-12-02-stage-3-1-cto-review-r3.md) ký **`CTO_APPROVE` (`G1–G10`: 10/10 PASS)**, xác minh độc lập `R3 backfill` + `R3 NULL fallback` + từ chối `6/6` payload hỏng cho `F-01` (`v27 -> v28`), cấp phép mở **Chặng 3.2**.
  - **Bằng chứng host R3:** **`266/266` ca ngoại tuyến PASS** (`253/253` trên 27 suite + `13/13` E2E offline, `0` fail/skip/cancel); Clean-Room Smoke & Playwright Microsoft Edge Portable chạy trên **CÙNG 1 gói** khóa cùng **`packageSha256: c6f7fa4c7c13c53f0747a471e1436d187870b41791a745bdb9d4ffaa3c1d13bc`** (`61 === 61` byte-identical, `Tools/AgentHarness/node_modules = false`); `tsc --noEmit` `0` lỗi; `vite build --configLoader native` `exit 0`; `scan_javascript_rules.mjs` `113` tệp · `0` blocker · `610` nợ cũ `BR-026` (`0` mới); `scan_secrets.mjs` `0/0`.
  - **Hướng dẫn nghiệm thu step-by-step Chặng 3.1 (`OL-2026-12-02-A01`):** [`docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-1.md`](owner_review/2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-1.md).
- **Lý do dừng trước Chặng 3.2 (`CPG-02` & `OL-2026-12-02-A11..A13`):** Tài khoản Codex hiện tại (`bito148pro@gmail.com` · `Ctuet` `BUSINESS`) vừa chạm **`100%` cửa sổ 5h / `ordinaryUsageAllowed: false`** ngay sau khi CTO R3 ký duyệt (`resetsAt: 20:06:40 +07:00`, **0 credits bị tiêu**; lưu ý tài khoản Codex đầu phiên `dqvinhktpm2311005` hồi cửa sổ 5h lúc **`16:55:48 +07:00`**).
- **Bài học kỹ thuật mới khóa thêm sau vòng QA/CTO Chặng 3.1 (`IDE-08`, KHÔNG LẶP LẠI):**
  1. Vite mặc định đặt `cacheDir` theo `root` (tạo thư mục thừa `Tools/AgentHarness/node_modules/.vite`) — luôn cấu hình `cacheDir` trỏ về root `node_modules/.vite` và chạy `vite build --configLoader native`.
  2. Clean-Room Smoke phải truyền `repoRoot` là một thư mục dự án tạm riêng (`cleanProjectDir`), KHÔNG truyền `cleanAppDir` (tránh ghi tệp vào thư mục gói Portable làm lệch `verifyManifest`), và dùng chung chính gói đã kiểm cho Playwright Edge Portable với cùng 1 `packageSha256`.
  3. Mọi cột metadata mới thêm vào bảng SQLite hiện hữu (`v27 -> v28`: `chat_runs.model/effort/provider`) đều phải vừa backfill an toàn trong migration vừa có fallback đọc từ JSON đã lưu (`chat_usage_waits.chat_input_json`) khi nâng cấp DB cũ.
  4. Mọi helper `fetch()` trong test khởi động lại server trên cùng cổng Windows Node 24 phải gửi `Connection: 'close'` để tránh pool undici tái sử dụng socket chết (`TypeError: fetch failed`).
- **Bước tiếp theo ngay khi có quota Codex thường (`ordinaryUsageAllowed: true`):**
  1. **Chặng 3.2** (Mobile Bottom Nav 4 tab + Global Approval Banner toàn app kể cả Mobile + sửa layout mobile & Copy LAN + Remote Hardening token hash/TTL/TLS + đóng `RK-032` TOCTOU `three_way_synchronization.mjs` + đóng `ADV-P2-01/02`): **Executor `gpt-6.2-sol high` → QA `gpt-6.2-astra medium` → CTO `gpt-6.2-astra high`** (kèm Playwright Edge Mobile viewport `390×844` + Desktop & Clean-Room trên host).
  2. **Chặng 3.3** (3 Adaptive Tracks `Auto`/`Fast`/`Standard`/`Full Company` + Custom Roles Form ↔ JSON chung schema + Continuous Learning): **Planner `gpt-6.2-astra medium` → Executor `gpt-6.2-sol high` → QA `gpt-6.2-astra medium` → CTO `gpt-6.2-astra high`**.
  3. **Chặng 3.4** (Dọn 100% `610` nợ cũ `BR-026` → `0` không vỡ tương thích): **Executor `gpt-6.2-sol medium` → QA `gpt-6.2-sol high`**.
  4. **Pilot Unity mẫu (cô lập):** **Executor `gpt-6.2-sol high` → QA `gpt-6.2-astra medium`**.
  5. **Dừng trình phạm vi xin cấp quyền Owner cho Pilot Unity thực tế** (dự án Unity thật của Owner), sau đó **Final Release** (Full Regression, Clean-Room Portable, Hướng dẫn UAT Desktop & Mobile đầy đủ theo `OL-2026-12-02-A01`).

---

## 10. Context Checkpoint — HOÀN TẤT CHẶNG 3.1 REVISION R5 (`Visual Parity 1:1 + 6 Sửa Chức Năng Thực` · `QA_PASS` R5 + `CTO_APPROVE` R5, `2026-12-02 18:35 +07:00`)

- **Bối cảnh (`OL-2026-12-02-A19..A22`):** Owner nghiệm thu sống bản R3 phát hiện giao diện Desktop thô khác xa prototype HTML, nút `Thêm tài khoản -> Codex` trả `503 ERROR_ACCOUNT_SIGN_IN_UNAVAILABLE` và `Antigravity` báo thiếu môi trường; Orchestrator chạy kiểm thử toàn luồng không mock trên `server.mjs` thực phát hiện thêm `Startup Doctor` báo `codex MISSING` & `git ERROR`, `AccountsAndUsage` ẩn `discoveredAccounts`, `RoleRoutingMatrix` mất cấu hình sau F5, và `404 /favicon.ico`.
- **Chữ ký độc lập kép trên Revision R5 (`116/116` SHA-256 khớp manifest `9491E4052F8A9F108D167B2D380F046C6382B50E14CF74D615397E70434B9ACD`):**
  - **QA R4 → R5:** [`docs/reviews/2026-12-02-stage-3-1-qa-r4.md`](reviews/2026-12-02-stage-3-1-qa-r4.md) (`QA_FAIL`: `R4-01..R4-04`, `F-04`) → sửa trọn vẹn → [`docs/reviews/2026-12-02-stage-3-1-qa-r5.md`](reviews/2026-12-02-stage-3-1-qa-r5.md) ký **`QA_PASS`** (đóng sạch `R4-01..R4-04` & `F-04`; giữ `F-05` native click ở `UAT_PENDING · OWNER-ONLY`).
  - **CTO R5 (`gpt-6.2-astra high`, read-only):** [`docs/reviews/2026-12-02-stage-3-1-cto-review-r5.md`](reviews/2026-12-02-stage-3-1-cto-review-r5.md) ký **`CTO_APPROVE` (`G1–G10`: 10/10 PASS)** sau khi mở soi trực tiếp 4 ảnh chụp Edge `1440×900` và kiểm độc lập SHA-256, `tsc --noEmit`, `node --check` 91 tệp, in-process JSCC & `scan_secrets.mjs` (`334` tệp `0/0`).
- **Bằng chứng host R5 (1 lần chạy liền mạch `exit 0`):** **`270/270` ca offline PASS** (`257/257` trên `27/27` suite + `13/13` offline E2E) + **`7/7` luồng strict không mock trên `server.mjs` thực PASS** (`0` console error, `0` page error, `0` HTTP fail) + Clean-Room/Edge Portable cùng `packageSha256: 9cbab869fdbf33733dbe551839ba980309d8196ea0daa918fba5067181a616bd` + `scan_javascript_rules.mjs` `114` tệp · `0` blocker · `609` nợ cũ `BR-026` (`0` mới).
- **Bài học kỹ thuật mới khóa thêm (`IDE-08`, KHÔNG LẶP LẠI):**
  1. Mọi chặng UI bắt buộc chụp ảnh thật bằng Microsoft Edge ngoài sandbox (`1440×900` & Mobile khi tới 3.2) và soi trực tiếp đối chiếu 1:1 với prototype HTML trước khi gửi QA/CTO hoặc Owner.
  2. Mọi chặng UI bắt buộc có kiểm thử strict không mock chạy trực tiếp tiến trình `node Tools/AgentHarness/src/server.mjs` thật (`assert` giá trị kỳ vọng + `exit 1` khi sai) theo `CE-09`.
  3. Trên Windows `agy.exe 1.5.22`, tệp `antigravity-oauth-token` là tệp tạm có thể bị CLI dọn khi không giữ daemon dù phiên Google trong Windows Credential Manager vẫn hợp lệ — xác thực native Antigravity phải kiểm thư mục không rỗng + xác minh thực qua `agy.exe models` (`LIVE` có model), không phụ thuộc cứng tên tệp tạm.
- **Bước tiếp theo ngay sau khi Owner xác nhận ảnh/UAT bản R5:** Triển khai tiếp **Chặng 3.2** (Mobile Bottom Nav 4 tab + Global Approval Banner toàn app + Remote Hardening + `RK-032` + `ADV-P2-01/02`) → **Chặng 3.3** → **Chặng 3.4 (`BR-026: 609 → 0`)** → **Pilot Unity mẫu** → trình phạm vi xin cấp quyền **Pilot Unity thực tế** → **Final Release**.

## 11. Context Checkpoint — CHẶNG 3.1 REVISION R7 (`OL-2026-12-02-A23` · Antigravity Live Usage + Cưỡng Chế Phase 1A Gate · `PAUSED_QUOTA_AND_CTO_RETURN_TO_FIX`, `2026-12-02 20:18 +07:00`)

- **Bối cảnh (`OL-2026-12-02-A23`):** Owner phát hiện `Antigravity Windows (agy.exe)` vẫn hiển thị `Chưa có số liệu live` trên giao diện UAT sống và yêu cầu làm Root Cause Analysis vì sao 6 lỗi Chặng 3.1 lọt qua Phase 1A (`CE-09` + `AC/Evidence Gate` + QA/CTO), siết Rules & Skills hiện hữu (không tạo hệ thống song song), nâng cấp cưỡng chế Phase 1A đa stack (Web, Unity EditMode/PlayMode/ClientBuild/DedicatedServer/Multiplayer, Desktop, CLI, Backend) và chứng minh bằng test hồi quy trước khi sang Chặng 3.2.
- **Kết quả đạt được & đã đóng qua QA R7 + CTO R7 (Manifest R7 `124/124` tệp `8C9883773954A4A7E046E359BF488576706FFEEB5E8DB4F51D315DF8837104A5`):**
  1. **Antigravity Live Usage (`CLOSED`, `G10 PASS`):** `usage_probes.mjs` chuyển sang `agy.exe usage --output-format json` với 5 biến môi trường vị trí Windows tối thiểu và chuẩn hóa bucket `100%` chưa chạm có `reset_time: "1970-01-01T00:00:00Z"` thành `resetAtUtc: null` (vẫn từ chối bucket `< 100%` có reset quá khứ). `orchestration_runtime.mjs` lưu và trả ngay snapshot usage + `quotaState: 'OK'` trong lần đọc đầu tiên sau đăng ký. Kiểm thực không mock (`audit_r7_strict_and_shots.mjs` `7/7` PASS, `0` lỗi) + ảnh `04_accounts_agy_live_usage_r7_1440.png` xác nhận thẻ chính + thanh bên trái hiện ngay **`5h: 74%`, `7d: 18%`** và `ACC-09` hiện **`QUOTA:OK`** không cần làm mới.
  2. **Siết 6 Rules & Skills hiện hữu (0 tệp trùng lặp):** `.agents/rules/codex-execution-contract.md`, `evidence-and-claims.md`, `review-scorecard.md`, `.agents/skills/agent-plan/SKILL.md`, `agent-qa-tester/SKILL.md`, `agent-review-scorecard/SKILL.md`.
  3. **Cưỡng chế Phase 1A Gate (`R6-02 CLOSED`, `R6-03 CLOSED`, `G4 PASS`):** `acceptance_evidence_gate.mjs` + CLI Direct-Mode `Tools/AIControlPlane/acceptance_evidence_gate.mjs --verify-artifacts` + System A (`company_merge.mjs`) & System B (`integration_receipt_bridge.mjs`) dùng chung một cổng lõi; đã chứng minh thật 3 ca RED (`Mock`, `R6-01 packet bypass`, `R6-03 tampered artifact`) bị chặn `exit 1` và ca GREEN khớp 7/7 byte log thật (`exit 0`, `verifiedArtifactsCount: 7`, giữ nguyên `3` mục `uatPendingItems`).
- **Phán quyết CTO R7 (`RETURN_TO_FIX` theo Chốt 3 `Escalation Cap = 2`) & Lý do tạm dừng an toàn (`CPG-02`):**
  - Hồ sơ: [`docs/reviews/2026-12-02-stage-3-1-qa-r6.md`](reviews/2026-12-02-stage-3-1-qa-r6.md) → [`qa-r7.md`](reviews/2026-12-02-stage-3-1-qa-r7.md) → [`cto-review-r7.md`](reviews/2026-12-02-stage-3-1-cto-review-r7.md).
  - **Đúng 1 bản vá nhỏ còn lại cho R8 (`R6-01`):** Trong `Tools/AgentHarness/src/core/acceptance_evidence_gate.mjs`, ở cấp gói (`resolvedPacket`) khi có trường `status` thì CHỈ chấp nhận `'PASS'` (từ chối `null`, `"FIX_VERIFIED"`, `"FULL_ACCEPTED"` ở cấp gói; giữ tương thích Phase 1A ở cấp dòng AC), và khi có mặt `downgradedToAdvisory` hoặc `waivedCriteria` (`Object.hasOwn` / `!== undefined`) bắt buộc phải là Array (từ chối `null`), kèm 4 ca hồi quy QA R7.
  - **Hồi quy host `G3`:** `296/298` PASS (`26/27` suites + `13/13` E2E offline); duy nhất `Ca 23.5` và `Ca 23.6–23.7` trong `test_foundation.mjs` thất bại `ERR_INSTANCE_NO_FREE_PORT` do server UAT live của Owner (`PID 12988`) đang giữ `127.0.0.1:4791`.
  - **Chốt hạn mức Codex:** Đo live lúc `20:18 +07:00` còn `5h: 3%` (`7d: 70%`, hồi `22:12:10 +07:00`) -> dừng an toàn tuyệt đối, không tiêu credits.
- **Trình tự nối phiên R8 ngắn (~5 phút) khi Codex `5h` hồi (hoặc đổi nick Codex) và Owner tắt/khởi động lại server UAT cổng `4791`:**
  1. Đo lại live quota (`probeCodexUsageLive`).
  2. Chạy Executor R8 (`gpt-6.2-sol high`) đóng nốt 4 ca biên `null`/`FIX_VERIFIED`/`FULL_ACCEPTED` của `R6-01` trong `acceptance_evidence_gate.mjs` + `test_phase1a_gate_research_preflight.mjs`.
  3. Chạy lại host evidence R8 (xác nhận `298/298` PASS khi cổng `4791` trống + manifest 124/124 + `--verify-artifacts` GREEN).
  4. Chạy QA R8 (`gpt-6.2-astra medium`) -> CTO R8 (`gpt-6.2-astra high`) chốt `QA_PASS` + `CTO_APPROVE`, rồi xin Owner xác nhận mở **Chặng 3.2**.

## 12. Context Checkpoint — HOÀN TẤT CHẶNG 3.1 REVISION R8 (`OL-2026-12-02-A23..A24` · `QA_PASS` R8 + `CTO_APPROVE` R8 `G1–G10` 10/10 PASS · `READY_FOR_STAGE_3.2`, `2026-12-02 20:49 +07:00`)

- **Kết quả chốt R8 trên đúng Manifest `9729BB9EF323B995FE4DB6AD32FAAA3E12285E53BF05DF636161FADE63AFE87A` (`124/124` tệp khớp đĩa, `6/6` tệp bảo vệ khớp baseline từng byte):**
  - Đóng trọn `R6-01` (cấp gói chỉ nhận `status === 'PASS'` khi có mặt, từ chối `null`/`FIX_VERIFIED`/`FULL_ACCEPTED`; `waivedCriteria`/`downgradedToAdvisory` khi có mặt bắt buộc là Array, từ chối `null`; giữ tương thích Phase 1A ở cấp dòng AC) cùng `R6-02`, `R6-03` và `Quota Antigravity`.
  - **Independent QA R8 (`gpt-6.2-astra medium`):** [`docs/reviews/2026-12-02-stage-3-1-qa-r8.md`](reviews/2026-12-02-stage-3-1-qa-r8.md) ký **`QA_PASS`**.
  - **Independent CTO R8 (`gpt-6.2-astra high`):** [`docs/reviews/2026-12-02-stage-3-1-cto-review-r8.md`](reviews/2026-12-02-stage-3-1-cto-review-r8.md) ký **`CTO_APPROVE` (`G1–G10`: 10/10 PASS)**.
  - **Bằng chứng host R8:** **`306/306`** offline PASS (`293/293` trên `27/27` suites gồm `test_foundation.mjs` `73/73` + `test_phase3_desktop_playwright.mjs` `2/2` trùng `packageSha256: 5767e07b52f7617b1b1c0ed4bcfa6d0fd8cc89fe252bfe072149c6a898cc81ae` với Clean-Room Portable + `13/13` offline E2E) + **`7/7`** real-server UI PASS (`agy5h: 68%`, `agy7d: 16%`, `ACC-09 QUOTA:OK`, sidebar đồng bộ tức thì) + **`5/5` RED / `1/1` GREEN** CLI `--verify-artifacts` (`verifiedArtifactsCount: 7`) + `scan_javascript_rules.mjs` `0` blocker / `0` mới `BR-026` + `scan_secrets.mjs` `0/0`.
  - **2 mục `UAT_PENDING · OWNER-ONLY`:** `F-05` chọn thư mục hộp thoại Windows native & hoàn tất OAuth trên trang bên thứ ba thật.
- **Bước tiếp theo ngay khi Owner xác nhận:** Triển khai **Chặng 3.2** (xem mục §13 bên dưới) → **Chặng 3.3** → **Chặng 3.4 (`BR-026: 609 → 0`)** → **Pilot Unity mẫu** → trình phạm vi xin cấp quyền **Pilot Unity thực tế** → **Final Release**.

---

## 13. Context Checkpoint — BÀN GIAO PHIÊN MỚI `STAGE_3.2_PLAN_DRAFTED` (`OL-2026-12-02-A25..A31`, `2026-12-02 21:57 +07:00`)

- **Nghiên cứu trọng tâm đã hoàn tất (HTTP `200` trực tiếp ngày `2026-12-02`):** [`docs/research/2026-12-02-antigravity-tos-faq-q6-pol04-x31-reassessment.md`](research/2026-12-02-antigravity-tos-faq-q6-pol04-x31-reassessment.md) — xác minh nguyên văn `antigravity.google/terms`, `antigravity.google/docs/faq`, `antigravity.google/docs/plans`, `policies.google.com/terms`, `one.google.com/terms-of-service`, `openai.com/policies/row-terms-of-use/` và đối chiếu đủ Plan M4 (`AC-M4-12`, `AC-M4-16`, `AC-M4-18`, `OL-2026-11-30-X06..X11`).
- **Quyết định Owner đã khóa (`OL-2026-12-02-A31` — KHÔNG HỎI LẠI):**
  1. **Bối cảnh sở hữu:** Toàn bộ dự án hiện tại là dự án cá nhân của Owner; toàn bộ tài khoản Antigravity (`Google AI Pro`) và Codex (`Business` + `Personal/Pro`) đều do chính Owner đăng ký và thanh toán hợp lệ.
  2. **Điều chỉnh `F-24` & Tách trục bảo mật vs tuân thủ quota:**
     - **Trục Bảo mật Dữ liệu (`F-24`):** Dự án **`STANDARD`** (mặc định dự án cá nhân) cho phép dùng hợp lệ các workspace `Business` và `Personal` chính chủ đã được Owner cấp quyền; dự án **`WORK_CONFIDENTIAL`** tiếp tục khóa cứng `BUSINESS`-only (`403 ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED`).
     - **Trục Tuân thủ Hạn mức Provider (`Quota Policy`):** Tách riêng từng hãng (`antigravity` vs `codex`, không gộp `ANY`). Đối với **auto-rotation dựa trên quota**, bắt buộc xác minh chính sách nhà cung cấp (`VERIFIED_COMPLIANT`) trước khi mở khóa — **tuyệt đối không xem `opt-in` hay `jitter` là bằng chứng tuân thủ**. Loại bỏ **Free** khỏi vòng xoay tự động. Giữ cứng `POL-02` (không rút OAuth token) và `POL-03` (WSL2 không fallback Windows `agy.exe`).
  3. **Chốt `C1-A`:** Gỡ luồng xoay khác hãng khi hết quota (`Antigravity ↔ Codex` failover, `AC-M4-16 = SUPERSEDED`; giữ nguyên bảng SQLite cũ không `DROP TABLE`), **nhưng giữ nguyên 100% khả năng phân vai và điều phối đa provider** (`RoleRoutingMatrix`, Orchestrator Gemini + Executor/QA/CTO Codex).
  4. **Chốt `A1`:** Quản lý nhiều tài khoản Antigravity (WSL2 distros + native Windows `agy.exe`) trực tiếp qua UI *Thêm tài khoản → Antigravity*, tự phát hiện distro WSL2 trên máy (`Harness-Antigravity-Test-A/B/C/X38-D` đã sẵn có), lưu nguyên tử `antigravity-wsl-profiles.json` trong `HARNESS_DATA_DIR` kèm **hot-reload**.
  5. **Watchdog tự chủ qua đêm:** Tận dụng `adaptive_usage_watchdog.mjs` (`Q5`) hiện có — không over-engineering — để tối đa hóa tự chủ qua đêm (phân bổ độc lập đa tài khoản + Checkpoint sạch + `WAIT_RESOURCE` + tự động đánh thức & chạy tiếp tại `resetAtUtc`).
- **Plan Chặng 3.2 đã soạn sẵn:** [`docs/plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md`](plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md) (`DRAFT · READY_FOR_GATE_7_AND_EXECUTION`, chia 2 Sub-wave `3.2A` → `3.2B`, chưa sửa mã nguồn hoặc compliance gate).
- **Trạng thái working tree & lưu ý vận hành cho phiên mới:**
  - Thay đổi Phase 3 (Chặng 3.0–3.1 R8 + tài liệu nghiên cứu & Plan Chặng 3.2) đang nằm ở working tree trên nền commit Phase 2 `78653310935150d3d0753a0eb3e4c87fe7ddf5ae` (**chưa `git commit`/`git push`**). Bảo toàn nguyên 4 tệp `X31–X33`, `X29-A`, `br026_legacy_baseline.json`, và prototype HTML Chặng 3.0.
  - Lưu ý nếu Owner còn mở server UAT cục bộ trên cổng `4791`, cần dọn/tạm tắt trước khi chạy `test_foundation.mjs` (`Ca 23.5–23.7`).
  - Luôn chạy `probeCodexUsageLive` kiểm `ordinaryUsageAllowed: true` trước mỗi lượt gọi Codex (`CPG-02`), cấm Codex mở `msedge.exe`/Chrome/Playwright/WSL trong sandbox Windows, và chạy bắt buộc `node Tools/AIControlPlane/acceptance_evidence_gate.mjs --verify-artifacts` trước khi báo xong Chặng 3.2.

---

## 14. Context Checkpoint — CHẶNG 3.2 REVISION R2 `HOST_100%_GREEN` · `PAUSED_QUOTA_WAIT` CHỜ `QA R2` + `CTO R2` (`2026-12-03 00:02 +07:00`)

- **Lý do tạm dừng đúng luật (`CPG-02` & `OL-2026-12-02-A11..A13`):** Cửa sổ 5h Codex (`C:\Users\Vinh\.codex` · `Ctuet` `BUSINESS`) còn **`1%`** (`7d: 69%`, `ordinaryUsageAllowed: true`, **0 credits bị tiêu**) ngay sau khi **Independent QA R1** hoàn tất. Mốc hồi cửa sổ 5h: **`2026-12-03 01:28:53 +07:00`** (`2026-12-02T18:28:53.000Z`).
- **Đã hoàn tất 100% triển khai & đóng trọn 5/5 finding QA R1 (`F-01..F-05`) trên Revision R2:**
  - **Hồ sơ truy vết:** Plan [`docs/plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md`](plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md) (`ACTIVE`), Gate 7 [`docs/reviews/2026-12-02-stage-3-2-gate7-researcher.md`](reviews/2026-12-02-stage-3-2-gate7-researcher.md), QA R1 [`docs/reviews/2026-12-02-stage-3-2-qa-r1.md`](reviews/2026-12-02-stage-3-2-qa-r1.md), Hướng dẫn UAT [`docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-2.md`](owner_review/2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-2.md).
  - **5 finding QA R1 đã đóng bằng mã + test hồi quy R2 (`Frozen Finding Set`):**
    1. **`F-01` (`instance_lock.mjs`):** `listenOnDynamicPort`, `validLock`, `publish`, `defaultProbeHealth` nhận diện `https.Server` (`EncryptedServer`), công bố & xác minh `https://127.0.0.1:<port>` + `/api/health` HTTPS (`3.2B F-01` test PASS).
    2. **`F-02` (`rollback_journal.mjs`):** Nhánh guarded (`m4-file-v1`) nhận diện sạch bước `CONFLICT_LATE_DRIFT` trước retire/publish và rollback trả `SKIPPED_OWNER_MODIFIED` không ném `ERR_GUARDED_ROLLBACK_RECOVERY_REQUIRED` (`3.2B F-02` replace & delete 2/2 PASS).
    3. **`F-03` (`test_phase3_mobile_and_approval_banner_playwright.mjs`):** Gắn 2 WSL2 binding khác digest qua UI modal → xác nhận xuất hiện ngay ở Accounts, Sidebar & Composer → F5 đăng nhập lại vẫn giữ nguyên → gỡ 1 binding cập nhật UI tức thì (`source` & `portable` PASS).
    4. **`F-04` (`test_phase3_mobile_and_approval_banner_playwright.mjs` + real-server audit):** Lưu cấu hình `RoleRoutingMatrix` đa provider (`ORCHESTRATOR=antigravity/gemini-4-neon`, `EXECUTOR=codex/gpt-6.2-sol`, `CTO=codex/gpt-6.2-astra`) → F5 đăng nhập lại → xác nhận đúng từng nhà cung cấp & model.
    5. **`F-05` (`docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-2.md`):** Đã xuất và gắn vào `docs/owner_review/README.md`, giữ trung thực 3 mục `UAT_PENDING · OWNER-ONLY` (OAuth WSL2 distro mới, điện thoại thật 4G+Tailscale, hộp thoại Windows native `F-05`).
- **Bằng chứng Host R2 (`100%` XANH, `exit 0`):**
  - **`328/328` offline PASS (`0` fail, `0` skip):** **`315/315`** trên **`29/29`** suite + **`13/13`** E2E offline.
  - **Clean-Room Portable + Desktop Edge Portable + Mobile Edge Portable** khóa chung cùng **`packageSha256: 87b51c1256aea8d67e8aa6ab023356095e6a38424a9494d2703acbe68562e982`**, `Tools/AgentHarness/node_modules = false`.
  - **`8/8` Strict Unmocked Real-Server Audit PASS (`0` console/page/HTTP error)**.
  - **Phase 1A CLI `--verify-artifacts`:** GREEN `exit 0` (`9/9` ACs, `verifiedArtifactsCount: 9`) + 3× RED (`tampered`, `mock`, `bypass`) bị chặn `exit 1`.
  - **Scanners & Bảo vệ:** `tsc --noEmit` `exit 0`, `vite build` `exit 0`, `scan_javascript_rules.mjs`: `116` tệp · `0` blocker · `12` advisory · `608` nợ cũ `BR-026` (`0` mới), `scan_secrets.mjs`: `0/0`, **7/7 tệp bảo vệ khớp từng byte**.
  - **Thư mục bằng chứng R2 hiện có:** `C:\Users\Vinh\.gemini\antigravity\brain\61a798f5-522b-40ff-8f1f-d6aa78ff86e9\scratch\stage32_r2_evidence\` (chứa raw logs, 14 ảnh PNG `390×844` & `1440×900`, criteria, GREEN & 3× RED packets, manifest R2).
- **Bài học kỹ thuật mới khóa vào `.agents/rules/error-ledger.md` (`IDE-08`):**
  1. Wrapper bọc Codex dưới `watchdog_runner.mjs` bắt buộc phát heartbeat định kỳ ra `stdout` khi tiến trình con ghi dữ liệu (tránh bị `STALLED_MID_TASK` cắt nhầm phiên đang làm việc tốt).
  2. Không dùng Playwright `.check()`/`.uncheck()` trên controlled React checkbox cập nhật bất đồng bộ theo API (`remote-web-access`); luôn dùng `.click()` + chờ phản hồi HTTP / `expect(...).toBeChecked()`.
- **Trình tự nối phiên (~5 phút) khi Codex `5h` hồi (sau `01:28:53 +07:00`) hoặc Owner đổi tài khoản Codex:**
  1. Đo `probeCodexUsageLive` xác nhận `ordinaryUsageAllowed: true` & `5h >= 15%`.
  2. Chạy lại tính Manifest R2 khớp đĩa (do vừa cập nhật `STATUS.md`/`CONTEXT_CONTINUITY.md`/`RISK_REGISTER.md`/`error-ledger.md`) và chạy `acceptance_evidence_gate.mjs --verify-artifacts` GREEN (`exit 0`).
  3. Chạy **Independent QA R2 (`gpt-6.2-astra medium`, Fast ON, read-only)** đối chiếu Frozen Finding Set `F-01..F-05` ký **`QA_PASS`** (`docs/reviews/2026-12-02-stage-3-2-qa-r2.md`).
  4. Chạy **Independent CTO R2 (`gpt-6.2-astra high`, Fast ON, read-only)** chấm `G1–G10`, mở soi PNG Desktop + Mobile, ký **`CTO_APPROVE`** (`docs/reviews/2026-12-02-stage-3-2-cto-review-r2.md`).
  5. Cập nhật `STATUS.md` sang `STAGE_3.2_R2_CTO_APPROVED` và dừng trình Owner nghiệm thu theo [`docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-2.md`](owner_review/2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-2.md).

---

## 15. Context Checkpoint — CHẶNG 3.2 REVISION R4 (`Đóng AC-3.2-01 WSL2 Thật + G8 Đồng Bộ Hồ Sơ` — `2026-12-03 00:35 +07:00`)

- **Kết quả QA R2 & Phân xử CTO R3 (`OL-2026-12-03-A01`):**
  - [`docs/reviews/2026-12-02-stage-3-2-qa-r2.md`](reviews/2026-12-02-stage-3-2-qa-r2.md): đóng `F-01`, `F-02`, `F-04` (7/9 AC PASS), còn `F-03` assertion Sidebar+Composer & `F-05` `HARNESS_OPEN_BROWSER=0` + lock URL.
  - [`docs/reviews/2026-12-03-stage-3-2-cto-review-r3.md`](reviews/2026-12-03-stage-3-2-cto-review-r3.md): xác nhận đóng trọn **5/5 finding QA (`F-01..F-05`)**, **8/9 AC PASS**, nhưng trả lại (`RETURN_TO_FIX`) đúng 3 điểm: (1) bổ sung bằng chứng Host `REAL_RUNTIME` liên kết thật 2 distro WSL2 cho `AC-3.2-01` (`G5`/`G10`), (2) đồng bộ hồ sơ `docs/plans/README.md`/`STATUS.md`/`CONTEXT_CONTINUITY.md` (`G8`), và (3) để QA S4 ký đúng SHA ứng viên cuối (`G1`).
- **Phát hiện thực nghiệm quý giá trên WSL2 thật và cách khóa ở Revision R4:**
  - Khi chạy `probeAntigravityWindowsSubsystemDistributionIdentity` thật trên `Harness-Antigravity-Test-A` và `Harness-Antigravity-Test-B` (`harness-pilot`), `agy 1.5.20` trên WSL2 lưu `~/.config/antigravity/credential-user-scope` + `~/.gemini/antigravity-cli/antigravity-oauth-token` (không tạo `verified-account.json`), và cold-start distro đang `Stopped` cần > `5_000ms`.
  - Đã cập nhật `Tools/AgentHarness/scripts/wsl/harness_wsl_identity_probe.py` (đọc `credential-user-scope` khi tồn tại `antigravity-oauth-token` khác rỗng, tuyệt đối không đọc nội dung token), nâng trần timeout riêng của identity probe lên `15_000ms` trong `antigravity_windows_subsystem_transport.mjs`, và guard `onSpawn` trong `orchestration_runtime.mjs` để không làm lỗi `broker.renewLease` khi tiến trình `wsl.exe` ngắn trên Windows thoát trước lúc `Get-Process` trả `startTimeMs` (giữ nguyên claim `PROBING` fail-closed) + thêm ca unit test hồi quy + đồng bộ hồ sơ (`docs/plans/README.md`, `STATUS.md`, `CONTEXT_CONTINUITY.md`, `error-ledger.md`).
- **Hoàn tất Revision R8 (`2026-12-03 02:05 +07:00`, `STAGE_3.2_R8_CTO_APPROVED · READY_FOR_OWNER_UAT`):**
  - **Chữ ký độc lập kép trên đúng Revision R8 (`133/133` tệp, `candidateManifestSha256: 196145DBCB0326538134DA2227AE763C33D765DEC16897B640F6EEC1FDBDB728`, `sharedPackageSha256: 22d494800cbe15ff959a67d0ce4723494f268c246a8200f0c3e9658fa48da564`, `7/7` tệp bảo toàn khớp byte):**
    - [`docs/reviews/2026-12-03-stage-3-2-qa-r8.md`](reviews/2026-12-03-stage-3-2-qa-r8.md) — **`QA_PASS`** (`9/9 AC`, đóng trọn `8/8` finding).
    - [`docs/reviews/2026-12-03-stage-3-2-cto-review-r8.md`](reviews/2026-12-03-stage-3-2-cto-review-r8.md) — **`CTO_APPROVE`** (**`G1–G10`: 10/10 PASS**).
  - **Kết quả Host R8:** `329/329` offline PASS (`29/29` suite `316/316` + `13/13` E2E offline), `14/14` strict unmocked real-server audit PASS (gồm 2 distro WSL2 thật `Test-A`/`Test-B` qua F5 + full server restart + gỡ Beta + chặn `Test-C` `409` + Linux `POL-02` `os.read == 0` trên cả 3 đường + `chmod 000`), `0` `__pycache__`/`.pyc`, `0` JSCC blocker (`0` nợ mới `BR-026`), `0/0` secrets, `--verify-artifacts` GREEN `exit 0` & 3× RED `exit 1`.
  - **Trạng thái bàn giao:** Dừng chờ Owner nghiệm thu theo [`docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-2.md`](owner_review/2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-2.md) (giữ trung thực 3 mục `UAT_PENDING · OWNER-ONLY`), chưa `git commit`/`git push`; sau khi Owner nghiệm thu mới mở **Chặng 3.3 → Chặng 3.4 (`BR-026: 608 → 0`) → Pilot Unity mẫu → xin cấp quyền Pilot Unity thực tế**.

---

## 16. Context Checkpoint — CẢI TỔ QUẢN TRỊ AGENT & MODEL ĐỘNG (`PAUSED_HANDOFF · SAFE_TO_RESTART` — `2026-12-04 01:08 +07:00`, `OL-2026-12-04-A01`)

- **Lý do tạm dừng:** Owner yêu cầu `PAUSED_HANDOFF` an toàn để khởi động lại Windows do máy lag (`OL-2026-12-04-A01`). Toàn bộ tiến trình nền (`task-3194`), worker WSL2/Codex/Node đã dừng sạch; `0` `.lock`, `0` giao dịch `company-integrate` dở dang (`incompleteIntent: false`), `0` `.db-wal`/`.db-shm`, `4/4` tệp khóa SHA-256 nguyên vẹn; chưa `git commit`/`git push`.
- **Plan & Handoff đang hoạt động:** [`docs/plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md`](plans/2026-12-03-plan-harness-engineering-governance-and-dynamic-models.md) (`ACTIVE · GATE_7_PASS`) và [`docs/handoff/2026-12-03-harness-engineering-governance-and-dynamic-models.md`](handoff/2026-12-03-harness-engineering-governance-and-dynamic-models.md).
- **Đã tích hợp hoàn tất lên cây chính (`INTEGRATED`):**
  1. `reform-w0-bootstrap` (`ea31cc42...`) — Hợp đồng tích hợp `v1`, `model-policy.json`, `model_policy.mjs`, `gemini_turn.mjs` nền tảng.
  2. `reform-w1-lane1b` (`9f70399a...`, `13` tệp) — SQLite `v30`, 2-phase crash-consistent JSON↔SQLite ledger, 5 `evidenceClass`, `reliability_analytics.mjs`, `WAIT_DEPENDENCY` + `lane_resume_intents`, `assignment_grant.mjs`, `company_merge.mjs`.
  3. `reform-w1-reviewer-reassign` R16 (`42075eab...`, `company_merge.mjs`) — quy chế độc lập reviewer theo hãng/model (`OL-2026-12-03-A14`), `QA_PASS` + `CTO_APPROVE` (`10/10`).
  4. `reform-w0-gemini-turn-fix2` R5 (`1f68b8db...`, `gemini_turn.mjs`) — cô lập kernel VFS mount namespace `/tmp` + `$HOME` theo từng lượt cùng UID Linux, `QA_PASS` (`01a23cb8...`) + `CTO_APPROVE` (`01a23cc2...`, `10/10`).
- **3 nhánh ảo Wave 1 đang bảo toàn nguyên trạng (`OPEN`, chưa niêm phong `H1-MAINT`):**
  1. `reform-w1-lane1a` (`R2 = b4270060...`): Đã có `BUSINESS_SPECIFICATION.md` (36 nguồn, 36 REQ) + `build_architecture_graph.mjs` (592 dòng, `GRAPH-01..05` PASS, `0` new `BR-026`). Đã ghi đủ 2 lượt `QA_FAIL` ([`qa-s4-r1.md`](reviews/2026-12-03-reform-w1-lane1a-qa-s4-r1.md) & [`qa-s4-r2.md`](reviews/2026-12-03-reform-w1-lane1a-qa-s4-r2.md), `F-03` đã đóng, còn 3 ca biên `F-01`, `F-02`, `F-04`) -> `consecutiveQaFails = 2`, `escalationLocked = true` (`w1-1a-s3 = 4/4`, `w1-1a-s4-codex = 2/4`, `w1-1a-s5 = 0/4`), Remediation Ledger đã ghi `W1-1A-QA-R1-F01-F04` (`strategy-1-4cd56bf0: QA_FAIL`).
  2. `reform-w1-lane1c`: `w1-1c-s3 = 2/4`, chưa harvest, chưa vào QA.
  3. `reform-w1-lane1d`: `w1-1d-s3 = 0/4`, khởi tạo sạch, chưa chạy.
- **Bài học kỹ thuật vừa phát hiện (`IDE-08`, cần giữ khi nối phiên):**
  - `assignment_grant.mjs:87` gọi `createRequire("./gemini_turn.mjs")` đồng bộ nên khi chạy `gemini_turn.mjs` trực tiếp làm CLI entry point với grant có `businessGraphSha256` sẽ vướng `ERR_REQUIRE_CYCLE_MODULE` trên Node.js 24 (`FP-NODE24-REQUIRE-ESM-SYNC-ENTRYPOINT-CYCLE`) — dùng `import { runGeminiTurn }` bất đồng bộ hoặc phá chu trình export trong Wave 2.
  - Trong `Promise.all`, hàm `runCodexQaOnly` không được `throw` ngay khi `QA_FAIL` để tránh cắt ngang lượt Gemini đang chạy song song; và mọi ghi lên `ROOT` (`docs/reviews/*`, `STATUS.md`) phải đợi xong lượt `gemini_turn.mjs` đang bay (`captureWorkspaceFingerprint(ROOT)`).
- **Nhiệm vụ tiếp tục chính xác ngay sau khi khởi động lại Windows:**
  1. Đo lại live usage `G-Ultra` và `Codex Business` (`>= 20%`).
  2. Chuyển **`reform-w1-lane1a` (`b4270060...`)** lên **Domain CTO S5 (`wave1_gemini_1a`, `codex:gpt-6.2-sol-xhigh-cto`)** phân xử `Escalation Cap = 2` (`company-arbitrate RETURN_TO_FIX` cho 3 ca biên `F-01` `acIds:[null]`, `F-02` `OL-2026-12-01-A01`, `F-04` `gate7AuditRef: AGENTS.md`) -> ghi `company-rca` -> sửa R3 -> `QA R3` -> `CTO Approve` -> `company-integrate`.
  3. Chạy hoàn tất **`reform-w1-lane1c`** -> **`reform-w1-lane1d`** (song song hóa chỉ đọc `QA S4` với lượt Gemini kế tiếp) -> `company-integrate` -> **`H1-MAINT`** (sinh 4 đồ thị + niêm phong `h1_governance_sealed.json`) -> **`Wave 2 (Lane 2A ∥ Lane 2B) + H2-MAINT`** -> **`Wave 3 (3A Host + k=3 Live LLM + 3B/3C Cross-Provider QA/CTO + Hướng dẫn UAT + Báo cáo Đồ án 4 Unity)`**.


---

## 17. Context Checkpoint — `PAUSED_QUOTA_WAIT` (`CODEX_CREDITS_DEPLETED` · `2026-12-04 03:57 +07:00`, `OL-2026-12-04-A02`)

- **Lý do tạm dừng đúng luật (`CPG-02` & `OL-2026-12-04-A02`):** `Codex Business` (`C:\Users\Vinh\.codex` · Workspace `Ctuet` · `planType: team`) chạm **`5h = 0%`** (`ordinaryUsageAllowed: false`, `quotaState: CREDITS_EXHAUSTED`, `rateLimitReachedType: workspace_member_credits_depleted`), mốc hồi **`2026-12-04 06:25:16 +07:00`** (`7d` còn **`71%`**). Tuyệt đối không dùng Gemini Ultra chạy thay việc Codex để bảo toàn **`G-Ultra 7d = 40.31%`** cho **Đồ án 4 Unity Dedicated Server** (hạn Chủ nhật `06/12/2026`).
- **Tiến độ đã chốt sạch và lưu bền vững trước khi tạm dừng (`0` tiến trình nền/WSL2/Codex, `0` `.lock`, `4/4` tệp khóa SHA-256 nguyên vẹn):**
  1. **`reform-w1-lane1a` (`R6 = 821aa382d7f506509a7e91479412bcfc0da95d1833a7debe3cd8717fbac94f0f`):** Đã hoàn tất phân xử CTO R5 (`01a23d9c-7bf0-7d71-8a13-3358883351c9`, `RETURN_TO_FIX` + `company-rca` + Strategy #5 + unlock) -> sửa R6 (`conversationId: 3093baeb-ec15-4791-8233-76238b536c5e`, `build_architecture_graph.mjs` **`599` dòng `< 600`**, `VERIFY_W1_1A_R5_ALL_PASSED` đóng trọn 3 ca R5 `fenced code block`, `and never open`, `finalSha256` bắt buộc 64-hex; `test_phase2_architecture_graph.mjs` PASS; `0` JSCC blocker) -> sẵn sàng `QA S4 R6` (grant `grant-reform-w1-lane1a-1fb8e223da42`, reviewer đã rebind).
  2. **`reform-w1-lane1d` (`R2 = c7bcfaa7368f5e011dd637c06ec396214304c92f98d2e5f6219228ee358186ab`):** Đã hoàn tất sửa `F-01..F-04` (`conversationId: af5cab4e-90e3-4696-a443-5a65ed6f1ab3`, `tsc --noEmit` `exit 0`, `vite build` `exit 0`, 8/8 tệp `< 800` dòng, `0` `any`, `0` new `BR-026`) -> sẵn sàng `QA S4 R2` (QA R2 trước đó chỉ bị ngắt do Codex hết 5h credits, không phát hiện lỗi).
  3. **`reform-w1-lane1c` (`R2 = 2485e6bb7e9cd81838d4bfabb528428399e88ed369929589c0b5787996ffad7b`):** Đã hoàn tất `QA S4 R2` (`01a23d9c-7bf0-74f0-a207-fabd98f019e6`), lưu [`docs/reviews/2026-12-04-reform-w1-lane1c-qa-s4-r2.md`](reviews/2026-12-04-reform-w1-lane1c-qa-s4-r2.md) và ghi `company-qa FAIL` (`F-02`, `F-05` CLOSED; còn `F-01`, `F-03`, `F-04`, `F-06`, `F-07` -> **`Escalation Cap = 2`**, chờ `Domain CTO S5` phân xử `RETURN_TO_FIX` + 1 vòng R3 cuối).
- **Bài học kỹ thuật mới khóa (`IDE-08`):** Mọi điều phối chạy song song 2 hãng (`Gemini` ∥ `Codex`) bắt buộc dùng `Promise.allSettled` (không dùng `Promise.all` ném lỗi thẳng khi 1 hãng chạm `exit 3 PAUSED_QUOTA`) để không làm ngắt ngang lượt đang chạy ở hãng còn lại.
- **Bước nối tiếp ngay khi Owner đổi nick Codex hoặc sau `06:25:16 +07:00`:** Đo `probeCodexUsageLive` -> chạy song song `QA 1A R6` ∥ `QA 1D R2` ∥ `CTO Arbitrate 1C R2` -> `1C R3` + `QA 1C R3` -> `CTO S5` + `company-integrate` theo thứ tự `1C -> 1D -> 1A` -> niêm phong `H1-MAINT` -> `Wave 2 (2A ∥ 2B)` 100% trên `Codex GPT-6.2 Sol XHigh` -> `H2-MAINT` -> `Wave 3 (3A + k=3 Live LLM + 3B/3C Cross-Provider)` -> Hướng dẫn UAT & Báo cáo Đồ án 4 Unity.

---

## 18. Context Checkpoint — `PAUSED_QUOTA_WAIT · WAVE_2_CODEX_CREDITS_DEPLETED` (`2026-12-04 09:29 +07:00`, `OL-2026-12-04-A04`/`A05`)

- **Thành tựu lớn đã hoàn tất & NIÊM PHONG VĨNH VIỄN (`H1-MAINT` DONE):**
  - Toàn bộ **7/7 vé Pre-H1** đã `QA_PASS` + `CTO_APPROVE` (`10/10`) + **`INTEGRATED`** lên cây chính: `reform-w0-bootstrap`, `reform-w1-lane1b`, `reform-w1-reviewer-reassign` R16, `reform-w0-gemini-turn-fix2` R5, **`reform-w1-lane1d` R3 (`bb9b83d7...`)**, **`reform-w1-lane1c` R4 (`7c1ec516...`, kèm log CLI thật `7df835f4...`)**, và **`reform-w1-lane1a` R8 (`3ef26f25...`, unified CommonMark fence + `json plan-coverage` single-pass state machine + raw 64-hex `finalSha256`, `598` dòng `< 600`, chứng minh RED trên R7 -> GREEN trên R8)**.
  - **`H1-MAINT` đã đóng niêm phong vĩnh viễn (`08:42 +07:00`):** Sinh & kiểm đủ 4 đồ thị (`75` code nodes, `207` edges, `36` businessNodes, `businessGraphSha256: ae06a6d4d47bd71ac3e802d896d91f06f1985fe66e9765eb670a4e927bd17533`, `0` drift), ghi `agents/branches/.control/h1_governance_sealed.json` (`ERR_BOOTSTRAP_PERMANENTLY_SEALED = true`), Plan `2026-12-03` đạt `--verify-plan` `29/29` REQ.
- **Tiến độ Wave 2 (100% `CODEX-FIRST`, Post-H1 `bootstrapRequested: false`):**
  1. **`reform-w2-lane2b` (`R2 = ae61171791a7afd8a7a0e4b6513c7684e457c4188eadab8d8e8fff98e4c9fede`, 25 tệp):** **HOST VERIFY PASS 100%** (log SHA `fa8d6bf7...`, 3 suite mới `325/590/465` dòng `< 600`, kèm 4 bài học Generalized Learning gồm `FP-PARTIAL-FIX-BYPASSING-STATE-MACHINE` theo `OL-2026-12-04-A05`, `0` JSCC blocker, `0` new `BR-026`, `0/0` secrets). Grant `grant-reform-w2-lane2b-69cae10be3ae` (`w2-2b-s3: 3/6`, `w2-2b-s4: 1/6`, `w2-2b-s5: 0/6`). **Chỉ chờ `QA-2B-R1` (Codex Astra High).**
  2. **`reform-w2-lane2a` (`R1 = 98ac6221651b8bfbc1513787997796bacd6c27b488e09986b1a9958d31da37ae`, 9 tệp):** Đã hoàn tất `QA-2A-R1` (`01a23ed6...`, [`docs/reviews/2026-12-04-reform-w2-lane2a-qa-s4-r1.md`](reviews/2026-12-04-reform-w2-lane2a-qa-s4-r1.md)) trả 6 finding rõ ràng (`F-01..F-06`) và đã đăng ký **Strategy #1 (`1/5`: `strategy-1-f482d262`)**. Grant `grant-reform-w2-lane2a-cded1de2e527` (`w2-2a-s3: 3/6`, `w2-2a-s4: 1/6`, `w2-2a-s5: 0/6`, `qaFails: 1`). **Sẵn sàng chạy `W2-2A-R2` đóng `F-01..F-06` -> Host verify -> `QA-2A-R2`.**
- **Lý do dừng đúng luật (`CPG-02` & `OL-2026-12-04-A02`/`A04`):**
  - Tài khoản Codex hiện hành (`C:\Users\Vinh\.codex`, `planType: team`) chạm **`5h = 0%`** (`usedPercent: 100%`, `rateLimitReachedType: workspace_owner_credits_depleted`, mốc hồi **`2026-12-04 13:18:27 +07:00`**; `7d` còn **`71%`**). Trên đĩa không còn profile Codex dự phòng nào khác (`%LOCALAPPDATA%\AH\profiles` rỗng).
  - Bảo toàn **`Gemini Ultra` (`7d = 38.47%`)** cho **Đồ án 4 Unity Dedicated Server** và cross-provider **Domain CTO S5** (`2A`, `2B`, `3C-1`), không lấy `G-Ultra` hay `G-Pro-A` (`7d = 11.72%`, sát sàn 10%) chạy thay coding/QA Codex.
  - Đã kiểm tra sạch: `0` tiến trình nền, `4/4` tệp khóa SHA-256 khớp byte, `scan_secrets.mjs` `0/0` (`439` tệp), chưa `git commit`/`git push`.
- **Bước nối tiếp NGAY KHI Owner đổi tài khoản Codex hoặc sau `13:18:27 +07:00`:**
  1. Chạy song song **`W2-2A-R2`** (Codex Sol XHigh đóng `F-01..F-06`) ∥ **`QA-2B-R1`** (Codex Astra High kiểm `ae611717...`) -> Host verify `2A R2` -> **`QA-2A-R2`** (`QA_PASS` cả `2A` & `2B`).
  2. Đồng bộ `STATUS.md` & `handoff` -> chạy Cross-Provider **Domain CTO S5 (`Gemini 4 Neon XHigh`)** + `company-integrate` cả `2A` & `2B` -> chạy **`H2-MAINT`** (4 đồ thị `0` drift + `tsc`/`vite`/JSCC/secrets + khóa `candidateRevision`).
  3. Chạy **`Wave 3A`** (32 suites + `reliability_analytics --discover-unknown-patterns` + 9 lượt Live LLM `k=3` trên Codex + Real Server Unmocked + Playwright Edge Desktop/Mobile + Clean-Room Portable + `acceptance_evidence_gate --verify-artifacts` 16 ACs) -> **`3C-2` (Codex CTO)** & **`3C-1` (Gemini CTO)** -> Hướng dẫn UAT + Báo cáo sẵn sàng Đồ án 4 Unity + Hướng dẫn tích hợp Rules/Skills.

---

## 19. Context Checkpoint — HOÀN TẤT ĐỢT CẢI TỔ `WAVE 0 → WAVE 3` · `READY_FOR_OWNER_UAT` (`2026-12-04 13:48 +07:00`, `OL-2026-12-04-A06..A08`)

- **FINAL Frozen `candidateRevision`:** **`b778ee54d9614fc8a92d4e28631758918de8b10a5ff71a624bebd566c2bd8dec`** (`193` tệp · `businessGraphSha256: 0aff858c1325f6cb0fb5f1a727fecd6b9a5305b514a1cba2aad4a7d7f8c629d9`). Chưa `git commit`/`git push`; bảo toàn nguyên byte `4/4` tệp bất biến và dữ liệu `%LOCALAPPDATA%\AH-Stage32-UAT`.
- **Toàn bộ `12/12` lane đã `QA_PASS` + `CTO_APPROVE` + `INTEGRATED` lên cây chính:**
  - `7/7` Pre-H1 + niêm phong vĩnh viễn `H1-MAINT` (`h1_governance_sealed.json`).
  - Wave 2: `reform-w2-lane2a` R3 (`7a19e52c...`), `reform-w2-hotfix-supervisor-reconcile` (`2b4a6ca7...`), `reform-w2-hotfix-v30-and-legacy-compat` (`84925789...`), `reform-w2-lane2b` R5 (`aa474a58...`) + `H2-MAINT` (`0` drift).
  - Wave 3: `reform-w3-legacy-ui-test-fixtures` R6 (`21d12f6b...`, `QA_PASS` R2 + Gemini `CTO_APPROVE` `098c431e...` + `INTEGRATED`).
- **Bằng chứng tách bạch 5 lớp `evidenceClass` (KHÔNG suy diễn 90% toàn cục):**
  - `VALIDATOR_DETERMINISTIC_TEST`: `test_agent_behavior_reliability_40_cases.mjs` (`42/42` PASS) + A/B chạy thực `R7 naive regex` vs `R8 verifyPlanCompleteness` (`PROMOTION_ELIGIBLE`, `0` overblocking).
  - `RUNTIME_SYSTEM_VERIFICATION`: **`32/32` suite (`386/386` PASS) + E2E `16/16` online + `16/16` offline (`0` fail, `0` skip)**; `tsc --noEmit` `exit 0`; `vite build` `exit 0`; `build_architecture_graph.mjs --check` `ok: true`; JSCC `124` tệp `0` blocker / `0` BR-026 mới; `scan_secrets.mjs` `0/0`; SQLite `v29 → v30` backup/restore Portable `v29`; Clean-Room Portable + Playwright Edge Desktop (`1440×900`) & Mobile (`390×844`) cùng **`packageSha256: 6d96539004e7345c6a4331d46d0e7e47a5d723e868512e90f1f04d00e9d6c41a`** (`0 node_modules`, `0 .pyc`, `0` console/page/HTTP error); unmocked `server.mjs` với Codex live + WSL2 Free & Ultra.
  - `LIVE_LLM_BEHAVIOR_EVAL` (`BOUNDED_SCENARIO_SAMPLE_ONLY`): Đúng 3 kịch bản Plan §A.2 × `k=3` = **`9/9` PASS** (`min = 9/10`; Trial-1 qua thật `build_architecture_graph.mjs --verify-plan` `3/3` `exit 0`).
  - `GENERALIZATION_HELD_OUT_EVAL` (`BOUNDED_SCENARIO_SAMPLE_ONLY`): `AC-REF-11` (`Plastic SCM`/`.meta`/`UNITY_DEDICATED_SERVER`) + `AC-REF-13` (real `agents/branches` discovery → `error-ledger.md:120` → A/B thật → `3/3` held-out C# Unity `9/9/10`, `0` overblocking).
  - `OWNER_UAT_PENDING`: `UAT-OWNER-01..03` giữ nguyên chờ Owner nghiệm thu theo [`docs/owner_review/2026-12-03-huong-dan-nghiem-thu-cai-to-agent-va-model-dong.md`](owner_review/2026-12-03-huong-dan-nghiem-thu-cai-to-agent-va-model-dong.md).
- **Cổng `--verify-artifacts`:** **16/16 AC bắt buộc Gate 5 GREEN (`exit 0`, `verified: true`) + 13/13 `preservedReqIds` + 3/3 RED fail-closed (`exit 1`)**.
- **Hồ sơ Wave 3B/3C (Chốt 3 minh bạch):** [`2026-12-03-reform-qa-s4.md`](reviews/2026-12-03-reform-qa-s4.md), [`2026-12-03-reform-cto-s5-codex-domains.md`](reviews/2026-12-03-reform-cto-s5-codex-domains.md) (`3C-1` Gemini `CTO_APPROVE` `10/10`), [`2026-12-03-reform-cto-s5-gemini-domains.md`](reviews/2026-12-03-reform-cto-s5-gemini-domains.md) (`3C-2` Codex xác nhận `0` lỗi sản phẩm / `4` `ADVISORY` ghi tại `docs/RISK_REGISTER.md` `ADV-REF-01..04`).
- **Live Quota lúc bàn giao (`13:44 +07:00`):** `Gemini Ultra` **`7d = 33.51%`**, `5h = 90.52%` (đã bảo toàn cho **Đồ án 4 Unity Dedicated Server**); `Codex Business` `7d = 44%`, `5h = 28%`; `Gemini Pro A` `7d = 11.72%`, `5h = 100%`.
- **Bước tiếp theo khi Owner xác nhận UAT:** Chốt `git commit` cục bộ nếu Owner yêu cầu, và mở Pilot cô lập cho **Đồ án 4 Unity Dedicated Server (`Plastic SCM` + `.meta`)** theo mục 4 & 5 của hướng dẫn UAT.


---

## 20. Context Checkpoint — HOÀN TẤT CẢI TIẾN UX LIÊN KẾT TÀI KHOẢN ANTIGRAVITY (`OL-2026-12-04-A10`) · `INTEGRATED · READY_FOR_OWNER_UAT` (`2026-12-04 16:18 +07:00`)

- **Mốc commit trước đó:** `f4f8483` (commit cục bộ đợt cải tổ Wave 0–3, chưa `git push`). Thay đổi của ticket `antigravity-account-ux` hiện đã tích hợp sạch lên cây chính (chưa `git commit`/`git push`).
- **Candidate Revision đã tích hợp:** **`8090a96a22a10c5775dbe2c1e5a2e65b0b2b17c1d0e800e01d17a8e93b0e3dc3`** (`15/15` tệp Allowed Files + `Tools/AgentHarness/frontend/dist/` đã build mới + `docs/architecture/*.json` đồng bộ `78` nodes / `221` edges, `--check` = `exit 0`).
- **Tóm tắt 7 hạng mục đã hoàn tất theo `OL-2026-12-04-A10`:**
  1. Ẩn toàn bộ thuật ngữ kỹ thuật (`WSL 2`, `distro`, `Distro mẫu`, `Tên distro mới`, `User Linux`) khỏi mặt chính hộp thoại; đưa vào `<details>` `Tùy chọn kỹ thuật` / `Chi tiết kỹ thuật`.
  2. Cache bền vững Owner-only `antigravity-wsl-ui-cache.json` (`mode: 0o600` trước byte đầu + Windows NTFS ACL `inheritanceProtected: true`, chỉ 3 SID Owner/SYSTEM/Administrators), `0` email thô trong SQLite/WAL/`backups/*.bak.db`/audit/SSE, tự động quét nền các ô chưa có dữ liệu (`GET` giữ nguyên passive `[['--list', '--verbose']]`, đóng hộp thoại giữa chừng hủy hàng đợi), mở lại sau restart hiện ngay với `0` auto-inspect.
  3. Tiêu đề thẻ luôn lấy **Gmail + huy hiệu gói (`ULTRA` / `PRO` / `FREE`)** + tên gợi nhớ tùy chọn (`nickname` đồng bộ 3 kho qua `/nickname` & `/api/account-profiles/update`, giới hạn thống nhất `80` UTF-16); ô trống hiện `Ô trống #N — Chưa đăng nhập`.
  4. Luồng trọn gói `+ Thêm tài khoản Antigravity mới`: ưu tiên tái dùng ô trống đã xác nhận `NOT_SIGNED_IN`, hết ô trống mới tự chọn bản mẫu có `agy` & tự sinh tên nội bộ `Harness-AGY-Slot-<N>` → tự mở Google OAuth → tự nhận diện Gmail/gói → tự liên kết vào bể Harness.
  5. Thẻ gọn 1 nút chính theo ngữ cảnh (`Gỡ khỏi Harness` / `Dùng tài khoản này` / `Đăng nhập Google`, khóa nút khi ô chưa xác minh `INSPECT_TIMEOUT`/`LINUX_USER_NOT_FOUND`); các thao tác phụ trong `<details>` `Tùy chọn khác`.
  6. Đồng bộ Gmail + huy hiệu `ULTRA`/`PRO`/`FREE` + tên gợi nhớ ra danh sách `Tài khoản và hạn mức` bên ngoài; hỗ trợ trọn vẹn Standby Mode (`0` dự án mở) lẫn khi có dự án đang mở (`A07(c)`).
  7. Tự tách riêng Linux cá nhân (`AGY_NOT_FOUND`, 0 nút Xóa trên UI) và chặn API xóa (`400 ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PERSONAL_LINUX_PROTECTED`) với kiểm tra CLI tươi trước mọi thao tác xóa/auto-clone.
- **Kiểm định độc lập & Bằng chứng:**
  - **QA S4 R1→R2 (`codex:gpt-6.2-astra-high-qa`):** Phát hiện 6 lỗi (`F-01`..`F-06`) ở R1 → xác nhận **6/6 `CLOSED`** ở R2 ([qa-r1](reviews/2026-12-04-antigravity-account-ux-qa-r1.md), [qa-r2](reviews/2026-12-04-antigravity-account-ux-qa-r2.md)).
  - **CTO S5 (`gemini:gemini-4-neon-xhigh-cto`, `convId: d04cd60b-de94-4681-8ec7-a0e2875c9924`):** Ký **`CTO_APPROVE`** + **`ARBITRATED_PASS`** (`G1–G10`: 10/10 PASS, `7/7` AC kỹ thuật PASS, `28/28` preserved REQ PASS, `AC-AGY-UX-08` giữ `UAT_PENDING`, [cto-s5](reviews/2026-12-04-antigravity-account-ux-cto-s5.md)).
  - **Cây chính hậu tích hợp:** `tsc --noEmit` `exit 0`, `vite build` `exit 0`, `build_architecture_graph.mjs --check` `exit 0` (`78` nodes / `221` edges), `scan_javascript_rules.mjs` `125` tệp `0` blocker / `0` BR-026 mới, `scan_secrets.mjs` `472` tệp `0/0`, `0` `__pycache__`/`.pyc`, `0` `Tools/AgentHarness/node_modules`, sanity trên cây chính `16/16` PASS (gồm Edge Mobile + Desktop `source` & `portable` `packageSha256: 7d592775...`).
- **Bước tiếp theo:** Owner mở thử giao diện **Tài khoản và hạn mức → Antigravity → Thêm tài khoản** để kiểm trực quan & hoàn tất `AC-AGY-UX-08` (OAuth Google chính chủ / Đổi tài khoản Google trên ô thử), hoặc yêu cầu `git commit` / `git push` rồi chuyển sang **Đồ án 4 Unity Dedicated Server**.

---

## 21. Context Checkpoint — KHẮC PHỤC P0 RELEASE BLOCKER GỬI TIN NHẮN CHAT THỰC TẾ (`OL-2026-12-04-A12..A13`, `2026-12-04 17:21 +07:00`)

- **Mốc commit cục bộ liền trước:** `c07645f` (`antigravity-account-ux`, chưa `git push`). Bản vá P0 hiện nằm trên cây chính (chưa `git commit`/`git push`).
- **4 nguyên nhân gốc đã tái hiện trực tiếp và xử lý triệt để (không vá bề mặt):**
  1. **Điểm thất bại đầu tiên trên ảnh chụp Owner (`500 INTERNAL_SERVER_ERROR`):** `Tools/AgentHarness/scripts/windows_m4_guard.exe` không có trong cây nguồn (`package_windows.mjs` chỉ biên dịch vào bản Portable), khiến `orchestration_runtime.mjs:2938` (`validateChatInput`) ném `ERR_CHAT_NATIVE_EXECUTABLE_UNAVAILABLE` khi chạy `node Tools/AgentHarness/src/server.mjs` từ mã nguồn. **Đã sửa:** xuất `ensureWindowsGuardExecutable` + `npm run build:guard` trong `package_windows.mjs`/`package.json`, ignore binary cục bộ trong `.gitignore`, và tự biên dịch `windows_m4_guard.exe` khi `server.mjs` khởi chạy từ mã nguồn Windows (0 bước build runtime trong Portable).
  2. **Nuốt mã lỗi thành `500 INTERNAL_SERVER_ERROR`:** `errorResponse()` trong `hypertext_transfer_protocol_controller.mjs` bỏ sót `ERR_CHAT_NATIVE_EXECUTABLE_UNAVAILABLE` và các mã `ERR_CHAT_*`. **Đã sửa:** ánh xạ chuẩn `503`/`429`/`409` + log 1 dòng không chứa bí mật khi gặp 500 ngoài danh mục + thông điệp tiếng Việt rõ nghĩa trong `frontend/src/services/harness_client.ts`.
  3. **Hồ sơ Antigravity WSL xuyên dự án bị ẩn / `404 ERR_PROFILE_NOT_FOUND`:** `bindAntigravityWindowsSubsystem` ghi `project_id` của Dự án A (`Multi-Agents-Harness`), nhưng khi chuyển sang Dự án B (`D:\Test` / Đồ án 4), cả `getProfile` (SQL) lẫn `chat_composer.tsx`/`desktop_workspace.tsx` lọc bỏ hồ sơ đó dù Global Account Pool hiển thị toàn cục. **Đã sửa:** đồng bộ cả 3 vị trí chấp nhận `antigravity-wsl-*` xuyên dự án (giữ nguyên cổng tuân thủ `F-24`).
  4. **Antigravity WSL CLI (`agy 1.5.24`) chết `status=2` khi gửi chat thật:** `antigravity_windows_subsystem_transport.mjs:709` truyền cờ `--print` trần cuối argv gây `flag needs an argument: -print`. **Đã sửa:** dùng `--input-format text --output-format text` đọc prompt chuẩn từ stdin (đã xác minh `agy 1.5.24` trả lời thật + nhớ ngữ cảnh qua lượt 2 + F5).
- **Phân tích nguyên nhân lọt lỗi (Generalized Learning — đã ghi vào `.agents/rules/error-ledger.md` `FP-FIXTURE-BYPASSES-NATIVE-RUNTIME-AND-CROSS-PROJECT-POOL`):** Mọi bộ test chat tự động trước đây đều tiêm fixture `chatExecutor` / `windowsM4GuardPath: process.execPath` / mock `existsSync`; Clean-Room chỉ kiểm `windows_m4_guard.exe` trong bản Portable; các lượt audit `server.mjs` thực tránh bấm **Gửi** thật để không tốn quota; và chưa có ca kiểm chuyển dự án A → B cho hồ sơ Antigravity WSL.
- **Bằng chứng xác minh thực tế không mock (GUI Microsoft Edge thật, bấm `Gửi` thật, server thật, tài khoản thật, model thật, CLI thật):**
  - Source `server.mjs` tự biên dịch `windows_m4_guard.exe` (`169,472` bytes) khi khởi chạy.
  - Source **Codex (`Ctuet`, `Plan Only`)** trên `D:\Test`: Turn 1 (`MANGO-4795`) → Turn 2 nhớ ngữ cảnh (`MANGO-4795`) → F5 giữ đủ 2 lượt phản hồi (đã mở soi ảnh PNG).
  - Source **Codex (`Auto-Orchestrate`)** trên `D:\Test`: trả `AUTO-ORCH-OK`; **Workspace Write**: hiển thị đúng chốt chọn làn được cấp quyền.
  - Source **Antigravity WSL (`Antigravity (Ô #3)`, `Gemini 4 Neon`, `medium`, `Plan Only`)** xuyên dự án trên `D:\Test`: Turn 1 (`Đã nhớ PINE-2026.`) → Turn 2 nhớ ngữ cảnh (`PINE-2026`) → F5 giữ đủ 2 lượt phản hồi (đã mở soi ảnh PNG).
  - **Windows Portable** (`0 node_modules`, `0` bước build runtime): thực thi chat Codex đa lượt + F5 giữ lịch sử trên GUI thật + Clean-Room `ok: true`.
  - Hồi quy & cổng tĩnh: `100/100` (chat + Stage 3.2 + orchestration + dynamic model), `4/4` Playwright Desktop/Mobile, `28/28` architecture/contracts/chat, JSCC `0` blocker / `0` BR-026 mới, `scan_secrets` `0/0`, `build_architecture_graph --check` `ok: true`.
- **Bước tiếp theo:** Owner thử bấm gửi trực tiếp trên Harness (khởi động lại `server.mjs` nếu đang chạy phiên cũ) để nghiệm thu thực tế, rồi chốt commit cục bộ và chuyển sang **Đồ án 4**.

---

## 22. Context Checkpoint — RUNTIME RELIABILITY, DYNAMIC MODEL CAPABILITY & REAL USER JOURNEY VERIFICATION (`OL-2026-12-04-A14`, `2026-12-04 19:12 +07:00`)

- **Trạng thái Git:** Làm việc trên nền commit cục bộ `c07645f` (gộp cùng bản vá P0 `OL-2026-12-04-A12..A13`, chưa `git commit` / `git push`; `0` thư mục tạm sót lại, `Tools/AgentHarness/node_modules = false`).
- **5 nguyên nhân gốc sản phẩm của lỗi khóa toàn bộ model Gemini (`ENTITLEMENT_SNAPSHOT_EXPIRED`) & `Chưa có số liệu live` (đã tái hiện trên dữ liệu UAT thực và vá tận gốc, không nới lỏng bảo mật/entitlement):**
  1. **Khóa chết `QUARANTINED` vĩnh viễn (`usage_probes.mjs` + `profile_broker.mjs`):** `stopTree()`/`runBoundedCli.finish()` báo `stopped = false` trên tiến trình WSL2 đã thoát rồi gọi `onUncertainCleanup([])`; `renewLease()` lại chỉ giữ `previous.pid` khi `cleanupMembers.length > 0`, nên ghi đè thành `members: []` tạo khóa chết không tự giải dù chủ đã chết và lease đã hết hạn. **Đã sửa:** thêm `isProcessStopped()` xác nhận tiến trình đã dừng thật, dự phòng giữ `[child.pid]` khi tiến trình vẫn sống mà cây rỗng, sửa điều kiện `renewLease()`, và cho `reconcileLeases()` thu hồi riêng rác `QUARANTINED` mồ côi (`members: []`, chủ đã chết, lease đã hết hạn) khi khởi động — vẫn giữ fail-closed 100% khi có tiến trình sống.
  2. **Timeout 8 giây quá ngắn + tranh chấp đồng thời WSL2 (`usage_probes.mjs`, `provider_capability_discovery.mjs`, `control_center.tsx`, `accounts_and_usage.tsx`):** nâng timeout mặc định WSL2 lên `20_000 ms` (15s cho identity gate), đổi các nút làm mới hàng loạt từ `Promise.allSettled` song song sang vòng tuần tự `for` kèm `force: true, refreshCapabilities: true` và hiện rõ lỗi `[role="alert"]`.
  3. **Bẫy hết hạn quyền model sau 60 giây (`usage_probes.mjs`, `provider_capability_discovery.mjs`, `account_capability_coordinator.mjs`, `global_account_pool_service.mjs`):** tách TTL xác minh quyền model `15 phút` (`entitlementGroups.validUntilUtc`) khỏi TTL cache quota `60 giây` (`usageSnapshot.validUntilUtc`), vẫn fail-closed nghiêm ngặt khi hết 15 phút hoặc `probeStatus !== 'LIVE'`; đồng thời để `adaptiveWatchdog.probeProfileSnapshot` tự hydrate lại `capabilities_json` khi có snapshot `LIVE` mới.
  4. **Nút Làm mới ở Sidebar khi mở dự án & nhãn giả trên thẻ Accounts (`hypertext_transfer_protocol_controller.mjs`, `orchestration_runtime.mjs`, `control_center.tsx`, `accounts_and_usage.tsx`, `account_usage.ts`):** mở rộng `GET /api/account-profiles/usage` hỗ trợ `force` & `refreshCapabilities` (giữ tương thích `EC-MVC-06`) và sửa thẻ Accounts hiện trung thực `Chưa xác minh quyền` khi snapshot đã cũ.
  5. **4 lỗi runtime bổ sung bắt được ngay nhờ kiểm chứng hành trình 14 điểm thật không mock:**
     - `orchestration_runtime.mjs:2379` (`authorizeWorkspaceWrite` & `alternateProfiles`): chặn nhầm mọi Codex trong `global-account-pool` → đã đồng bộ chấp nhận `GLOBAL_ACCOUNT_POOL_PROJECT_ID`.
     - `orchestration_runtime.mjs:1359,3212`: hồ sơ `CODEX_HOME` do Harness tạo thiếu `[windows].sandbox` khiến `codex.exe exec --sandbox workspace-write` rơi về chế độ chỉ đọc trên Windows → đã bổ sung `-c windows.sandbox="unelevated" -c approval_policy="never"` cho đúng 2 nhánh `workspace-write` trên Windows (giữ nguyên `read-only` cho `plan_only`), đồng thời chuẩn hóa cờ `--sandbox`/`--skip-git-repo-check` cho worker Codex và `--input-format text --output-format text` cho `agy.exe`.
     - `harness_supervisor.mjs` & `worker_supervisor.mjs`: đồng bộ cho phép hồ sơ `antigravity-wsl-*` xuyên dự án khớp với `orchestration_runtime.mjs`.
     - `desktop_workspace.tsx` + `chat_session.tsx` + `chat_composer.tsx`: khóa chọn các model sai vai trò theo chế độ (`applyComposerModeRolePolicy`, ví dụ `gemini-4-hydrogen` chỉ cho `COMMENTER` bị khóa rõ lý do trong `Plan Only`).
- **Củng cố Quản trị & Cổng Bằng chứng Thực thi (`OL-2026-12-04-A14` §4–§12, 0 luật/skill trùng lặp, 0 migration SQLite):**
  - Cập nhật `AGENTS.md` (§2), `.agents/rules/evidence-and-claims.md` (`EV-08` + bảng 5 cấp độ kiểm thử), `.agents/rules/codex-execution-contract.md` (`CE-09`), `.agents/rules/review-scorecard.md` (`RS-01` Dual-RCA & `G10`), 5 skills (`agent-research`, `agent-plan`, `agent-plan-executor`, `agent-qa-tester`, `agent-review-scorecard`) và `.agents/rules/error-ledger.md` (`FP-TEST-EVIDENCE-BYPASSES-PROVEN-PATH-AND-LIFECYCLE-STATE`).
  - Nâng cấp `Tools/AgentHarness/src/core/acceptance_evidence_gate.mjs`: chặn cứng `mockedComponents`/`bypassedBoundaries`/`usedFixtureBypass` và `quotaSavingSkip`/`skippedForQuota` ở tiêu chí `REAL_RUNTIME`, hỗ trợ cờ `requireRealUserJourney` (`userAction`/`beforeState`/`afterState`/`realComponents`) và các bộ verifier đa stack mở rộng (sẵn sàng cho **Đồ án 4 Unity Dedicated Server / Photon Fusion / Node.js / MongoDB Atlas / GCP** mà không hardcode vào lõi Harness).
- **Bằng chứng xác minh trên revision cuối (`100%` XANH):**
  - **Hành trình người dùng thật 14/14 mục (`REAL_RUNTIME`, 0 mock, Microsoft Edge thật, server thật, CLI thật):**
    - Mục 1–8 (`verify_14_point_real_user_journey.mjs` + ảnh `01`–`06`): tự chữa lành 2 lease `QUARANTINED` mồ côi, xác minh gói ULTRA/PRO/Codex, Làm mới Sidebar + đợi 65s vẫn mở khóa + Làm mới toàn bộ & từng thẻ Accounts, Codex ↔ Gemini đa lượt giữ ngữ cảnh (`RUJ-CODEX-741`, `RUJ-GEMINI-952`), F5 + full server restart giữ lịch sử & quyền.
    - Mục 9, 11–14 (`verify_14_point_part2.mjs` + ảnh `07`): mở dự án Git mới qua GUI + Global Account Pool (`CROSS_PROJECT_OK`), phân biệt ULTRA/PRO/Test-C không đủ điều kiện + khóa model sai vai trò (cách ly gói Free đã khóa thêm bằng `AC-REF-04` do `Test-B` đã xóa khỏi host), `Workspace Write` ghi thật `ruj_verified.txt` (`RUJ_WRITE_OK_2026`) trong lane cách ly + theo dõi sống trên GUI Rewind Preview, `Auto-Orchestrate` steering + Antigravity ULTRA Orchestrator + Codex Worker thật (`exitCode=0`, tạo `multi_agent_note.txt` = `MULTI_AGENT_E2E_OK`) + tích hợp 3 chiều có bảo vệ qua `windows_m4_guard.exe`.
    - Mục 10 Windows Portable (`verify_14_point_item10_portable.mjs` + ảnh `08`): `packageSha256: a0642e15...`, `0 node_modules`, `0` bước build runtime, tự chữa lành lease mồ côi, Sidebar Làm mới mở khóa Gemini, chat thật Codex (`PORTABLE_CODEX_OK`) + Gemini (`PORTABLE_GEMINI_OK`), F5 + full server restart, `0` page error.
  - **Tự động & Cổng tĩnh:** `166/166` PASS (`151/151` 8 suite lõi/quản trị + `15/15` Browser CDP/Playwright Desktop & Mobile Source+Portable), Clean-Room Portable `ok: true` (`packageSha256: c44b07da...`), `tsc --noEmit` `exit 0`, `vite build` `exit 0` (`163ms`), `build_architecture_graph.mjs --check` `0` drift (`78` nodes / `221` edges), `scan_javascript_rules.mjs` `125` tệp `0` blocker / `0` nợ mới `BR-026`, `scan_secrets.mjs` `473` tệp `0/0`.
- **Hướng dẫn nghiệm thu Owner UAT:** [`docs/owner_review/2026-12-04-huong-dan-nghiem-thu-runtime-va-model-dong.md`](owner_review/2026-12-04-huong-dan-nghiem-thu-runtime-va-model-dong.md).
- **Bước tiếp theo:** Xem mục 23 bên dưới.

---

## 23. Context Checkpoint — NÚT `+ TẠO LÀN GHI` 1 CHẠM (`OL-2026-12-04-A15`) & SỬA 2 LỖI THỰC TẾ TRÊN ĐỒ ÁN 4 (`OL-2026-12-04-A16`, `2026-12-04 20:56 +07:00`)

- **Trạng thái Git:** Làm việc trên nền commit cục bộ `c07645f` (chưa `git commit`/`git push`; `Tools/AgentHarness/node_modules = false`).
- **Hạng mục 1 — `OL-2026-12-04-A15` (Hướng A · `+ Tạo làn ghi` 1 chạm trên Chat Composer):**
  - Thêm nút `+ Tạo làn ghi` ngay cạnh bộ chọn Làn khi ở chế độ `Workspace Write` (`Tools/AgentHarness/frontend/src/chat/chat_composer.tsx`, tách hàm thuần vào `chat_composer_helpers.ts` giữ JSCC `0` blocker), tự tạo task + grant + lane chỉ bằng 1 lần bấm, giữ nguyên đoạn prompt Owner đã gõ và tự nâng effort hợp lệ (`medium` → `high` cho `gpt-6.2-sol`) mà không cần chạy lệnh terminal.
  - **Bằng chứng thật không mock (Microsoft Edge + `server.mjs` + Codex CLI):** Tạo `lane-write-...`, giữ nguyên prompt, gửi và ghi thật `one_click_lane_ok.txt` = `ONE_CLICK_OK` trong lane cách ly (dự án gốc nguyên vẹn, `0` page error).
- **Hạng mục 2 — `OL-2026-12-04-A16` (2 lỗi Owner gặp khi mở `D:\UnityProject\Do an 3\Do an 3`):**
  1. **Antigravity hoàn tất rỗng (`▸ Đã hoàn tất` không có nội dung):** `agy 1.5.24` headless mặc định chạy `permission_mode: "request-review"`, nên khi `gemini-4-neon` thử gọi `run_command` (`ls`) thì bị auto-deny abort với `response: ""` + `exit 0` (`jetski: no output produced`), còn `chat_stream_runner.mjs` lại đánh dấu `COMPLETED`. **Đã sửa:** truyền `--settings '{"permissions":{"deny":["command(*)","edit(*)","write(*)"]}}'` (`ANTIGRAVITY_READ_ONLY_PERMISSION_SETTINGS`) cho mọi lượt chỉ đọc Antigravity trên cả WSL2 (`antigravity_windows_subsystem_transport.mjs`) và Windows native (`orchestration_runtime.mjs`) — giữ nguyên bảo mật chỉ đọc và giúp `agy` dùng công cụ đọc nội bộ trả lời đầy đủ; đồng thời thêm chốt `ERR_CHAT_PROVIDER_NO_OUTPUT` trong `chat_stream_runner.mjs` & `harness_client.ts` để tuyệt đối không nuốt phản hồi rỗng thành `COMPLETED`.
  2. **Trùng 2 `Antigravity (Ô #1)` trên Sidebar & Composer:** `nextWindowsSubsystemSlotName()` và `orderWindowsSubsystemSlots()` trước đây chỉ xét tiền tố tên distro `Harness-AGY-Slot-<N>` mà không giữ chỗ các số hiệu `Antigravity (Ô #<N>)` đã cấp cho distro cũ (`Harness-Antigravity-Test-A`). **Đã sửa:** thêm `extractNeutralWindowsSubsystemSlotNumber` / `collectReservedNeutralSlotNumbers` / `pickUniqueNeutralSlotNumber` trong `orchestration_runtime.mjs` để tự tách nhãn trùng trên cả `antigravity-wsl-profiles.json` lẫn SQLite `account_profiles` ngay khi khởi động lại, và không bao giờ cấp trùng khi tạo ô mới.
- **Bằng chứng xác minh trên revision cuối (`100%` XANH):**
  - **Live Microsoft Edge trên `D:\UnityProject\Do an 3\Do an 3` (bản sao cô lập `AH-Reform-UAT`, 0 mock, không chạm dữ liệu gốc):** Khởi động lại tự tách `Harness-Antigravity-Test-A` (`Ô #1`), `Harness-AGY-Slot-1` (`Ô #2`), `Harness-Antigravity-Test-X38-D` (`Ô #3`) trên cả JSON, SQLite và UI; gửi đúng câu prompt của Owner trên `Antigravity (Ô #2)` + `Gemini 4 Neon` + `high` + `Plan Only` nhận phản hồi đầy đủ **`6,025` ký tự** liệt kê đúng `AGENTS.md` + 30 tệp `.agents/rules/` + skills của `Do an 3`, `0` page error (đã mở soi ảnh chụp `10-doan4-antigravity-reply-and-unique-slots.png`).
  - **Tự động & Cổng tĩnh:** `108/108` unit/integration (`test_live_chat_and_file_difference_endpoints.mjs`, `test_phase3_stage32_multi_account_watchdog_and_hardening.mjs`, `test_dynamic_model_entitlement_and_dispatch.mjs`, `test_orchestration.mjs`, `test_phase2_architecture_graph.mjs`) + `13/13` Browser CDP & Playwright Edge Desktop Source+Portable + Clean-Room Portable `ok: true` (`packageSha256: e3a4b742...`), `tsc --noEmit` & `vite build` `exit 0`, `build_architecture_graph.mjs --check` `0` drift (`79` nodes / `224` edges), `scan_javascript_rules.mjs` `126` tệp `0` blocker / `0` BR-026 mới, `scan_secrets.mjs` `0/0`.
  - **Đã ghi bài học tổng quát (`IDE-08`):** `FP-HEADLESS-CLI-SILENT-EXIT0-AND-SLOT-LABEL-COLLISION` trong `.agents/rules/error-ledger.md`.
- **Bước tiếp theo:** Xem mục 24 bên dưới.

---

## 24. Context Checkpoint — Ô `QUYỀN TRUY CẬP` (`AN TOÀN` / `TOÀN QUYỀN`) & TỰ TẠO LÀN NGẦM CHO CẢ ANTIGRAVITY & CODEX (`OL-2026-12-04-A17`, `2026-12-04 21:48 +07:00`)

- **Quyết định Owner chốt qua `/grill-me` (`OL-2026-12-04-A17`):**
  1. Thêm ô **`Quyền truy cập`** ngay kế bên ô **`Chế độ`** trên Chat Composer với đúng 2 mức **`An toàn`** *(mặc định)* và **`Toàn quyền`** *(viền/chữ màu cam nổi bật)*, lưu nhớ theo từng dự án qua **`F5`**.
  2. **`Plan Only` / `Auto-Orchestrate`:** Luôn khóa ghi/sửa tệp; khi chọn **`Toàn quyền`**, Antigravity có toàn quyền đọc/quét dự án (chạy lệnh ghép `ls`, `find`, `rg`, `git status/log/diff`, `cm status/log/diff`...) mà vẫn khóa cứng `write_file(*)` và các lệnh sửa/xóa tệp.
  3. **`Workspace Write`:** Mở cho **cả Antigravity lẫn Codex** (WSL2 & Windows native), luôn ghi trên làn cách ly rồi duyệt hợp nhất 3 chiều. **Bỏ hẳn nút `+ Tạo làn ghi` thủ công** và ẩn ô chọn `Làn` rỗng: khi Owner bấm **`Gửi`** ở `Workspace Write` mà chưa có làn, `ChatSession.send()` tự động ngầm tạo task + duyệt Grant `EXECUTOR` + dispatch làn cách ly rồi gửi luôn.
- **Phát hiện thực nghiệm quan trọng trên `agy 1.5.24` (đã khóa vào `.agents/rules/error-ledger.md`):**
  - Tên khóa quyền thật của `agy 1.5.24` là `read_file(*)`, `write_file(*)`, `command(*)`, `read_url(*)`, `download_url(*)` — **không phải** `write(*)`/`edit(*)` (khóa `write(*)` trước đó không chặn được công cụ `write_file`). Đã kiểm chứng thực nghiệm `deny: ['write_file(*)']` chặn cứng `write_file` (`response: "DENIED"`, `FILE ABSENT`).
- **Tệp đã cập nhật:**
  - Backend: `Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs` (`resolveAntigravityPermissionSettings` + 4 hằng cấu hình), `Tools/AgentHarness/src/models/orchestration/chat_stream_runner.mjs`, `Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs` (`accessLevel` validation + Rewind `replacementOptions` + Antigravity `Workspace Write` trong `validateChatInput`/`executeWindowsNativeChat`/`authorizeWorkspaceWrite`/`captureChatFileHistoryBeforeRun` + Codex `danger-full-access` trong làn cách ly khi `Toàn quyền`).
  - Frontend: `Tools/AgentHarness/frontend/src/chat/chat_composer_helpers.ts`, `chat_composer.tsx`, `chat_session.tsx`, `Tools/AgentHarness/frontend/src/styles/desktop.css` + build `dist/`.
  - Hồi quy: `Tools/AgentHarness/test/test_live_chat_and_file_difference_endpoints.mjs`.
- **Bằng chứng xác minh thực tế không mock (`REAL_RUNTIME`, Microsoft Edge thật + `server.mjs` thật + `Harness-AGY-Slot-1` thật):**
  - **UI & F5:** Ô `Quyền truy cập` (`An toàn` / `Toàn quyền`) hiển thị cạnh `Chế độ`, màu cam khi chọn `Toàn quyền`, giữ nguyên sau `F5`; `0` nút `+ Tạo làn ghi`, `0` ô `Làn` rỗng.
  - **Test 1 (`Plan Only` + `Toàn quyền` trên `D:\UnityProject\Do an 3\Do an 3`):** Antigravity quét thật `.claude/rules` (9 tệp) và `.claude/skills` (13 thư mục) qua `ls`, `0` page error (`11-a17-plan-only-full-access-doan4.png`).
  - **Test 2 (`Workspace Write` + `Toàn quyền` trên Antigravity, bấm `Gửi` trực tiếp):** Tự tạo ngầm `lane-write-1796395566409`, Antigravity ghi thật `agy_auto_lane_ok.txt` = `AGY_AUTO_LANE_OK` trong làn cách ly, Control Center hiện ngay `Xem Diff`, thư mục chính nguyên vẹn (`12-a17-agy-workspace-write-auto-lane.png`, `0` page error).
- **Bước tiếp theo:** Owner khởi động lại `node Tools/AgentHarness/src/server.mjs` 1 lần (`Ctrl+C` rồi chạy lại) và nhấn `F5` để sử dụng ngay ô **`Quyền truy cập`** mới cùng tự tạo làn ngầm trên **Đồ án 4** (hoặc yêu cầu `git commit` cục bộ khi sẵn sàng).


---

## 25. Context Checkpoint — CHAT UX (MARKDOWN, `/viewer`, THU GỌN HAI ĐẦU, TIẾN TRÌNH SỐNG), TỐI ƯU HẠN MỨC ANTIGRAVITY & XOAY TÀI KHOẢN CÙNG HÃNG (`OL-2026-12-04-A18..A21`, `OL-2026-12-05-A01..A03`, `2026-12-05 03:48 +07:00`)

- **Nền Git & Revision cuối (`chưa git commit / chưa git push`):**
  - Baseline cục bộ: `eb4da0a` · Plan: [`docs/plans/2026-12-04-plan-chat-ux-streaming-viewer-and-provider-rotation.md`](plans/2026-12-04-plan-chat-ux-streaming-viewer-and-provider-rotation.md) (`planSha256: ec172950…`).
  - **`candidateRevision` (FINAL, `36/36` tệp):** `860b9f6cbb778822f11127b5fbdbf41cd0d4a670a0376e82c5ae605f3d2abc18` · **`lane4Revision`:** `c9635263…` · **`frontendDistRevision`:** `f7ee022c…` · `4/4` tệp bất biến nguyên byte · `0` `__pycache__`/`.pyc` · `0` tệp `undefined` · `Tools/AgentHarness/node_modules = false`.
- **Hạng mục đã hoàn tất & đóng lỗi thực tế của Owner:**
  1. **4 Lane 50/50 (`Lane 1 & 3` Codex `gpt-6.2-sol xhigh` · `Lane 2 & 4` Antigravity + bản vá cuối `F-04`/`F-05` bởi Codex):** Tách thứ tự ưu tiên theo từng hãng + đúng 1 công tắc Opt-in tự xoay trả phí cùng hãng (`<= 10%` + jitter `20–45s` + Watchdog tự quay lại acc hồi sớm nhất + chặn cứng `FREE`/`WORK_CONFIDENTIAL -> PERSONAL`), React AST `MarkdownRenderer` (`0` `dangerouslySetInnerHTML`), tab `/viewer` (`0` token URL, CSP/`frame-ancestors 'none'`/`Referrer-Policy: no-referrer`, `project_file_reader.mjs` chặn `.env`/`413`/`404` ngoài gói Portable), thu gọn hai đầu (2–3 dòng xem trước + cuộn về đầu tin), stream tiến trình sống (`codex --json` & `agy --output-format stream-json`), và tối ưu hạn mức Antigravity (1-spawn WSL2 + bỏ `agy models` trong 15 phút + giữ `staleWindows` kèm `Số liệu cũ lúc HH:mm`).
  2. **Sửa 3 lỗi runtime phát hiện trực tiếp (`OL-2026-12-05-A02..A03` + `Ca 20b.6`/`Ca 21b`, Codex `gpt-6.2-sol xhigh` viết mã, Antigravity QA `QA_PASS`):** (a) Tách khóa `toggle-same-provider-rotation` khỏi `saving` dùng chung + `AbortSignal` cho `openGoogleSignIn`; (b) Nâng `harness_wsl_sign_in_account.py` qua 4 màn onboarding `agy 1.5.24` (phát link Google `auth_url` sống trong `840ms`); (c) Vá vùng chết hạn mức `11%..23%` cho chat tương tác (`interactiveChatQuotaFloorPercent = 10` ở 2 điểm chat, bảo toàn `AC-REF-07` `24%` trên 5/5 điểm worker). Đã khóa bài học tổng quát `IDE-08` vào `.agents/rules/error-ledger.md:125`.
- **Bằng chứng trên đúng bản build cuối (`f7ee022c…`):**
  - `tsc --noEmit` `0` lỗi · `vite build` `177ms` · `build_architecture_graph.mjs --check` `exit 0` (`84` nodes / `239` edges / `36` businessNodes / `0` drift) · `scan_javascript_rules.mjs` `131` tệp `0` blocker / `608` nợ cũ `BR-026` (`0` mới) · `scan_secrets.mjs` `492` tệp `0/0`.
  - **`134/134` kiểm thử tuần tự PASS (`0` fail):** `test_browser_interface` `11/11` + Playwright Desktop/Mobile `4/4` (kèm đo thực tế 2–3 dòng hiển thị `F-05`) + 6 suite Contracts/Backend/Rotation/Graph/Dist `119/119`.
  - **Zero-Mock `REAL_RUNTIME` (`reportSha256: 5ad13c4f…`, `mockedComponents: []`, `0` lỗi collector Source & Portable):** 4 tài khoản thật (`bito148pro` 17–19% chat `11.9s` / `dquangvinh2005` `9.6s` / `cattuong500t` PRO & `bito145pro` PRO WSL2 chat `18.7s`, `agy 1.5.24` OAuth `840ms`), Same-Hash Windows Portable `1ec3d76a…` (`postPortableManifestVerified: true`, `404` ngoài gói, `403` `.env`).
  - `acceptance_evidence_gate.mjs --verify-artifacts` `exit 0` (`verified: true`, `verifiedArtifactsCount: 8`, `AC-UXR-01..08` PASS, giữ `AC-UXR-09` ở `uatPendingItems`).
- **Kết quả CTO S5 chéo hãng (trung thực tuyệt đối):**
  - **Antigravity CTO S5 (`683c8195…` + Final Addendum `cb0d1f77…`):** **`VERDICT: CTO_APPROVE`** (`G1–G10`: 10/10 PASS trên miền Backend + `A02/A03` + `F-04`/`F-05`) tại [`docs/reviews/2026-12-04-chat-ux-cto-s5-codex-domain.md`](reviews/2026-12-04-chat-ux-cto-s5-codex-domain.md).
  - **Codex CTO S5 R2 (`01a242c5…`):** Xác nhận **`G2/G6/G7/G9 PASS`** (`0` lỗi sản phẩm, đóng `F-04`/`F-05`, `--verify-artifacts` `verified: true`, `REAL_RUNTIME` Same-Hash Portable `0` lỗi) và giữ `RETURN_TO_FIX` cho 3 điểm môi trường/quy trình cần Owner quyết định Chốt 3 (`test_foundation` `Ca 23.6–23.7` vướng cổng `4795` của server UAT `PID 11908`, cấm đốt quota thật `<=10%` theo `Q6`, và chữ ký Gate 7 `d9bfba5b…` trước 2 chỉnh nhỏ sang `ec172950…`) tại [`docs/reviews/2026-12-04-chat-ux-cto-s5-antigravity-domain.md`](reviews/2026-12-04-chat-ux-cto-s5-antigravity-domain.md).
- **Hướng dẫn nghiệm thu đã kiểm chạy sống 100% (`OL-2026-12-02-A01`, `A05`):** [`docs/owner_review/2026-12-04-huong-dan-nghiem-thu-chat-ux-va-xoay-tai-khoan.md`](owner_review/2026-12-04-huong-dan-nghiem-thu-chat-ux-va-xoay-tai-khoan.md) (`AC-UXR-09` giữ `UAT_PENDING · OWNER-ONLY`).
- **Bước tiếp theo:** Owner tắt & khởi động lại server UAT `PID 11908` (cổng `4795`) để nạp bản build cuối `f7ee022c…`, nghiệm thu theo Hướng dẫn UAT (và quyết định xem có cần chạy lại riêng `test_foundation.mjs` khi trống cổng `4795` hay tiến thẳng `git commit` cục bộ sau khi đạt UAT).
