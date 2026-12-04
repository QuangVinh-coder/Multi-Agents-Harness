<!-- model: codex:gpt-6.2-sol-high; conversation: 01a23fe6-5a25-7143-b577-014a3ac0fe62; read_only_verified: true; commit: f4f8483 -->
# Báo cáo khảo sát & rà xung đột — Cải tiến UX liên kết tài khoản Antigravity (`OL-2026-12-04-A10`)

- **Ngày:** 2026-12-04
- **Tác giả khảo sát:** Researcher (`codex:gpt-6.2-sol-high`, read-only)
- **Tham chiếu Owner Log:** `OL-2026-12-04-A10`
- **Business Graph SHA-256:** `0aff858c1325f6cb0fb5f1a727fecd6b9a5305b514a1cba2aad4a7d7f8c629d9`

---

### R-01 — Hiện trạng và ranh giới dữ liệu

**Kết luận trên `f4f8483`**. Cache JSON riêng có thể đáp ứng `POL-02` và `POL-03` nếu chỉ chứa metadata hiển thị và việc xác minh binding vẫn đi qua runtime chính thức. **Chỉ thêm cache chưa đủ để đạt `0 email thô trong SQLite/WAL/snapshot`.** Hiện UI tự điền `Gmail (gói)` vào `label`, gửi khi liên kết, rồi backend lưu nhãn vào `antigravity-wsl-profiles.json` và `account_profiles.display_label`. Test còn yêu cầu chính nhãn chứa Gmail này. Đây là đường ghi xác nhận từ mã nguồn, chưa kiểm kê dữ liệu thực trên máy. [UI tự điền nhãn](../../Tools/AgentHarness/frontend/src/panels/antigravity_wsl_environments.tsx#L36) · [UI gửi nhãn](../../Tools/AgentHarness/frontend/src/panels/antigravity_wsl_environments.tsx#L351) · [Runtime chuyển nhãn vào hồ sơ](../../Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs#L5599) · [SQLite INSERT](../../Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs#L6197) · [Assertion cũ](../../Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs#L1598)

- **Cache.** Hiện kết quả quét nằm trong `Map` RAM theo tên distro viết thường. API đã có Gmail, gói, user và lý do quét, còn `hasAntigravityCli` và `inspectedAtUtc` chưa có. Đề xuất `antigravity-wsl-ui-cache.json` trong `physicalDataDirectory`, với `schemaVersion`, giới hạn byte/số mục, trường cho phép tường minh, email và Linux user hợp lệ, UTC ISO, enum gói/lý do, `hasAntigravityCli` ba trạng thái và khóa khớp môi trường/user hiện tại. Cache lỗi hoặc mục hết hiệu lực trở về trạng thái chưa nhận diện. Cache chỉ phục vụ hiển thị. `agy statusLine` cung cấp Gmail/gói, còn identity probe kiểm digest riêng. Digest có thể đến từ `credential-user-scope`, nên so `sha256(email)` với mọi binding là sai.
- **Ghi và vô hiệu hóa.** Dùng tệp tạm tạo độc quyền cùng thư mục, quyền `0600` **trước khi ghi byte** trên POSIX, `fsync` rồi `rename`. Helper hiện mở tệp tạm `0666` và chỉ `fchmod` sau khi ghi. Trên Windows cần xác minh ACL của thư mục, tệp đích và tệp tạm. Khi đăng xuất, thay phiên hoặc xóa, ghi bền việc vô hiệu hóa Gmail/gói trước bước tác động WSL, rồi chặn kết quả quét đến muộn theo phiên và phiên bản danh tính. Giữ nickname riêng nếu không gian còn tồn tại. Kiểm cả tệp tạm, log, audit, SSE, export và bản sao dự phòng.
- **Nối hai GET.** Dùng cùng một hàm bổ sung `accountEmail`, `planTier`, `planBadge` từ cache vào phản hồi Owner. Ghép bằng binding đang hiệu lực, `profileId`, môi trường và Linux user. Áp dụng cho `GET /api/account-profiles` và `registeredProfiles` của `GET /api/accounts/discovered`. Giữ formatter dùng chung mặc định bỏ metadata riêng tư vì nó còn được dùng khi phát `profile-registered`. Hai GET đã có cổng Owner và JSON `no-store`. Trong React, phân biệt trường vắng với `null` có chủ ý để kết quả discovery cũ khỏi khôi phục Gmail sau đăng xuất. Với `antigravity-windows-local`, bộ đọc quota native chưa cung cấp tier xác thực, nên trạng thái gói là `UNKNOWN` cho tới khi có nguồn chính thức.

### R-02 — Xung đột với hành vi và test

| Điểm | Kết quả đối chiếu |
|---|---|
| **Quét nền và `Stopped`** | **Giữ nguyên bất biến của riêng GET.** Test dòng 1554 khóa argv đúng `[['--list', '--verbose']]`. UI tự động gọi `POST /inspect` tuần tự chỉ cho các ô chưa có `inspectedAtUtc` khi Owner mở hộp thoại (đúng quyết định `OL-2026-12-04-A10` #2), sau đó cache bền vững nên các lần mở/restart sau đọc 0ms mà không đánh thức distro Stopped. Khi inspect ô chưa bind, không gọi `onDiscover(true)`. |
| **Tái dùng ô và tự tạo** | Hiện `/create` bắt buộc có cả tên mẫu lẫn tên mới. Nâng cấp hỗ trợ tự chọn mẫu đã xác minh có `agy` và tự sinh tên nội bộ (`Harness-AGY-...`) phía server khi người dùng không truyền trong chế độ tự động (vẫn giữ tương thích khi truyền rõ `sourceDistributionName`/`newDistributionName` ở tùy chọn kỹ thuật). Ưu tiên tái dùng ô đã xác nhận `hasAntigravityCli === true` và chưa đăng nhập (`NOT_SIGNED_IN` / `NO_ACCOUNT_OR_SIGN_IN_REQUIRED`). Không tự clone Linux cá nhân (`AGY_NOT_FOUND`). |
| **OAuth rồi tự liên kết** | Luồng `+ Thêm tài khoản Antigravity mới` giữ xuyên suốt từ tái dùng/tạo không gian → mở Google OAuth (`replaceExisting: false` cho ô trống/mới; `replaceExisting: true` riêng cho "Đổi tài khoản Google") → nhập mã → sau `COMPLETED` tự quét Gmail/gói/User Linux → tự liên kết vào bể Harness. Giữ link Google dự phòng khi trình duyệt chặn popup và giữ đủ 3 ca hồi quy relink `A07`. |
| **Linux cá nhân và xác nhận xóa** | Tách các môi trường đã xác nhận `AGY_NOT_FOUND` ra mục phụ thu gọn không có nút Xóa; chặn cả API xóa nếu môi trường bị phân loại là Linux cá nhân không cài `agy` (trừ khi đã là distro Antigravity hợp lệ). Hộp xác nhận xóa hiển thị rõ Gmail/Ô trống và tên kỹ thuật, yêu cầu người dùng xác nhận có chủ ý trước khi gửi `confirmDistributionName` về backend. |
| **Nickname** | Lưu nickname cho ô chưa gắn trong UI cache và dùng khi bind; với ô đã gắn, cập nhật đồng bộ `display_label` (SQLite), `label` (`antigravity-wsl-profiles.json`) và `nickname` (UI cache). Không tự ghi email vào `display_label` khi người dùng không gõ nickname. |

**Xung đột test trực tiếp đã phát hiện:**
- `Tools/AgentHarness/test/test_phase3_mobile_and_approval_banner_playwright.mjs` (dòng `316–376`): cần cập nhật thao tác UI từ form cũ (`input[name="linuxUser"]`, `input[name="label"]`, nút `"Liên kết WSL2"`) sang luồng UX mới (1 chạm `"Dùng tài khoản này"` / mục `"Chi tiết kỹ thuật"`), giữ nguyên kiểm tra 2 binding + F5 + đồng bộ Sidebar/Composer + gỡ binding.
- `Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs` (dòng `1593–1598`): giữ nguyên kiểm tra API bind có nhãn tùy chọn hợp lệ, đồng thời bổ sung ca mới kiểm tra cache bền vững, không tự ghi email vào SQLite khi không truyền nickname, tự tái dùng/tự tạo, tách Linux cá nhân và chặn xóa Linux cá nhân.

### R-03 — Allowed Files đề xuất (`14` tệp dưới `Tools/AgentHarness/`)

| Phạm vi | Tệp |
|---|---|
| UI & DTO | `Tools/AgentHarness/frontend/src/panels/antigravity_wsl_environments.tsx`, `Tools/AgentHarness/frontend/src/panels/accounts_and_usage.tsx`, `Tools/AgentHarness/frontend/src/contracts/account_usage.ts` |
| Backend routes, projection & nickname | `Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs`, `Tools/AgentHarness/src/models/harness_engine.mjs`, `Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs`, `Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs` |
| Cache, atomic write & inspect | `Tools/AgentHarness/src/core/antigravity_windows_subsystem_ui_cache.mjs` *(mới)*, `Tools/AgentHarness/src/core/safe_file_system_operation.mjs`, `Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs`, `Tools/AgentHarness/scripts/wsl/harness_wsl_inspect_account.py` |
| Test | `Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs`, `Tools/AgentHarness/test/test_phase3_mobile_and_approval_banner_playwright.mjs`, `Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs` |

### R-04 — Tham chiếu Progressive Disclosure cho Multi-Account Desktop UI
- Bắt đầu theo ý định ("+ Thêm tài khoản Antigravity mới") — tham chiếu GitHub Desktop Multi-Account.
- Ẩn hạ tầng & OAuth chi tiết sau collapsible `<details>` (Microsoft Win32 Progressive Disclosure Guidelines, RFC 8252 external browser OAuth).
- Tách bạch rõ hậu quả 3 thao tác: **Gỡ khỏi Harness** (nhả binding), **Đăng xuất** (xóa phiên CLI), **Xóa không gian** (`wsl --unregister` mất toàn bộ dữ liệu).
