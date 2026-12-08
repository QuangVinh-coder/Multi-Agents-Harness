# Khảo sát Tích hợp Multi-Agents-Harness trên nền Agent Orchestrator

- **Ngày khảo sát:** 2026-12-08
- **Repo Harness gốc (chỉ đọc, bảo toàn nguyên working tree):** `D:\Multi-Agents-Harness` · nhánh `collab/harness-wip-2026-12-08` · HEAD `090a945` (`OL-2026-12-08-C03..C04`)
- **Repo thử nghiệm:** `D:\Harness-Orchestrator-Lab` · nhánh `spike/harness-integration`
- **Commit upstream đã ghim:** `3bb5062fc20b2333f6114b79158c98ac6b9982b0` (`https://github.com/OrchestratorInc/agent-orchestrator`)
- **Giấy phép upstream:** `Apache-2.0` ([LICENSE](../../LICENSE))

---

## 1. Xác minh bản gốc & Lỗi nền ghi nhận trên Windows

- **Go toolchain:** `go.work` và `backend/go.mod` yêu cầu `go >= 1.27.4` (máy có sẵn `go1.26.3`, cần `GOTOOLCHAIN=auto` để tải `go1.27.4`).
- **Build Go backend:** `go build -o ao-spike.exe ./cmd/ao` -> **PASS (`exit 0`)**.
- **Chạy daemon cô lập (`AO_DATA_DIR`, `AO_PORT=13102`, `AO_RUN_FILE`):** `POST /api/v1/projects` (`demo-repo`), `PATCH /api/v1/settings/account-handoff` (`enabled: true`), `GET /api/v1/settings` (`accountHandoff: true`), `GET /api/v1/sessions`, `GET /api/v1/usage/report?days=7`, `GET /api/v1/usage/limit-windows`, `GET /api/v1/agents` đều trả **`200 OK`**.
- **Frontend:** `frontend/npm ci` cần cài kèm `packages/product-ui/npm ci` và `npm run build` (`78ms`) trước khi chạy `tsgo --noEmit` -> sau khi cài đủ, `npm run typecheck` đạt **`exit 0`** và `vite build --config vite.renderer.config.ts` hoàn tất **`9.613` modules (`1m 51s`)**.
- **Lỗi nền Windows phát hiện qua `go test`:**
  1. `internal/adapters/agentaccount`: `TestAgyPrepareSharesHistoryNotLogin` và `TestAgyPrepareLetsACPFindTheSignIn` **FAIL** vì `linkShared` gọi `os.Symlink` cần **Windows Developer Mode** hoặc quyền Admin (`A required privilege is not held by the client`).
  2. `internal/service/chat`: `handoff_history_files_test.go` **FAIL** trên Windows vì dựng đường dẫn chứa ký tự `:` (`...\.factory\sessions\C:`).

---

## 2. Ma trận Nghiệp vụ Harness ↔ Orchestrator

| Nghiệp vụ Multi-Agents-Harness | Upstream (`agent-orchestrator`) đã có gì | Quyết định (Dùng lại / Tích hợp / Chuyển sau) | Nguồn dữ liệu | Cách kiểm |
|---|---|---|---|---|
| **Giao việc Orchestrator, phân vai 9 role, điều phối đa-agent & làn cách ly** | Có Orchestrator session, parallel worker sessions trong git worktree (`SessionsBoard.tsx`), chat + terminal UI. Chưa có ma trận 9 vai (`ORCHESTRATOR..COMMENTER`), `model-policy.json` và dependency lane kiểu Harness. | **Dùng lại** cơ chế worktree & worker session của Go daemon; **Tích hợp** lớp phân vai (`model-policy.json`) và `RoleRoutingMatrix` từ Harness hoặc qua bridge API nhỏ. | Go SQLite (`sessions`, `projects`) + `.agents/config/model-policy.json`. | Chạy daemon cô lập -> mở project -> tạo task/worker -> kiểm `sessions` & phân vai. |
| **Grant / Phê duyệt (`Approvals`), QA/CTO Gates & Bằng chứng đúng revision** | Có cơ chế grant action (`internal/cli/access.go`), reviewer agent trên PR và nút approve/merge PR GitHub. Chưa có chuỗi Gate 0–7, `QA_PASS` / `CTO_APPROVE` khóa SHA-256 manifest, `5-Strategy Ledger` (`BR-024`) và `--verify-artifacts`. | **Tích hợp** cổng kiểm định Harness (`acceptance_evidence_gate`, `company_merge`, `remediation_attempt_ledger`) như tầng kiểm soát riêng trên mỗi task trước khi cho phép tích hợp. | SQLite + artifact SHA-256 manifest + `docs/reviews/`. | Chạy test hợp đồng gate + kiểm một phê duyệt thử cập nhật trạng thái Board. |
| **Trạng thái Board 4 cột (`Working`, `Needs you`, `In review`, `Ready to merge`)** | Có sẵn Board 4 cột (`SessionsBoard.tsx`, `session-presentation.ts`), gom thẻ theo trạng thái session, PR, CI và review. | **Dùng lại** giao diện Board; **Tách rạch ròi** 2 nhãn trạng thái: **"PR có thể merge"** (CI + GitHub review của upstream) vs **"Đủ gate để tích hợp"** (khóa SHA-256 + `QA_PASS` + `CTO_APPROVE` của Harness). | `workspace` sessions + PR/CI metadata + Harness gate status. | Kiểm phân loại card ở cả 2 chế độ (PR GitHub & task nội bộ Harness). |
| **Đổi tài khoản, Hạn mức (`5h/7d`), Xoay tự động (`AccountHandoff`)** | Có sẵn bể tài khoản Codex / Claude / Agy, đọc hạn mức `5h/7d`, thanh meter & `Move to another account at a usage limit` (`account_handoff.go`, `agentaccounts/service.go`). | **Dùng lại** luồng cho Codex; **Bắt buộc sửa adapter Antigravity** để tuân thủ `POL-02`/`POL-03` và bổ sung thứ tự ưu tiên + khóa chính sách theo hãng của Harness. | `AgentAccounts` (`codex`, `agy`), `LimitWindows` thật. | Đọc mã + `go test` cô lập + kiểm runtime không đọc tệp token (`os.read == 0`). |
| **Lịch sử chat, chọn Model/Effort, Usage & Biểu đồ (`Spend / Limits / Windows`)** | Có sẵn `ChatWorkspace`, chọn model/effort, `UsageView.tsx` + `UsageSpend.tsx` + `UsageChart.tsx` đọc dữ liệu thật từ `/api/v1/usage/report` và `/api/v1/usage/limit-windows`. | **Dùng lại** UI Usage + Chart + Settings của upstream; chỉ hiển thị số liệu từ daemon thật (thiếu dữ liệu giá/token thì hiện trạng thái chưa có số liệu). | `/api/v1/usage/report`, `/api/v1/usage/limit-windows`, `/api/v1/settings`. | Kiểm filter ngày/dự án/model và đối chiếu tổng trên biểu đồ với JSON `/api/v1/usage/report`. |
| **Truy cập từ xa, Web/Mobile & Windows Portable (`0 node_modules`)** | Có daemon HTTP loopback, remote hosts, Expo mobile (`packages/mobile`), Electron Forge + Go + Vite + `better-sqlite3` (cần native/Node runtime khi dev). | **Chuyển sau / Cần Owner quyết:** Electron nặng hơn Tauri + WebView2 và `frontend/package.json` dùng `better-sqlite3` nên khó giữ đúng tiêu chí **Windows Portable `0 node_modules`**, đồng thời web LAN/QR/PWA gọn của Harness khác với Electron + Expo của upstream. | `frontend/package.json`, `packages/mobile`, `Tools/AgentHarness/scripts/package_windows.mjs`. | Đối chiếu dung lượng đóng gói & kiểm kịch bản chạy không `node_modules`. |

---

## 3. Kiểm tra cơ chế xoay tài khoản (`Move to another account at a usage limit`)

### A. Phân tách bằng chứng theo cấp độ
- **Bằng chứng đọc mã (`Code Inspection`):**
  - UI bật/tắt nằm tại `frontend/src/renderer/components/settings/AgentAccountsSection.tsx:541-566` (`AccountHandoffRow`), gọi `PATCH /api/v1/settings/account-handoff` (`enabled: boolean`).
  - Backend điều phối nằm tại `backend/internal/service/chat/account_handoff.go:95-505` và chọn đích tại `backend/internal/service/agentaccounts/service.go:1489-1539` (`HandoffTarget`).
  - Phạm vi hãng hỗ trợ (`backend/internal/domain/agent_account.go:24-34`): `AgentAccountProviderFor` hỗ trợ **`claude-code`**, **`codex`** và **`agy`**.
- **Bằng chứng test giả lập (`Go Unit/Service Tests`):**
  - `go test ./internal/service/agentaccounts/... -run "TestAgy|TestHandoff"`: **PASS (`0.396s`)** — xác minh `TestAgyAccountsSignInInTheirFolderAndReadTheirLimits` và `TestHandoffTarget` chọn tài khoản còn chỗ (`room > 0`), từ chối khi hạn mức không đọc được.
  - `go test ./internal/service/chat/... -run "TestAccountHandoff|TestMoveUsageLimited|TestUsageLimit"`: **PASS (`30.258s`)** — xác minh cơ chế claim turn lỗi `UsageLimit`, chuyển session qua `StartAccountTransition`, retry đúng 1 lần và fallback sang `SetTurnAutoResume(..., true)` khi hết acc phù hợp.
- **Bằng chứng runtime thật (`Isolated Daemon`):**
  - Đã bật/tắt thành công `accountHandoff` thật trên `ao-spike.exe daemon` qua `PATCH /api/v1/settings/account-handoff` và đọc lại qua `GET /api/v1/settings` (`accountHandoff: true`).
  - Chưa test với tài khoản Codex/Antigravity thật vì chưa được cấp quyền đốt quota thật trên bản lab.

### B. So sánh chi tiết với nghiệp vụ Harness
1. **Opt-in:** Upstream mặc định `false` (`AccountHandoffRow`), khớp yêu cầu opt-in của Harness. Tuy nhiên upstream **gộp chung 1 công tắc** cho mọi hãng thay vì tách riêng từng hãng (`Codex` vs `Antigravity`) và chưa kiểm `VERIFIED_COMPLIANT` / phân loại `BUSINESS` vs `FREE` như Harness.
2. **Cách chọn tài khoản:** Upstream chọn tài khoản cùng hãng có **`HandoffHeadroom` cao nhất** (`service.go:1528-1532`), bỏ qua `Device()` và `PerToken()` (API key). Harness ưu tiên **thứ tự xếp hạng do Owner ghim** và loại trừ `FREE`.
3. **Giữ phiên & gửi lại lượt:** Upstream dùng `StartAccountTransition(..., SessionInterfaceTransitionDrain)` để chuyển session an toàn rồi gọi `retryAccountHandoffTurn` **tối đa 1 lần** (`account_handoff.go:279-281`); nếu acc mới vẫn chạm limit thì dừng ở `stayOnAccount`.
4. **Hết tài khoản phù hợp:** Upstream gọi `armUsageLimitFallback` -> bật `SetTurnAutoResume` chờ tới giờ reset của chính tài khoản hiện tại (`account_handoff.go:481-497`).

---

## 4. Rà Adapter Antigravity (`agy`) & Xung đột `POL-02` / `POL-03`

- **Bằng chứng xung đột trực tiếp trong mã upstream:**
  - `backend/internal/adapters/agentaccount/agy_folders.go:25, 65`: ép `AGY_CLI_FORCE_FILE_TOKEN_STORAGE="true"` và lưu token tại `<GEMINI_HOME>/<dir>/antigravity-oauth-token`.
  - `backend/internal/adapters/agentaccount/agy_folders.go:112-141` (`readAgySignIn`): gọi `os.ReadFile` trực tiếp vào tệp `antigravity-oauth-token`, kiểm `refresh_token`/`access_token` và giải mã JWT `id_token` lấy email.
  - `backend/internal/adapters/agentaccount/agy_folders.go:170-204` (`Prepare`): dùng `os.Symlink` chia sẻ `conversations`, `brain`, `settings.json` từ `DeviceHome` (gây lỗi thiếu quyền symlink trên Windows khi chưa bật Developer Mode).
- **Đối chiếu chính sách Harness (`POL-02` / `POL-03`):**
  - **Vi phạm `POL-02`:** Harness cấm tuyệt đối đọc tệp token/OAuth (`antigravity-oauth-token`, `oauth_creds.json`), yêu cầu `os.read == 0`.
  - **Vi phạm `POL-03`:** Harness tách đa tài khoản Antigravity qua từng distro **WSL2 Linux cô lập** (dùng `agy` chính thức trong WSL2) và cấm fallback sang `agy.exe` Windows.
- **Phương án khắc phục nếu giữ nền Orchestrator:** Thay `readAgySignIn` và `Prepare` trong `agy_folders.go` bằng probe chính thức `agy --print /usage --output-format json` / `agy models` trong hồ sơ WSL2 cô lập (không đọc `antigravity-oauth-token`, không phụ thuộc symlink Windows Developer Mode).
