# Báo cáo Spike Thực nghiệm Nhà cung cấp — Phase 2 (`RSK-07`, `RSK-09`, `ACC-02`, `POL-03`)

- **Ngày thực nghiệm:** `2026-12-02`
- **Nguyên tắc tuân thủ (`POL-10`):** Toàn bộ phép đo đều **0 lượt suy luận (0 quota burned)**, không chạm thư mục đăng nhập cá nhân thật của Owner, không trích xuất raw OAuth token (`POL-02`).

---

## 1. Spike 1 — Codex Multi-Workspace Phương án A vs Phương án B (`RSK-07`, `ACC-02`, `ACC-03`)

- **Phiên bản CLI thực nghiệm:** `codex-cli 0.170.0` (`codex.exe` `win32-x64`).
- **Thao tác thực nghiệm không đốt quota:**
  1. Xuất JSON Schema chính thức bằng `codex app-server generate-json-schema` (cả chế độ thường và `--experimental`):
     - Xác nhận đủ **20 `PlanType`**: `free`, `go`, `plus`, `pro`, `prolite`, `promax`, `team`, `self_serve_business_prolite`, `self_serve_business_usage_based`, `business`, `ent26`, `enterprise_cbp_automation`, `enterprise_cbp_usage_based`, `enterprise`, `edu`, `edu_plus`, `edu_pro`, `sci`, `sci_plus`, `unknown`.
     - Xác nhận cấu trúc `GetAccountRateLimitsResponse` có `accountId`, `ordinaryUsageAllowed`, `rateLimits`, `rateLimitsByLimitId`, `credits`, `spendControlReached`, `rateLimitReachedType`.
     - Xác nhận `ModelListResponse` cung cấp `supportedReasoningEfforts`, `defaultReasoningEffort`, `serviceTiers`, `additionalSpeedTiers`.
     - Xác nhận `accountSession/list` và `accountSession/switch` xuất hiện trong schema `--experimental`, nhưng tài liệu `AccountSessionsSwitchParams` xác nhận chuyển phiên sẽ tác động trên toàn bộ phiên của `app-server` dùng chung (`RSK-07`).
  2. Chạy thật `discoverCodexWorkspacesSafe()` trên thư mục `CODEX_HOME` tạm rỗng với binary `codex.exe 0.170.0` kèm `initialize.capabilities.experimentalApi = true`:
     - **Kết quả thực tế:** `codex.exe 0.170.0` trả lỗi JSON-RPC:
       `Invalid request: unknown variant 'accountSession/list'` (endpoint thử nghiệm chưa được bật trong bản phát hành runtime Windows `0.170.0`).
- **Quyết định kiến trúc (`ACC-02` / `RSK-07`):**
  - **Không** đánh dấu Phương án A đạt cho chạy đồng thời từ 1 lần đăng nhập.
  - `codex_workspace_discovery.mjs` ưu tiên kiểm tra `accountSession/list` trên một tiến trình `app-server` cô lập riêng theo `authDir`; khi binary hiện hành chưa hỗ trợ (như `0.170.0` Windows), tự động trả chế độ **`OPTION_B_SEPARATE_MANAGED_SIGN_IN`** minh bạch (đăng nhập từng workspace vào thư mục `CODEX_HOME` và tiến trình `app-server` cô lập riêng, tuyệt đối không sao chép raw OAuth token `POL-02`).
  - Định danh hồ sơ chuẩn hóa theo `(provider, canonicalUserId, workspaceId)` (`ACC-03`), kèm cảnh báo `sharedAllowanceWarning` khi nhiều workspace thuộc cùng một tài khoản OpenAI.

---

## 2. Spike 2 — Antigravity `--app_data_dir` & WSL Isolation (`RSK-09`, `POL-03`)

- **Phiên bản CLI thực nghiệm:** `agy.exe 1.5.21` (`C:\Users\Vinh\AppData\Local\agy\bin\agy.exe`) + WSL2 trên Windows.
- **Thao tác thực nghiệm không đốt quota:**
  1. Thử `agy --app-data-dir <abs>` → thoát mã `2`: `flags provided but not defined: -app-data-dir`.
  2. Thử `agy --app_data_dir <abs>` → thoát mã `1`: `must not be absolute` (`SetAppDataRelDir` chỉ nhận tên thư mục tương đối dưới `~/.gemini/`).
  3. Thử `agy --app_data_dir harness-spike-rel-probe models` (tên tương đối mới hoàn toàn, đã xóa sạch sau khi đo):
     - **Kết quả thực tế:** Thoát mã `0`, tạo `%USERPROFILE%\.gemini\harness-spike-rel-probe` (`brain`, `cache`, `conversations`, `jetski_state.pbtxt`), **nhưng vẫn dùng chung phiên đăng nhập Google của user Windows hiện tại** và trả nguyên 20 biến thể model (8 model gốc: `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`, `claude-opus-5-5`, `claude-sonnet-5-5`, 3 bản `Orchestrator`).
  4. Kiểm tra dung lượng thực tế WSL trên máy: `3` tệp `ext4.vhdx` có dung lượng `2.79 GB`, `2.51 GB`, `2.48 GB` (~`7.78 GB` đang tồn tại; 4 distro ~`10 GB`).
- **Quyết định kiến trúc (`RSK-09` / `POL-03`):**
  - `--app_data_dir` trên Windows **KHÔNG cách ly được kho đăng nhập đa tài khoản Antigravity**. Do đó **WSL2 isolation tiếp tục là bắt buộc** cho đa tài khoản Antigravity.
  - **Không** tự động fallback về `agy.exe` Windows khi máy đã cấu hình hồ sơ WSL (`antigravity_windows_subsystem_transport.mjs` & `worker_supervisor.mjs` đều fail-closed).
  - Đã đưa bộ helper WSL về quản trị chính thức trong repo tại:
    - `Tools/AgentHarness/scripts/wsl/harness_wsl_run_in_profile.sh` (chặn tuyệt đối binary `/mnt/*` của Windows).
    - `Tools/AgentHarness/scripts/wsl/harness_wsl_identity_probe.py` (xác minh `identity_digest` SHA-256 từ metadata, bỏ TUI scraping mong manh, không in email thô hay token).
  - *Hướng tối ưu dung lượng đĩa (~2.5 GB/distro):* Có thể triển khai **1 distro WSL duy nhất nhiều Linux user** có `systemd` + user keyring tách biệt cho từng tài khoản Google; cần bước `UAT_PENDING` đăng nhập OAuth thật để kiểm chứng hoàn toàn trước khi gom distro cũ của Owner.

---

## 3. Trạng thái `BR-011` (Trung thực — không tự đóng)

- Tự động xoay giữa các tài khoản consumer cùng hãng sau khi chạm Usage Limit tiếp tục giữ trạng thái **`POLICY_BLOCKED` (`PROHIBITED`)** trong `provider_compliance_gate.mjs` (`ERROR_POLICY_CONSUMER_AUTOMATIC_ROTATION_BLOCKED`), không thể bị ghi đè bởi phê duyệt thông thường (`POL-05`). Luồng phục hồi hợp lệ sử dụng **Checkpoint + `WAIT_RESOURCE`** theo Adaptive Watchdog hoặc **Cross-Provider Handoff có phê duyệt tường minh của Owner** (`POL-06`).
