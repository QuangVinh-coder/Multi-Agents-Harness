# Plan Phase 3 — Chặng 3.2: Đa tài khoản Antigravity (`A1`), Tách ranh giới Dữ liệu vs Quota (`F-24`/`C1-A`), Watchdog Tự chủ, Mobile UX & Remote Hardening

> **TRẠNG THÁI: CTO_APPROVED · STAGE_3.2_R8 · READY_FOR_OWNER_UAT (`2026-12-03 02:05 +07:00`)** — Đã hoàn tất triển khai và có chữ ký độc lập kép **`QA_PASS` R8** (`docs/reviews/2026-12-03-stage-3-2-qa-r8.md`) + **`CTO_APPROVE` R8 (`G1–G10`: 10/10 PASS)** (`docs/reviews/2026-12-03-stage-3-2-cto-review-r8.md`) trên Manifest R8 `196145DBCB0326538134DA2227AE763C33D765DEC16897B640F6EEC1FDBDB728` (`133/133` tệp, `329/329` offline PASS, `14/14` strict unmocked real-server audit PASS, shared Portable `packageSha256: 22d494800cbe15ff959a67d0ce4723494f268c246a8200f0c3e9658fa48da564`, `--verify-artifacts` GREEN `exit 0` & 3× RED `exit 1`). Đang chờ Owner nghiệm thu theo `docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-2.md` (giữ trung thực 3 mục `UAT_PENDING · OWNER-ONLY`).

---

## 0. Context & Quyết định Owner đã khóa (`OL-2026-12-02-A31`)

1. **Điều kiện tiên quyết đã đạt:**
   - **Chặng 3.1 Revision R8** (React + TypeScript + Vite build tĩnh `0 node_modules` Portable, Visual Parity 1:1 Soft Navy Charcoal/Light Mode, Delta SSE + SQLite `v28`, 6 bản sửa chức năng thật, Antigravity live usage `agy.exe 1.5.22`, siết 6 Rules/Skills hiện hữu và cưỡng chế Phase 1A `acceptance_evidence_gate.mjs` đa stack + CLI `--verify-artifacts`) đã đạt **`QA_PASS` R8** + **`CTO_APPROVE` R8 (`G1–G10`: 10/10 PASS)** với `306/306` offline PASS + `7/7` strict unmocked UI audit PASS.
   - *Lưu ý UAT Owner cho Chặng 3.1:* 2 mục `UAT_PENDING · OWNER-ONLY` (`F-05` hộp thoại chọn thư mục Windows native và hoàn tất OAuth trên trang bên thứ ba thật) vẫn giữ trạng thái chờ Owner nghiệm thu tay theo [`docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-1-r4.md`](../owner_review/2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-1-r4.md).
2. **Các quyết định nghiệp vụ & kiến trúc mới của Owner gộp vào đầu Chặng 3.2 (`OL-2026-12-02-A26..A31`):**
   - **Sở hữu & bối cảnh:** Toàn bộ dự án hiện tại là **dự án cá nhân của Owner**; toàn bộ tài khoản Antigravity (`Google AI Pro`) và Codex (`Business` & `Personal/Pro`) đều do chính Owner đăng ký và thanh toán hợp lệ.
   - **Điều chỉnh `F-24` theo phân loại bảo mật dự án (tách riêng Bảo mật Dữ liệu khỏi Tuân thủ Hạn mức Provider):**
     - Dự án **`STANDARD`** *(mặc định cho dự án cá nhân của Owner)*: cho phép sử dụng hợp lệ cả workspace `Business` và `Personal` chính chủ đã được Owner cấp quyền; **không dùng `F-24` để cản trở workspace cá nhân của Owner**.
     - Dự án **`WORK_CONFIDENTIAL`** *(dự án mật tổ chức/khách hàng)*: **tiếp tục khóa cứng tuyệt đối** chỉ chạy trên `BUSINESS`, chặn mọi luồng đẩy ngữ cảnh sang `PERSONAL` (`403 ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED`).
   - **Kỷ luật Tuân thủ Hạn mức Provider (BẮT BUỘC):**
     - Tách hoàn toàn cổng **Tuân thủ Hạn mức Provider** (`antigravity` vs `codex` độc lập, không gộp chung `ANY`) khỏi cổng **Bảo mật Dữ liệu (`F-24`)**.
     - Đối với **auto-rotation dựa trên quota**, **BẮT BUỘC xác minh chính sách nhà cung cấp trước khi mở khóa** (`VERIFIED_COMPLIANT` trong compliance registry `POL-01`). **TUYỆT ĐỐI KHÔNG xem `opt-in` hay `jitter` là bằng chứng tuân thủ.**
     - Loại bỏ tài khoản **Free** khỏi mọi vòng xoay tự động (chỉ xét gói trả phí).
     - Giữ cứng `POL-02` (không trích xuất raw OAuth token / raw model proxy) và `POL-03` (Antigravity WSL2 không fallback âm thầm sang `agy.exe` Windows).
   - **Chốt `C1-A`:** Bỏ cơ chế **xoay khác hãng khi hết quota** (`Antigravity ↔ Codex` failover; đánh dấu `AC-M4-16 = SUPERSEDED`; gỡ khỏi UI, runtime điều phối và phạm vi Chặng 3.2; giữ nguyên bảng SQLite cũ không `DROP TABLE`), **NHƯNG GIỮ NGUYÊN 100% khả năng phân vai và điều phối đa provider** (`RoleRoutingMatrix`, Orchestrator Gemini + Executor/QA/CTO Codex, `preferCrossProviderReview`).
   - **Chốt `A1`:** Quản lý nhiều tài khoản Antigravity (nhiều WSL2 distros + 1 tài khoản Windows native `agy.exe`) trực tiếp trên giao diện *Thêm tài khoản → Antigravity*, tự phát hiện distro WSL2 trên máy, lưu `antigravity-wsl-profiles.json` nguyên tử trong `HARNESS_DATA_DIR` kèm **hot-reload** (không sửa JSON tay, không khởi động lại máy chủ).
   - **Watchdog tự chủ tối đa qua đêm:** Tận dụng `adaptive_usage_watchdog.mjs` (`Q5`) để tối đa hóa tự chủ qua đêm không cần Owner can thiệp liên tục (phân bổ độc lập nhiều lane/task trên nhiều tài khoản trả phí đã gắn + Checkpoint sạch + `WAIT_RESOURCE` + tự động đánh thức & chạy tiếp ngay tại `resetAtUtc` khi tài khoản hồi).
   - **Nguyên tắc kiến trúc:** **Tận dụng kiến trúc hiện hữu, không over-engineering**, không tạo subsystem song song; bảo toàn 100% tệp bảo vệ (`X31–X33`, `X29-A`, `br026_legacy_baseline.json`, prototype HTML Chặng 3.0) và `0` vi phạm viết tắt mới `BR-026`.

---

## 1. Files Read in Full & Evidence Basis (`C80` / `C51`)

### 1.1. Danh sách tệp nguồn & tài liệu đã khảo sát trực tiếp
- `Tools/AgentHarness/src/server.mjs` (`241` dòng) — chỉ đọc `antigravity-wsl-profiles.json` một lần lúc khởi động (`L40–49`, `L102`).
- `Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs` (`306` dòng) — đã hỗ trợ tối đa 32 WSL2 bindings với xác minh `accountDigest` SHA-256 (`registerAntigravityWindowsSubsystemProfiles`, `listAntigravityWindowsSubsystemBindings`, `buildAntigravityWindowsSubsystemChatLaunch`), chặn `/mnt/*` (`exit 67`) và chặn fallback Windows.
- `Tools/AgentHarness/src/core/provider_compliance_gate.mjs` (`493` dòng) — `L116–138` đang gộp chung `ANY|ANY|PERSONAL|same_provider_consumer_auto_rotation = PROHIBITED` và `L342` đang chặn cứng `sourceWorkspace === 'BUSINESS' && targetWorkspace !== 'BUSINESS'` ngay cả khi `dataClassification === 'STANDARD'`.
- `Tools/AgentHarness/src/core/adaptive_usage_watchdog.mjs` (`376` dòng) — đã có `findEarliestFutureResetTimestamp`, `computeAdaptiveBackoffDelay`, `computeNextWatchdogSchedule` (`WAIT_RESOURCE`, `earlyCheckScheduled`, `ordinaryUsageAllowed`, không tự bật Credits).
- `Tools/AgentHarness/src/core/three_way_synchronization.mjs` (`1014` dòng) — còn backlog `RK-032` (cửa sổ TOCTOU hẹp giữa đọc kiểm tra và ghi atomic khi Unity/IDE sửa song song).
- `Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs` (`952` dòng) — chứa tuyến `/api/approvals/cross-provider*` (`L284–289`), tuyến Remote Bridge & PIN/Bearer.
- `Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs` (`5817` dòng) — quản lý đăng ký hồ sơ (`ADV-P2-01`), compliance guards, watchdog & chat resume.
- `Tools/AgentHarness/frontend/src/panels/accounts_and_usage.tsx` (`362` dòng), `approvals_panel.tsx` (`163` dòng), `remote_access.tsx`, `role_routing_matrix.tsx`, `application/desktop_workspace.tsx`, `application/control_center.tsx`, `styles/desktop.css` (`338` dòng).
- `docs/research/2026-12-02-antigravity-tos-faq-q6-pol04-x31-reassessment.md` — bằng chứng HTTP `200` trực tiếp ngày `2026-12-02` từ `antigravity.google/terms`, `antigravity.google/docs/faq`, `antigravity.google/docs/plans`, `policies.google.com/terms`, `one.google.com/terms-of-service`, `openai.com/policies/row-terms-of-use/`.
- `docs/RISK_REGISTER.md` — `RK-032`, `RSK-02`, `RSK-04`, `RSK-09`, `ADV-P2-01`, `ADV-P2-02`.

### 1.2. Bảng Bằng chứng (`C51`)

| Loại | Nguồn | Thực trạng đã xác minh | Sub-wave |
|---|---|---|---|
| code | `server.mjs:40-49, 102` & `antigravity_windows_subsystem_transport.mjs` | Đã có sẵn lõi chạy đa tài khoản Antigravity qua WSL2, nhưng chỉ đọc `antigravity-wsl-profiles.json` khi khởi động và chưa có API/UI khám phá distro WSL2 + hot-reload. | 3.2A (`A1`) |
| code | `provider_compliance_gate.mjs:116-138, 342` | `F-24` đang chặn cứng `BUSINESS -> PERSONAL` kể cả trên dự án `STANDARD`; cổng quota đang gộp `ANY` cho cả Antigravity và Codex. | 3.2A (`F-24` / Quota Gate) |
| code | `approvals_panel.tsx:104-150` & `hypertext_transfer_protocol_controller.mjs:284-289` | UI phê duyệt vẫn gọi `/api/approvals/cross-provider?status=PENDING` dù Owner đã chốt `C1-A` bỏ xoay khác hãng (giữ phân vai đa provider). | 3.2A (`C1-A`) |
| code | `adaptive_usage_watchdog.mjs:18-180` | Đã có thuật toán đặt lịch theo `earliestResetTimestamp`, backoff lũy thừa có jitter và single-flight — tái sử dụng trực tiếp cho tự động đánh thức & tiếp tục checkpoint qua đêm. | 3.2A (Watchdog) |
| risk | `docs/RISK_REGISTER.md:9, 22, 34-35` | Còn mở `ADV-P2-01`, `ADV-P2-02`, `RSK-04` (Remote token hash/TTL/TLS hardening) và `RK-032` (`three_way_synchronization.mjs` TOCTOU). | 3.2A & 3.2B |

---

## 2. Phân rã Phạm vi Chặng 3.2 (`Sub-wave 3.2A` → `Sub-wave 3.2B`)

### Sub-wave 3.2A — Đa tài khoản Antigravity (`A1`), Tách `F-24` vs Quota Gate, `C1-A`, Watchdog Qua Đêm & `ADV-P2-01/02` (`Threat Tier: TIER_C`)

1. **`A1` — Khám phá & Quản lý WSL2 Antigravity qua UI (Hot-Reload):**
   - Bổ sung hàm khám phá chỉ đọc `discoverAntigravityWindowsSubsystemDistributions()` trong `antigravity_windows_subsystem_transport.mjs`: gọi `wsl.exe --list --quiet` (`shell: false`, timeout có trần, lọc distro hệ thống như `docker-desktop*`, hỗ trợ kiểm danh tính bằng `Tools/AgentHarness/scripts/wsl/harness_wsl_identity_probe.py` mà không làm lộ email thô hay token).
   - Bổ sung quản lý bền vững `antigravity-wsl-profiles.json` trong `HARNESS_DATA_DIR` (ghi atomic `.tmp` → `rename`, kiểm trùng distro/`accountDigest`/giới hạn 32 hồ sơ) và **hot-reload trực tiếp vào `orchestration_runtime.mjs`** (cập nhật map `antigravityWindowsSubsystemProfiles` ngay trong bộ nhớ mà không cần restart `server.mjs`).
   - API HTTP mới (đều yêu cầu Bearer Owner + Host Guard):
     - `GET /api/account-profiles/antigravity/wsl-environments` — trả danh sách WSL2 distros phát hiện được trên Windows + trạng thái đã gắn / chưa gắn / kết quả kiểm `accountDigest` (không trả email thô, không trả đường dẫn nhạy cảm ra client ngoài nhãn an toàn).
     - `POST /api/account-profiles/antigravity/wsl-bindings` — gắn 1 WSL2 distro đã đăng nhập Antigravity (tự tạo thư mục hồ sơ cách ly dưới `HARNESS_DATA_DIR/profiles/antigravity-wsl-<slug>`, chạy `harness_wsl_identity_probe.py` lấy `accountDigest`, lưu `antigravity-wsl-profiles.json`, hot-reload và probe live usage `5h/7d` + model).
     - `DELETE /api/account-profiles/antigravity/wsl-bindings/:bindingId` — gỡ binding khỏi `antigravity-wsl-profiles.json` + hot-reload sạch.
   - Nâng cấp hộp thoại **Thêm tài khoản → Antigravity** trong `accounts_and_usage.tsx`:
     - Giữ nút liên kết 1 tài khoản native `Antigravity Windows (agy.exe)` khi chưa liên kết.
     - Bổ sung khu vực **Môi trường WSL2 phát hiện được** (nút làm mới danh sách distro, hiển thị từng distro + user Linux + trạng thái đã gắn/sẵn sàng + nút **Liên kết WSL2** / **Gỡ**), sau khi gắn hiện ngay thẻ tài khoản với live usage `5h/7d` và danh sách model realtime.
   - Giữ cứng `POL-03` (không bao giờ fallback âm thầm sang `agy.exe` Windows khi chạy binding WSL2).

2. **Tách riêng Chính sách Bảo mật Dữ liệu (`F-24`) khỏi Chính sách Tuân thủ Hạn mức Provider + Đóng `ADV-P2-01/02`:**
   - **Trục 1 — Bảo mật dữ liệu (`evaluateDataBoundaryPolicy` trong `provider_compliance_gate.mjs`):**
     - `dataClassification = 'WORK_CONFIDENTIAL'`: **khóa cứng** `targetWorkspace !== 'BUSINESS'` → `403 ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED` (không cho phép ghi đè).
     - `dataClassification = 'STANDARD'` *(mặc định dự án cá nhân của Owner)*: cho phép sử dụng hợp lệ cả workspace `BUSINESS` và `PERSONAL` chính chủ của Owner (không chặn `BUSINESS -> PERSONAL` chỉ vì nhãn `BUSINESS` của gói do chính Owner mua).
   - **Trục 2 — Tuân thủ Hạn mức Provider (`evaluateQuotaPolicy` — tách riêng theo từng hãng `antigravity` và `codex`):**
     - Tách registry compliance thành 2 khóa độc lập:
       - `antigravity|wsl_isolated|PAID|same_provider_quota_auto_rotation`
       - `codex|official_cli|PAID|same_provider_quota_auto_rotation`
     - **Fail-closed nghiêm ngặt theo `OL-2026-12-02-A31`:** Chỉ cho phép tự động xoay dựa trên quota khi chính sách nhà cung cấp của đúng hãng đó đã được xác minh và gắn nhãn `ALLOWED` (`VERIFIED_COMPLIANT` kèm nguồn & hạn kiểm chứng `POL-01`). **Không** dùng `opt-in` hay `jitter` làm điều kiện vượt cổng tuân thủ; loại bỏ hoàn toàn tài khoản `FREE` khỏi vòng xoay tự động.
     - Giữ cứng `POL-02` (`raw_token_extraction = PROHIBITED`) và phân biệt rõ `dataClassification` trên từng dự án (mặc định `STANDARD`, có tùy chọn gắn `WORK_CONFIDENTIAL` ở cấu hình dự án).
   - **Đóng `ADV-P2-01` & `ADV-P2-02`:**
     - Whitelist 6 trạng thái `complianceStatus` ngay tại `registerProfile`/`persistAccountProfile` trong `orchestration_runtime.mjs`.
     - Chuyển `assertChatProfileCompliance` và `assertWorkerProfileCompliance` sang allowlist `['ALLOWED', 'CONDITIONAL']`.
     - Lọc client hồ sơ bị khóa `policyStatus` hoặc `capable === false` trước khi cho phép gửi chat (vẫn giữ backend chặn cứng `403`).

3. **`C1-A` — Bỏ cơ chế xoay khác hãng khi hết quota, GIỮ NGUYÊN phân vai & điều phối đa provider:**
   - Gỡ luồng đề nghị/tiêu thụ xoay khác hãng khi hết quota khỏi UI (`approvals_panel.tsx`, `src/views/panels.js` nếu còn dùng) và khỏi đường tự đề xuất trong `orchestration_runtime.mjs` / `harness_supervisor.mjs`.
   - Route `/api/approvals/cross-provider*` trả `410 ERROR_CROSS_PROVIDER_HANDOFF_REMOVED` (hoặc loại khỏi bảng route điều phối trong khi **giữ nguyên bảng SQLite `cross_provider_approvals` không `DROP TABLE`** để đảm bảo nâng cấp DB `v27 → v28` an toàn).
   - **Bảo toàn 100% phân vai & điều phối đa provider:** `RoleRoutingMatrix`, gán vai trò độc lập giữa `Antigravity` (Orchestrator/Planner) và `Codex` (Executor/QA/CTO), và `preferCrossProviderReview` hoạt động nguyên vẹn.
   - Cập nhật đồng bộ tài liệu: đánh dấu `AC-M4-16 = SUPERSEDED (C1-A · OL-2026-12-02-A31)` trong Plan M4, cập nhật `Q6`/`POL-06` trong Master Plan và cập nhật các bài test Phase 2 tương ứng cho khớp hợp đồng mới.

4. **Adaptive Watchdog & Vận hành Qua Đêm Tự Chủ Tối Đa (Tận dụng `adaptive_usage_watchdog.mjs` hiện hữu):**
   - Nối trọn vẹn `adaptive_usage_watchdog.mjs` vào vòng đời chờ/hồi tài nguyên của `orchestration_runtime.mjs` & `harness_supervisor.mjs`:
     - Khi tài khoản A chạy hết quota (hoặc chạm ngưỡng bảo vệ `10%` của vai mượn Orchestrator A theo `AC-M4-12`): lưu **Checkpoint sạch** (dự án, phiên, lane/vai, ngữ cảnh, trạng thái tệp đã đối soát, bước tiếp theo) và chuyển đúng tác vụ đó vào `WAIT_RESOURCE`.
     - **Phân bổ độc lập đa tài khoản qua đêm:** Các lane/dự án/tác vụ độc lập gắn vào tài khoản chính chủ khác (B, C trên WSL2 hoặc Codex `CODEX_HOME` cô lập) **vẫn tiếp tục chạy song song/nối tiếp xuyên đêm không bị dừng** khi A đang `WAIT_RESOURCE`.
     - **Tự động kiểm tra & tự tiếp tục tại mốc `resetAtUtc`:** Watchdog tự hẹn lịch theo `earliestResetAtUtc` (kèm tối đa 1–2 lần kiểm sớm có jitter, single-flight, backoff khi lỗi mạng `UNKNOWN`, bỏ qua hồ sơ `AUTH_REQUIRED`/`POLICY_SUSPENDED`); ngay khi A xác nhận `LIVE` + `ordinaryUsageAllowed = true` + quota phục hồi, **tự động nạp lại đúng Checkpoint và chạy tiếp tác vụ trên A mà không cần Owner bấm nút**.
     - Chuẩn hóa hàm chọn hồ sơ kế tiếp cùng hãng (`selectNextPaidProfileByPriority`: chỉ gói trả phí, bỏ Free, tôn trọng thứ tự ưu tiên `#1/#2/#3`, khớp model & effort, bảo vệ 10% Orchestrator A) nhưng **bắt buộc đi qua `evaluateQuotaPolicy`** — chỉ chạy tự động khi hãng đó đạt `VERIFIED_COMPLIANT`.

---

### Sub-wave 3.2B — Mobile Bottom Nav 4 Tab, Global Approval Banner, Remote Hardening & `RK-032` (`Threat Tier: TIER_C`)

1. **Mobile-First Bottom Nav 4 Tab & Sửa Layout Mobile (`390×844`):**
   - Mở rộng `desktop_workspace.tsx`, `desktop.css`, `remote_access.tsx` theo đúng quyết định `/grill-me` (`OL-2026-12-02-A10`) và bảng màu **Soft Navy Charcoal Dark / Light Mode** đã chốt:
     - Dưới breakpoint mobile (`<= 768px`): ẩn bố cục 3 cột cứng, hiển thị **Bottom Nav cố định 4 tab** (`Chat`, `Điều khiển / Lanes`, `Tài khoản`, `Cài đặt & Từ xa`) với touch target `>= 44px`, `0` tràn ngang (`scrollWidth <= clientWidth`), khung chat + composer dùng gọn bằng 1 tay.
     - Sửa nút **Sao chép địa chỉ LAN / Tailscale** trong `remote_access.tsx`: hoạt động tin cậy cả trên HTTP non-secure (fallback `textarea` + `document.execCommand('copy')` khi `navigator.clipboard` bị chặn bởi trình duyệt không HTTPS) và phản hồi trạng thái rõ ràng.
2. **Global Approval Banner toàn ứng dụng (Desktop & Mobile):**
   - Thêm thanh **Global Approval Banner** ghim phía trên vùng nội dung trên **mọi màn hình** (Desktop lẫn Mobile) mỗi khi có yêu cầu phê duyệt đang chờ (bản nháp giọng nói, yêu cầu phê duyệt hành động/lệnh — không hiện đề nghị chuyển khác hãng theo `C1-A`).
   - Hiển thị số lượng yêu cầu đang chờ + nút **Mở phê duyệt** nhảy thẳng đến mục duyệt, cập nhật tự động theo SSE/polling có kiểm soát, biến mất ngay khi danh sách rỗng.
3. **Remote Hardening (`RSK-04` / `ADV-03` — `harness_database.mjs`, `harness_engine.mjs`, `hypertext_transfer_protocol_controller.mjs`):**
   - Nâng SQLite `user_version = 28 → 29` (additive, `VACUUM INTO` backup trước nâng cấp, tương thích ngược DB `v27`/`v28`): bảng `remote_access_tokens` lưu **`token_sha256`** (tuyệt đối không lưu raw token trên DB/đĩa), `expires_at_utc` (**TTL bắt buộc**), `revoked_at_utc`, `label`, `created_at_utc` — bền vững danh sách token & lệnh thu hồi qua khởi động lại / hard crash (`ADV-03`).
   - Hỗ trợ **TLS tùy chọn** (`HARNESS_TLS_CERT_PATH` + `HARNESS_TLS_KEY_PATH` cho `https.createServer`), tự kiểm quyền/tệp hợp lệ khi bật, và hiển thị cảnh báo rõ ràng trên `RemoteAccess` khi đang mở LAN qua HTTP không TLS.
   - Giữ và xác minh rate-limit chống brute-force đăng nhập PIN/Secret trên đường Remote.
4. **Đóng `RK-032` (`three_way_synchronization.mjs`):**
   - Thu hẹp tối đa cửa sổ TOCTOU giữa bước đọc đối chiếu và bước ghi atomic: xác minh lại `(size, mtimeNs, SHA-256)` + định danh vật lý tệp (`capturePhysicalPath` / `windows_m4_guard.exe` khi có) ngay sát thao tác thay thế; nếu tệp đích trên Main bị tiến trình ngoài (Unity/IDE) sửa xen vào giữa kiểm tra và ghi → hủy ghi tệp đó an toàn, bảo toàn nguyên vẹn bản sửa tay của Owner và báo rõ `SKIPPED_OWNER_MODIFIED`.

---

### Phạm vi Tệp Dự Kiến (`Allowed Files`)

- **Backend / Core (`Sub-wave 3.2A + 3.2B`):**
  - `Tools/AgentHarness/src/server.mjs`
  - `Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs`
  - `Tools/AgentHarness/scripts/wsl/harness_wsl_identity_probe.py` *(bổ sung CTO R3 `AC-3.2-01`: đọc `~/.config/antigravity/credential-user-scope` khi có `~/.gemini/antigravity-cli/antigravity-oauth-token` mà không đọc raw OAuth token)*
  - `Tools/AgentHarness/src/core/provider_compliance_gate.mjs`
  - `Tools/AgentHarness/src/core/adaptive_usage_watchdog.mjs`
  - `Tools/AgentHarness/src/core/harness_supervisor.mjs`
  - `Tools/AgentHarness/src/core/worker_supervisor.mjs` *(bổ sung Gate 7: guard Worker `ADV-P2-01` & transport per-profile)*
  - `Tools/AgentHarness/src/core/three_way_synchronization.mjs`
  - `Tools/AgentHarness/src/core/rollback_journal.mjs` *(bổ sung QA R1 `F-02`: rollback sạch nhánh guarded `CONFLICT_LATE_DRIFT` trước retire/publish)*
  - `Tools/AgentHarness/src/core/instance_lock.mjs` *(bổ sung QA R1 `F-01`: công bố & xác minh `https://` cho CLI khi bật TLS)*
  - `Tools/AgentHarness/src/models/harness_database.mjs` *(nâng thống nhất `v28 → v29` additive: `projects.data_classification` + `remote_access_tokens`)*
  - `Tools/AgentHarness/src/models/harness_engine.mjs`
  - `Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs`
  - `Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs` *(bổ sung Gate 7: transport per-profile, gỡ `C1-A`, allowlist 6 trạng thái)*
  - `Tools/AgentHarness/src/models/orchestration/chat_stream_runner.mjs` *(bổ sung Gate 7: khôi phục checkpoint `MID_RUN_PAUSED` & single-flight resume)*
  - `Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs`
  - `Tools/AgentHarness/src/controllers/remote_access.mjs` *(bổ sung Gate 7: TLS trên listener LAN & URL/QR scheme)*
  - `Tools/AgentHarness/scripts/clean_room_smoke_test.mjs` *(bổ sung Gate 7: cập nhật fixture `F-24` `WORK_CONFIDENTIAL`)*
- **Frontend (`Tools/AgentHarness/frontend/src/`):**
  - `application/desktop_workspace.tsx`, `application/control_center.tsx`
  - `chat/chat_composer.tsx` *(bổ sung Gate 7: lọc client `policyStatus`/`capable` cho `ADV-P2-02`)*
  - `panels/accounts_and_usage.tsx`, `panels/approvals_panel.tsx`, `panels/remote_access.tsx`
  - `contracts/account_usage.ts`, `contracts/workspace_state.ts`
  - `styles/desktop.css` (và build `Tools/AgentHarness/frontend/dist/`)
  - *(Legacy view nếu còn bị test cũ tham chiếu)* `Tools/AgentHarness/src/views/panels.js`, `Tools/AgentHarness/src/controllers/browser/chat_controller.js`, `Tools/AgentHarness/src/controllers/browser/workspace_controller.js` (`ADV-P2-02` / `C1-A`)
- **Tests:**
  - *(Mới)* `Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs`
  - *(Mới)* `Tools/AgentHarness/test/test_phase3_mobile_and_approval_banner_playwright.mjs`
  - *(Cập nhật khớp `F-24`/`C1-A`/`v29`)* `test_phase0_provider_containment.mjs`, `test_phase2_compliance_and_providers.mjs`, `test_phase2_global_pool_and_playwright_ui.mjs`, `test_harness_end_to_end.mjs`, `test_orchestration.mjs`, `test_live_chat_and_file_difference_endpoints.mjs`, `test_phase1b_sqlite_performance_portable.mjs`, `test_phase3_chat_message_deltas.mjs`, `test_user_experience_endpoints.mjs`, `test_phase3_desktop_contracts.mjs`, `test_phase3_desktop_playwright.mjs`
- **Docs đồng bộ sau nghiệm thu:** `docs/STATUS.md`, `docs/CONTEXT_CONTINUITY.md`, `docs/RISK_REGISTER.md`, `docs/plans/2026-12-01-plan-harness-reform-master-plan.md`, `docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md`, `docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-2.md`.
- **TUYỆT ĐỐI KHÔNG CHẠM:** 4 tệp `X31–X33` (`AGENTS.md`, `.agents/rules/team-workflow.md`, `.agents/skills/agent-orchestrate/SKILL.md`, phần lịch sử `docs/owner-log/2026-12.md`), hồ sơ `X29-A`, `Tools/AIControlPlane/br026_legacy_baseline.json`, và `docs/owner_review/2026-12-02-phase3-hybrid-ux-prototype.html`.

---

## 3. Phản biện 5 Giai đoạn (`CE-03`)

1. **Biên dịch & phụ thuộc:** Giữ nguyên Node.js 24 ESM + React/TypeScript/Vite build tĩnh (`0 node_modules` trên Windows Portable, `cacheDir` đặt ở root `node_modules/.vite`, `vite build --configLoader native`), giữ khóa `typescript@5.9.3`, `0` lỗi `tsc --noEmit`, `0` nợ mới `BR-026`.
2. **Dữ liệu serialize & migration:** SQLite `v28 → v29` hoàn toàn additive (`CREATE TABLE IF NOT EXISTS remote_access_tokens`, giữ nguyên bảng `cross_provider_approvals` không `DROP TABLE`); `antigravity-wsl-profiles.json` ghi nguyên tử (`.tmp` → `rename`) trong `HARNESS_DATA_DIR`, kiểm schema chặt trước khi nạp hot-reload.
3. **Runtime & tài nguyên:** Khám phá WSL2 chỉ gọi `wsl.exe --list --quiet` (`shell: false`, timeout trần ngắn, không tự khởi chạy distro chưa bật nếu không được Owner bấm gắn); `Adaptive Watchdog` dùng single-flight + lịch `resetAtUtc`, không tạo vòng lặp `setInterval` 30s đốt CPU/CLI; khi đóng server dọn sạch timer watchdog.
4. **Authority & Bảo mật (`TIER_C`):**
   - `F-24` tách đúng 2 trục: `WORK_CONFIDENTIAL` vẫn chặn cứng `BUSINESS → PERSONAL` (`403`, không thể ghi đè); `STANDARD` mở workspace `Business` & `Personal` chính chủ.
   - Quota auto-rotation giữ fail-closed theo từng hãng cho đến khi có bằng chứng xác minh chính sách (`VERIFIED_COMPLIANT`), không dùng opt-in/jitter làm bằng chứng tuân thủ, loại bỏ Free.
   - Remote token chỉ lưu `SHA-256` hash + TTL bắt buộc + bền vững qua restart; `RK-032` không bao giờ đè file Owner sửa song song; `scan_secrets.mjs` bắt buộc `0/0`.
5. **Bảo trì & mở rộng:** Tái sử dụng 100% module hiện hữu (`antigravity_windows_subsystem_transport.mjs`, `provider_compliance_gate.mjs`, `adaptive_usage_watchdog.mjs`, `three_way_synchronization.mjs`), chia đúng 2 Sub-wave `3.2A` → `3.2B` dễ kiểm chứng độc lập, không tạo subsystem song song.

---

## 4. Tiêu chí Nghiệm thu Đo được (`CE-09` & Cưỡng chế Phase 1A Đa Stack)

Mọi AC bắt buộc dưới đây đều phải đi qua **`node Tools/AIControlPlane/acceptance_evidence_gate.mjs --verify-artifacts`** với raw log thật trên đĩa khớp SHA-256 trước khi ký `QA_PASS` / `CTO_APPROVE`.

| AC | Sub-wave | Hành vi đo được | `requiredEnvironment` | `requiredVerifierKinds` | Ngưỡng đạt |
|---|---|---|---|---|---|
| **`AC-3.2-01`** (`A1` WSL2 UI & Hot-Reload) | 3.2A | API/UI phát hiện WSL2 distros trên Windows thật, gắn/gỡ nhiều binding Antigravity lưu `antigravity-wsl-profiles.json` nguyên tử và hot-reload không cần restart server; giữ cứng `POL-03` cấm fallback Windows `agy.exe`. | `REAL_RUNTIME` | `WEB_BROWSER`, `CLI_PROCESS`, `BACKEND_STORAGE` | Phát hiện đúng distro WSL2 trên máy thật; gắn 2+ binding cô lập không trùng `accountDigest` hiện ngay trên UI (và tồn tại sau F5/restart); sai `accountDigest` hoặc `/mnt/*` bị chặn cứng; `0` fallback Windows. |
| **`AC-3.2-02`** (Tách `F-24` vs Quota Gate + `ADV-P2-01/02`) | 3.2A | Dự án `STANDARD` cho dùng cả workspace `Business` và `Personal` chính chủ; dự án `WORK_CONFIDENTIAL` chặn cứng `BUSINESS → PERSONAL` (`403`); Quota auto-rotation tách riêng `antigravity` vs `codex`, fail-closed khi chưa `VERIFIED_COMPLIANT` (không nhận opt-in/jitter thay bằng chứng tuân thủ), loại Free; đóng `ADV-P2-01/02`. | `REAL_RUNTIME` | `BACKEND_STORAGE`, `WEB_BROWSER` | Ma trận đối kháng 100% PASS: `STANDARD` Business+Personal hợp lệ (`200`), `WORK_CONFIDENTIAL` `BUSINESS → PERSONAL` (`403`), opt-in/jitter không vượt được Quota Gate chưa xác minh (`403`/`429`), tài khoản Free bị loại khỏi auto-rotation, allowlist 2 guard & client lọc `policyStatus` khóa PASS. |
| **`AC-3.2-03`** (`C1-A` Bỏ xoay khác hãng, giữ đa provider) | 3.2A | Gỡ luồng xoay/duyệt khác hãng khi hết quota khỏi UI & runtime (`AC-M4-16 = SUPERSEDED`), nhưng giữ nguyên phân vai & điều phối đa provider (`RoleRoutingMatrix`, Orchestrator Gemini + Executor/QA/CTO Codex). | `REAL_RUNTIME` | `WEB_BROWSER`, `BACKEND_STORAGE` | UI `ApprovalsPanel` không còn thẻ/yêu cầu cross-provider failover; `RoleRoutingMatrix` vẫn gán & lưu bền vững qua F5 các vai trò đa provider (`antigravity` + `codex`). |
| **`AC-3.2-04`** (Watchdog Qua Đêm Tự Chủ) | 3.2A | Khi Acc A vào `WAIT_RESOURCE`, các lane/tác vụ độc lập trên Acc B/C vẫn tiếp tục chạy; Watchdog hẹn đúng `earliestResetAtUtc` (không spam 30s) và tự động nạp lại đúng Checkpoint chạy tiếp trên A ngay khi A hồi (`LIVE` + `ordinaryUsageAllowed = true`). | `MOCK_ALLOWED` *(cho đồng hồ reset)* + `REAL_RUNTIME` *(cho chạy trên server thật)* | `BACKEND_STORAGE`, `CLI_PROCESS` | Ca mô phỏng thời gian xác nhận: lane B chạy song song không bị chặn khi A `WAIT_RESOURCE`; đến mốc `resetAtUtc`, Watchdog tự probe 1 lần (single-flight) và tự chạy tiếp đúng Checkpoint A; lỗi mạng `UNKNOWN` backoff không tự bật Credits; `AUTH_REQUIRED`/`POLICY_SUSPENDED` được bỏ qua an toàn. |
| **`AC-3.2-05`** (Mobile Bottom Nav `390×844` & Copy LAN) | 3.2B | Trên viewport Mobile `390×844` (Microsoft Edge ngoài sandbox, Dark + Light Mode), hiển thị Bottom Nav 4 tab không tràn ngang, touch target `>= 44px`, chuyển tab mượt, nút Copy LAN/Tailscale hoạt động cả trên HTTP non-secure. | `REAL_RUNTIME` | `WEB_BROWSER` | Playwright Edge `390×844` trên `server.mjs` thật & Portable PASS: `scrollWidth <= clientWidth`, `4/4` tab Bottom Nav bấm thật hoạt động, Copy LAN không ném exception trên HTTP `127.0.0.1`, ảnh PNG Mobile Dark/Light khớp hệ màu Soft Navy Charcoal/Light Mode. |
| **`AC-3.2-06`** (Global Approval Banner toàn app) | 3.2B | Khi có yêu cầu phê duyệt chờ xử lý (vd voice draft/approval), Global Approval Banner hiện trên mọi màn hình (Desktop `1440×900` & Mobile `390×844`), bấm nhảy đúng mục phê duyệt và biến mất sau khi duyệt/từ chối. | `REAL_RUNTIME` | `WEB_BROWSER` | Playwright Edge Desktop + Mobile kiểm trực tiếp từ thao tác tạo pending → banner hiện ở màn Chat & Accounts → bấm mở & xử lý → banner biến mất, `0` lỗi console/HTTP. |
| **`AC-3.2-07`** (Remote Hardening `RSK-04`/`ADV-03`) | 3.2B | Token Remote lưu dạng `SHA-256` hash trong SQLite `v29` kèm TTL bắt buộc; danh sách token & trạng thái thu hồi bền vững sau restart/crash; tùy chọn TLS hoạt động & cảnh báo khi mở LAN HTTP không TLS; brute-force PIN bị chặn. | `REAL_RUNTIME` | `BACKEND_STORAGE`, `WEB_BROWSER` | Kiểm đọc trực tiếp file DB `v29`: `0` raw token plaintext trên đĩa; token hết TTL trả `401`; token đã thu hồi vẫn bị từ chối `401` sau khi tắt/mở lại `server.mjs`; nâng cấp từ DB `v28 → v29` nguyên vẹn `100%`. |
| **`AC-3.2-08`** (Đóng `RK-032` TOCTOU) | 3.2B | Ca đối kháng chen sửa tệp trên Main đúng giữa kiểm tra và ghi trong `three_way_synchronization.mjs` bị phát hiện và bảo vệ nguyên bản sửa tay (`SKIPPED_OWNER_MODIFIED`). | `REAL_RUNTIME` | `BACKEND_STORAGE`, `DESKTOP_APP` | Test hồi quy đối kháng `RK-032` chứng minh `0` lần ghi đè bản sửa tay của Owner và nhật ký rollback nguyên vẹn. |
| **`AC-3.2-09`** (Full Regression, Portable & Phase 1A Gate) | Toàn Chặng 3.2 | Toàn bộ test hồi quy + strict unmocked UI audit + Clean-Room Portable `0 node_modules` (trùng `packageSha256` với Playwright Edge Portable) + `tsc --noEmit` + JSCC (`0` blocker, `0` nợ mới `BR-026`) + `scan_secrets` (`0/0`) + CLI `--verify-artifacts` GREEN + Hướng dẫn UAT Markdown. | `REAL_RUNTIME` | `WEB_BROWSER`, `CLI_PROCESS`, `BACKEND_STORAGE`, `PORTABLE_PACKAGE` | `100%` offline suites PASS, strict unmocked audit PASS, Clean-Room & Edge Portable trùng `packageSha256`, `acceptance_evidence_gate.mjs --verify-artifacts` `exit 0`, xuất `docs/owner_review/2026-12-02-huong-dan-nghiem-thu-phase-3-stage-3-2.md`. |

### Danh mục `UAT_PENDING · OWNER-ONLY` (Trung thực — Không tuyên bố đã kiểm tự động)
1. **OAuth đăng nhập thật trong WSL2 distro mới** (Owner tự hoàn tất đăng nhập Google trong terminal/trình duyệt WSL2 đối với tài khoản chưa từng đăng nhập).
2. **Thao tác trên điện thoại thật qua mạng 4G + Tailscale** (`Q2` — Playwright chỉ kiểm Mobile viewport `390×844` trên loopback `127.0.0.1`, không thay thế điện thoại thật).
3. **`F-05` bấm chuột chọn thư mục trên hộp thoại Windows native** (`IDE-07` — đã chứng minh `#32770` + `MainWindowHandle != 0` nhưng thao tác chọn bằng chuột thuộc Owner).

---

## 5. Bảng Phân bổ Agent / Model / Effort (`OL-2026-12-02-A11..A13` & `CPG-02`)

*(Bắt buộc chạy `probeCodexUsageLive` xác nhận `ordinaryUsageAllowed: true` trước mỗi lượt Codex; cấm Codex tự mở `msedge.exe`, `chrome.exe`, Playwright hoặc WSL trong sandbox Windows.)*

| Bước | Vai trò | Provider / Model / Effort | Fast 1.5x | Ghi chú kiểm soát |
|---|---|---|---|---|
| **Điều phối & Host Verify** | **ORCHESTRATOR** | Gemini Antigravity (`gemini-4-neon high`) | — | Chạy Playwright Microsoft Edge ngoài sandbox (Desktop `1440×900` + Mobile `390×844`), soi PNG trực tiếp, chạy Clean-Room Portable, strict unmocked audit, CLI `--verify-artifacts`, và xuất Hướng dẫn UAT Markdown. |
| **Gate 7 (tùy chọn rà nhanh)** | **RESEARCHER** | Codex (`gpt-6.2-astra medium`, read-only) | `ON` | Rà rủi ro migration `v28 → v29`, `F-24`/`C1-A` test impact và `RK-032` TOCTOU trước khi cấp quyền ghi. |
| **Triển khai 3.2A** | **EXECUTOR** | Codex (`gpt-6.2-sol high`) | `ON` | `A1` WSL2 UI/hot-reload + tách `F-24` vs Quota Gate + `C1-A` + Watchdog tự chủ + `ADV-P2-01/02` + unit/integration tests. |
| **Triển khai 3.2B** | **EXECUTOR** | Codex (`gpt-6.2-sol high`) | `ON` | Mobile Bottom Nav 4 tab + Copy LAN + Global Approval Banner + Remote Hardening `v29` + `RK-032` + tests + build `dist/`. |
| **Kiểm định độc lập** | **QA TESTER** | Codex (`gpt-6.2-astra medium`, read-only) | `ON` | Chủ động tìm lỗi ngoài danh sách Executor (theo luật đã siết ở R8), rà AC/Evidence Gate `--verify-artifacts`, ký `QA_PASS` trên đúng SHA-256 manifest. |
| **Phê duyệt kỹ thuật** | **CTO** | Codex (`gpt-6.2-astra high`, read-only) | `ON` | Chấm `G1–G10`, tự kiểm ảnh PNG Desktop + Mobile, rà `F-24`/Quota Gate/`RK-032`/Remote token hash, ký `CTO_APPROVE`. |
