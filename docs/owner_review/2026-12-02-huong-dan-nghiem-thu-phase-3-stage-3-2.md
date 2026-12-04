# Hướng dẫn Nghiệm thu Step-by-Step — Phase 3 · Chặng 3.2 (Đa tài khoản Antigravity `A1`, Tách `F-24` vs Quota Gate, `C1-A`, Watchdog Tự chủ, Mobile `390×844`, Global Approval Banner, Remote Hardening `v29` & `RK-032`)

- **Ngày tạo:** `02/12/2026 23:45 +07:00`
- **Áp dụng cho Plan:** [`docs/plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md`](../plans/2026-12-02-plan-phase3-stage-3-2-multi-account-mobile-and-hardening.md) (`ACTIVE · OL-2026-12-02-A31..A32`)
- **Phạm vi dữ liệu UAT cô lập:** Dùng thư mục dữ liệu riêng `%LOCALAPPDATA%\AH-Stage32-UAT` để **không ảnh hưởng** dữ liệu thực đang chạy của bạn và **không tiêu hao quota AI thật** ở các bước kiểm tự động/API.
- **Lưu ý cổng:** Khi chạy test hồi quy đầy đủ (`test_foundation.mjs`), hãy tạm tắt server UAT đang mở trên dải cổng `4790–4799`.

---

## Phần A — Khởi chạy Server UAT cô lập (`0` đốt quota)

Mở PowerShell tại `D:\Multi-Agents-Harness` và chạy:

```powershell
$env:HARNESS_DATA_DIR = "$env:LOCALAPPDATA\AH-Stage32-UAT"
$env:HARNESS_OPEN_BROWSER = "0"
node Tools/AgentHarness/src/server.mjs
```

- **Tiêu chí PASS:** Terminal in ra đúng dòng `Agent Harness http://127.0.0.1:<cổng>` (cổng trống đầu tiên trong `4790–4799`), không có lỗi ngoại lệ. **Giữ đúng URL này (đồng thời được ghi vào `harness_instance.lock.json`) cho toàn bộ Phần B và Phần C** để tuyệt đối không gửi mật khẩu sang một tiến trình Harness khác.
- Lấy mật khẩu cục bộ Owner từ tệp khóa để đăng nhập trên trình duyệt:

```powershell
Get-Content "$env:LOCALAPPDATA\AH-Stage32-UAT\owner_local_secret.key"
```

---

## Phần B — Nghiệm thu Giao diện Desktop & Mobile (`AC-3.2-01`, `03`, `05`, `06`)

### Bước 1 — Quản lý nhiều tài khoản Antigravity WSL2 trực tiếp qua UI (`A1` · `AC-3.2-01`)
1. Mở đúng URL do server Phần A vừa in ra (đọc lại nhanh bằng `(Get-Content "$env:LOCALAPPDATA\AH-Stage32-UAT\harness_instance.lock.json" | ConvertFrom-Json).url`) trên Microsoft Edge, nhập mật khẩu vừa lấy rồi bấm **Đăng nhập**.
2. Ở thanh bên trái, bấm **Tài khoản và hạn mức**.
3. Tại thẻ **Antigravity**, bấm **Thêm tài khoản**.
4. **Tiêu chí PASS:**
   - Hộp thoại hiện **đồng thời** mục **Antigravity Windows (agy.exe)** (nút liên kết tài khoản Windows) và mục **Môi trường WSL2 phát hiện được** liệt kê đúng các distro WSL2 trên máy bạn (ví dụ `Harness-Antigravity-Test-A`, `B`, `C`, `X38-D`), kèm trạng thái phiên bản `WSL 2` và `Chưa xác minh` (không tự khởi chạy distro dừng khi mới mở danh sách).
   - *(Mục Owner-only nếu bạn muốn thử trên distro đã đăng nhập sẵn)* Nhập **User Linux** + **Tên hiển thị** rồi bấm **Liên kết WSL2** → thẻ tài khoản mới hiện ngay trên màn hình mà **không cần khởi động lại server**; bấm `F5` đăng nhập lại vẫn còn; bấm **Gỡ** sẽ xóa khỏi danh sách ngay lập tức.

### Bước 2 — Xác nhận `C1-A`: Bỏ xoay khác hãng khi hết quota nhưng giữ nguyên phân vai đa provider (`AC-3.2-03`)
1. Mở **Tài khoản và hạn mức** và tab **Phê duyệt** ở Control Center bên phải.
   - **Tiêu chí PASS:** Không còn thẻ/nút đề nghị xoay khác hãng (`Antigravity ↔ Codex` failover), tab mạng (F12 Network) có **0 request** gọi `/api/approvals/cross-provider`.
2. Bấm **Phân vai và model** ở thanh bên trái.
3. Gán thử cấu hình đa provider: `ORCHESTRATOR = antigravity / gemini-4-neon`, `EXECUTOR = codex / gpt-6.2-sol`, `CTO = codex / gpt-6.2-astra`.
4. Nhấn `F5`, đăng nhập lại và mở lại **Phân vai và model**.
   - **Tiêu chí PASS:** Cả 3 vai giữ nguyên chính xác nhà cung cấp và model đa hãng vừa chọn.

### Bước 3 — Mobile Bottom Nav 4 tab (`390×844`, Dark + Light) & Copy URL LAN (`AC-3.2-05`)
1. Nhấn `F12` → bật **Device Emulation** (chọn kích thước **`390 × 844`**).
2. **Tiêu chí PASS:**
   - Thanh **Bottom Nav cố định 4 tab** (`Chat`, `Điều khiển`, `Tài khoản`, `Cài đặt`) hiện ở cạnh dưới; toàn trang **không có thanh cuộn ngang** (`scrollWidth <= clientWidth`).
   - Bấm lần lượt từng tab trong 4 tab → mỗi tab mở đúng vùng nội dung, không bị thanh điều hướng che nút bấm.
   - Bấm nút đổi **Dark / Light Mode** ở thanh trên cùng → nền chuyển sạch giữa Soft Navy Charcoal (`#141C27`) và Light Mode (`#F5F7FA`).
3. Vào tab **Cài đặt** → **Truy cập từ xa** → bật công tắc **Bật truy cập từ xa**.
   - **Tiêu chí PASS:** Hiện cảnh báo màu hổ phách rõ ràng khi đang dùng HTTP không có TLS; hiện URL LAN/Tailscale + mã QR SVG; bấm **Copy URL** hiện thông báo **`Đã sao chép URL.`** và dán ra đúng địa chỉ truy cập (kể cả khi trình duyệt chặn Clipboard API trên HTTP thường).

### Bước 4 — Global Approval Banner toàn ứng dụng (`AC-3.2-06`)
1. Ở màn hình **Chat** (trên cả Desktop `1440×900` và Mobile `390×844`), bấm nút micro (**Bản nháp giọng nói**), nhập *"Kiểm tra banner phê duyệt Chặng 3.2"* rồi bấm **Lưu bản nháp**.
2. Chuyển sang màn hình **Tài khoản và hạn mức** (hoặc tab **Tài khoản** trên Mobile).
   - **Tiêu chí PASS:** Thanh **Global Approval Banner** hiện rõ ở đầu màn hình trên **cả Chat lẫn Tài khoản** với đúng số lượng **`1`** yêu cầu đang chờ và nút **Mở phê duyệt**.
3. Bấm **Mở phê duyệt** trên banner → bấm **Bỏ bản nháp** (hoặc **Xác nhận bản nháp**).
   - **Tiêu chí PASS:** Nhảy đúng đến danh sách Phê duyệt; sau khi xử lý, Global Approval Banner **biến mất ngay lập tức**, Console F12 có `0` lỗi đỏ.

---

## Phần C — Nghiệm thu API, SQLite `v29`, `F-24`, `C1-A` & Bộ Kiểm thử Tự động (`AC-3.2-02`, `04`, `07`, `08`, `09`)

Mở cửa sổ PowerShell thứ hai tại `D:\Multi-Agents-Harness` (khi server UAT Phần A vẫn đang chạy — script tự đọc đúng URL từ `harness_instance.lock.json` của chính thư mục `AH-Stage32-UAT`):

### C.1. Kiểm tra sống API `C1-A` (`410`), `F-24` (`STANDARD`/`WORK_CONFIDENTIAL`), WSL2 discovery & SQLite `v29`

```powershell
$uatDir = "$env:LOCALAPPDATA\AH-Stage32-UAT"
$baseUrl = (Get-Content "$uatDir\harness_instance.lock.json" -Raw | ConvertFrom-Json).url
$pass = (Get-Content "$uatDir\owner_local_secret.key" -Raw).Trim()
$login = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/auth/login" -ContentType "application/json" -Body (@{ username="owner"; password=$pass } | ConvertTo-Json)
$headers = @{ Authorization = "Bearer $($login.token)" }

# 1) C1-A: route cross-provider cũ phải trả HTTP 410 ERROR_CROSS_PROVIDER_HANDOFF_REMOVED
try {
  Invoke-RestMethod -Method Get -Uri "$baseUrl/api/approvals/cross-provider" -Headers $headers
} catch {
  Write-Host "C1-A GET status =" $_.Exception.Response.StatusCode.value__
}

# 2) A1: phát hiện WSL2 distros thật
$wsl = Invoke-RestMethod -Method Get -Uri "$baseUrl/api/account-profiles/antigravity/wsl-environments" -Headers $headers
Write-Host "WSL2 distros =" (($wsl.environments | ForEach-Object { "$($_.distributionName)(v$($_.wslVersion))" }) -join ", ")

# 3) F-24: phân loại dự án mặc định STANDARD -> đổi WORK_CONFIDENTIAL -> trả lại STANDARD
$state = Invoke-RestMethod -Method Get -Uri "$baseUrl/api/state" -Headers $headers
$pidHash = $state.activeProjectIdentifier
$cls1 = Invoke-RestMethod -Method Get -Uri "$baseUrl/api/projects/$pidHash/data-classification" -Headers $headers
$cls2 = Invoke-RestMethod -Method Put -Uri "$baseUrl/api/projects/$pidHash/data-classification" -Headers $headers -ContentType "application/json" -Body '{"dataClassification":"WORK_CONFIDENTIAL"}'
$cls3 = Invoke-RestMethod -Method Put -Uri "$baseUrl/api/projects/$pidHash/data-classification" -Headers $headers -ContentType "application/json" -Body '{"dataClassification":"STANDARD"}'
Write-Host "F-24 transitions =" $cls1.dataClassification "->" $cls2.dataClassification "->" $cls3.dataClassification
```

- **Tiêu chí PASS:**
  - `C1-A GET status = 410`
  - `WSL2 distros` liệt kê đúng các distro WSL2 trên máy bạn (`Harness-Antigravity-Test-*`)
  - `F-24 transitions = STANDARD -> WORK_CONFIDENTIAL -> STANDARD`

### C.2. Kiểm tra tự động Chặng 3.2, Scanner & Windows Portable Clean-Room
*(Hãy tắt cửa sổ server UAT `Ctrl+C` trước khi chạy `test_foundation.mjs` để giải phóng cổng `4790–4799`.)*

```powershell
# 1) Kiểm thử chuyên sâu Chặng 3.2 (A1, F-24, C1-A, Watchdog qua đêm, Remote v29/TTL/Revoke/TLS, RK-032 TOCTOU cả nhánh guarded)
node --test Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs

# 2) Kiểm thử Microsoft Edge Mobile 390x844 + Desktop 1440x900 + Global Approval Banner + WSL2 UI + RoleRoutingMatrix F5 (source & Portable)
node --test Tools/AgentHarness/test/test_phase3_mobile_and_approval_banner_playwright.mjs

# 3) Đóng gói & Clean-Room Portable (0 node_modules) + Typecheck + Scanner JSCC & Secrets
npm run typecheck:frontend
node Tools/AgentHarness/scripts/clean_room_smoke_test.mjs
node Tools/AIControlPlane/scan_javascript_rules.mjs
node Tools/AIControlPlane/scan_secrets.mjs
```

- **Tiêu chí PASS:**
  - `test_phase3_stage32_multi_account_watchdog_and_hardening.mjs`: **20/20 PASS** (`0` fail)
  - `test_phase3_mobile_and_approval_banner_playwright.mjs`: **2/2 PASS** (`source` & `portable`)
  - `clean_room_smoke_test.mjs`: `ok: true`, `manifestVerified: true`, `cleanRoomE2ePassed: true`
  - `scan_javascript_rules.mjs`: **`0 blocker`**, **`0` nợ mới `BR-026`**
  - `scan_secrets.mjs`: **`CHẮC = 0 · NGHI VẤN = 0`**

---

## Phần D — Danh mục `UAT_PENDING · OWNER-ONLY` (Trung thực — Cần Owner thao tác tay)

Các hạng mục sau đây theo kỷ luật bằng chứng (`Q2` / `IDE-07` / `EV-08`) **không thể nghiệm thu thay bằng automation** và cần chính Owner xác nhận thực tế khi sử dụng:

1. **OAuth đăng nhập Google thật trong WSL2 distro mới:** Tự hoàn tất đăng nhập Antigravity trong terminal/trình duyệt của một distro WSL2 chưa đăng nhập, sau đó bấm **Liên kết WSL2** trên giao diện.
2. **Thao tác trên điện thoại thật qua mạng 4G + Tailscale (`Q2`):** Quét mã QR từ mục **Truy cập từ xa** bằng điện thoại thật (khác loopback `127.0.0.1`), đăng nhập bằng mã khóa, thử chuyển 4 tab Bottom Nav và duyệt thử 1 bản nháp trên màn hình cảm ứng thật.
3. **`F-05` bấm chuột chọn thư mục trên hộp thoại Windows native (`IDE-07`):** Bấm nút mở dự án và chọn một thư mục trực tiếp trên cửa sổ Windows Explorer native.
