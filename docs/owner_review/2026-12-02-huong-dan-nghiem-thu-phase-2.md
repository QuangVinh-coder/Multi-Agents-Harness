# Hướng dẫn Nghiệm thu Phase 2 (`Account Pool, Providers & Continuity`) — Step-by-Step & Tiêu chí Nghiệm thu

- **Thời điểm phát hành:** `2026-12-02 09:42 +07:00` (theo quy định vĩnh viễn `OL-2026-12-02-A01`).
- **Mốc áp dụng:** **Phase 2 (`Account Pool, Providers & Continuity`)** trên nền chuỗi commit cục bộ Phase 0 (`cac245bc`) → Phase 1A (`07e53f9b`) → **Phase 1B (`ed3e04a4`)** (toàn bộ Phase 2 đang ở working tree **chưa commit**, chờ Owner UAT và xác nhận; tuyệt đối không `git push`).
- **Bằng chứng kiểm định độc lập kép trên cùng Revision R3 khóa SHA-256 (`21/21` khớp):**
  - **Independent QA Tester (`fa0d105a-07a3-4df4-b8ea-0eb27e247cc0`) — `QA_PASS` Vòng 3 (R3):** đóng trọn **3/3 Frozen Finding Set (`F-01`, `F-02`, `F-03`)**, **`242/242`** ca kiểm ngoại tuyến PASS (`0` fail/skip/cancel — gồm 5 suite Phase 2 + Playwright chuột/bàn phím thật), `scan_javascript_rules.mjs`: `84` tệp · `0` blocker · `12` advisory · `610` nợ cũ `BR-026` (`0` nợ mới), `scan_secrets.mjs`: `301` tệp · `0/0`, Windows Portable `clean_room_smoke_test.mjs`: `ok: true` (`packageSha256: 5b7f75c322d9eb8a135c441305c2dbbce36909aa973fb55eaacfef2e016a4400`, `0` rò `node_modules`/Playwright).
  - **Independent CTO (`16e2f84c-b795-4b31-9cc7-d76dd78469f7`, model `pro`, chỉ đọc) — `CTO_APPROVE` (`G1–G10` 10/10 PASS):** xác minh trực tiếp mã nguồn 20/20 tệp production + WSL helpers + spike thực nghiệm + Compliance Gate + Multi-Session Authority; `0` finding chặn; `3` `TIER_A` advisory đã ghi sổ (`ADV-P2-03` đã đồng bộ ngay bằng `build_architecture_graph.mjs`).
- **Trạng thái nghiệm thu trung thực (`POL-10` / `BR-011`):**
  - Toàn bộ chức năng, giao diện, API, SQLite `v27`, Compliance Gate, Multi-Session Authority, Clean-Room Portable và 2 spike thực nghiệm không đốt quota đã đạt **`FIX_VERIFIED`**.
  - **`BR-011`** (tự xoay tài khoản consumer cùng hãng) giữ nguyên **`POLICY_BLOCKED`** fail-closed theo `POL-04`/`POL-05`.
  - Mọi thao tác đăng nhập **OAuth/MFA tài khoản thật** trên trình duyệt và kiểm chứng mô hình **1 distro WSL duy nhất nhiều user (`systemd`)** hoặc bản `codex-cli` tương lai bật `accountSession/list` giữ nguyên nhãn trung thực **`UAT_PENDING`** (không tự chạy đốt quota LLM thật).
- **Nguyên tắc an toàn khi UAT:** Chạy trên thư mục dữ liệu cô lập **`%LOCALAPPDATA%\AH-Phase2-UAT`** (không đụng `%LOCALAPPDATA%\AH` đang dùng) và **0 tiêu hao quota LLM thật** ở Phần A & Phần B.

---

## Chuẩn bị · Khởi chạy bản Phase 2 cục bộ (1 lệnh PowerShell)

Mở PowerShell (Tab 1) tại `D:\Multi-Agents-Harness` và chạy:

```powershell
$env:HARNESS_DATA_DIR = Join-Path $env:LOCALAPPDATA "AH-Phase2-UAT"
$env:HARNESS_PORT = "4790"
$env:HARNESS_OPEN_BROWSER = "0"
node Tools/AgentHarness/src/server.mjs
```

- **Tiêu chí khởi chạy đạt:** Terminal in `Agent Harness http://127.0.0.1:4790` (không lỗi crash; tự tạo SQLite **`user_version = 27`**).
- **Lấy khóa đăng nhập cục bộ** tại PowerShell Tab 2:

```powershell
Get-Content (Join-Path $env:LOCALAPPDATA "AH-Phase2-UAT\owner_local_secret.key")
```

---

## Phần A — Kiểm thử trực tiếp trên Giao diện Web (Bấm chuột từng bước · 0 đốt quota)

### Bước 1 · Kiểm tra Standby Global Account Pool & Khóa gửi khi 0 tài khoản (`ACC-01`, `ACC-05`, `N04 = FIX_VERIFIED`)

| STT | Thao tác cần bấm | Tiêu chí nghiệm thu (PASS khi đạt đủ) |
|---|---|---|
| **1.1** | Mở `http://127.0.0.1:4790`, dán khóa từ `AH-Phase2-UAT\owner_local_secret.key` và bấm **`Đăng nhập`**. *(KHÔNG cần mở Project nào — giữ ở trạng thái Standby.)* | - Vào giao diện chính ở trạng thái **Standby** (`0` dự án mở).<br>- Tại thanh Composer dưới cùng: dropdown **`Model`** và nút **`Gửi`** bị **khóa (disabled)**.<br>- Hiển thị rõ thông báo bể tài khoản rỗng kèm nút hành động **`Thêm tài khoản`**. |
| **1.2** | Bấm nút **`Thêm tài khoản`** ngay từ khung chat (hoặc nút **`Tài khoản & Hạn mức`** trên thanh bên trái). | - Mở panel **Accounts & Usage** ngay ở trạng thái **Standby** (không báo lỗi yêu cầu phải mở Project trước). |
| **1.3** | Quan sát danh sách nhà cung cấp trong panel **Accounts & Usage**. | - **`Codex`** và **`Antigravity`**: nút **`+ Add Account`** đang **sáng/bấm được** ngay khi chưa mở Project.<br>- **`Claude Code`**: hiển thị rõ thông báo tạm gác (**`Tạm gác đăng nhập Claude Code.`**) và nút **`+ Add Account`** bị khóa (`ACC-10`).<br>- **`Custom CLI`**: hiển thị rõ thông báo mở rộng tương lai (**`Mở rộng tương lai — Custom CLI chưa hỗ trợ chạy trực tiếp.`**) và nút **`+ Add Account`** bị khóa (`ACC-10`). |

---

### Bước 2 · Kiểm tra thêm/quản trị hồ sơ Global Account Pool, 4 nhãn trạng thái `ACC-09` & mở động Model/Effort/Fast (`ACC-03`, `ACC-05`, `ACC-06`, `ACC-09`)

> **Mẹo không đốt quota thật:** Chạy đoạn PowerShell ngắn dưới đây ở Tab 2 để nạp **3 hồ sơ thử nghiệm** (`Codex Business UAT`, `Codex Personal UAT` và `Antigravity Personal UAT`) vào `AH-Phase2-UAT`, sau đó quay lại trình duyệt kiểm thử UI trực tiếp (không cần đăng nhập OAuth thật). Vì đây là hồ sơ thử nghiệm chưa đăng nhập OAuth thật, mục `5h`/`7d` sẽ hiển thị trung thực **`QUOTA:UNKNOWN`** và **`Chưa có số liệu live`** (không tự bịa `0%`/`100%` theo `ACC-04`/`POL-09`).

```powershell
$base = "http://127.0.0.1:4790"
$pwd  = (Get-Content (Join-Path $env:LOCALAPPDATA "AH-Phase2-UAT\owner_local_secret.key") -Raw).Trim()
$tok  = (Invoke-RestMethod -Method Post -Uri "$base/api/auth/login" -ContentType "application/json" -Headers @{ Origin = $base } -Body (@{ username = "owner"; password = $pwd } | ConvertTo-Json)).token
$hdr  = @{ Authorization = "Bearer $tok"; "Content-Type" = "application/json" }

# 1) Thêm Codex Business (Global Pool — không cần projectId)
Invoke-RestMethod -Method Post -Uri "$base/api/account-profiles" -Headers $hdr -Body (@{
  profileId = "uat-codex-biz"; provider = "codex"; workspaceType = "BUSINESS";
  canonicalUserId = "owner-uat-1"; workspaceId = "ws-biz-uat";
  displayLabel = "Codex Business UAT"; priority = 30; autoCreateAuthDir = $true
} | ConvertTo-Json) | ConvertTo-Json -Depth 4

# 2) Thêm Codex Personal (cùng hãng Codex để thử bấm ↑ / ↓ đổi vị trí trực tiếp trong nhóm Codex)
Invoke-RestMethod -Method Post -Uri "$base/api/account-profiles" -Headers $hdr -Body (@{
  profileId = "uat-codex-personal"; provider = "codex"; workspaceType = "PERSONAL";
  canonicalUserId = "owner-uat-1"; workspaceId = "ws-personal-uat";
  displayLabel = "Codex Personal UAT"; priority = 20; autoCreateAuthDir = $true
} | ConvertTo-Json) | ConvertTo-Json -Depth 4

# 3) Thêm Antigravity Personal (Global Pool)
Invoke-RestMethod -Method Post -Uri "$base/api/account-profiles" -Headers $hdr -Body (@{
  profileId = "uat-agy-personal"; provider = "antigravity"; workspaceType = "PERSONAL";
  canonicalUserId = "owner-uat-agy"; workspaceId = "ws-agy-uat";
  displayLabel = "Antigravity Personal UAT"; priority = 10; autoCreateAuthDir = $true
} | ConvertTo-Json) | ConvertTo-Json -Depth 4
```

| STT | Thao tác cần bấm trên trình duyệt | Tiêu chí nghiệm thu (PASS khi đạt đủ) |
|---|---|---|
| **2.1** | Tải lại trang (**`F5`**) và đăng nhập lại (hoặc bấm **`Làm mới tất cả`** trong panel **Accounts & Usage**). | - Panel hiển thị đủ 3 hồ sơ **`Codex Business UAT`** (`Ưu tiên #1`), **`Codex Personal UAT`** (`Ưu tiên #2`) và **`Antigravity Personal UAT`** (`Ưu tiên #3`).<br>- Mỗi hồ sơ hiển thị rõ **4 nhãn tách bạch (`ACC-09`)**: `AUTHENTICATED`, `CAPABLE`, `QUOTA:UNKNOWN` *(trung thực vì chưa đăng nhập OAuth thật)* và `POLICY:ALLOWED`.<br>- Các hồ sơ Codex `POLICY:ALLOWED` có khung chọn **`Fast 1.5x`**. *(Lưu ý: nếu hồ sơ bị khóa `POLICY:POLICY_BLOCKED` hoặc `Tạm tắt`, khung `Fast 1.5x` sẽ ẩn đúng theo quy tắc bảo mật.)* |
| **2.2** | Nhìn xuống thanh **Composer** dưới khung chat: mở dropdown **`Orchestrator Model`**, **`Effort`** và quan sát nút **`⚡ Fast`**. | - Dropdown **`Orchestrator Model`** tự mở khóa, hiển thị **tên model thật dễ đọc** (ví dụ `GPT-5.4`, `GPT-6.2 Sol`, `Gemini 4 Neon` — **tuyệt đối không còn `undefined`**).<br>- Dropdown **`Effort`** tự cập nhật đúng tập effort của model đang chọn.<br>- Khi chọn model Antigravity (như `Gemini 4 Neon`), nút **`⚡ Fast`** ẩn; khi chọn model Codex hỗ trợ Fast (như `GPT-6.2 Sol`), nút **`⚡ Fast`** hiện đúng (`ACC-05`). |
| **2.3** | Trong panel **Accounts & Usage**, bấm **`↓`** trên `Codex Business UAT` (hoặc **`↑`** trên `Codex Personal UAT`), bấm **`Tạm tắt`** / **`Kích hoạt`**, rồi nhấn **`F5`** tải lại trang. | - Hai thẻ Codex **đổi vị trí lên/xuống ngay lập tức**, badge **`Ưu tiên #1`** ↔ **`Ưu tiên #2`** cập nhật ngay và **bảo toàn nguyên vẹn sau F5** (`ACC-06`, Owner tự quyết thứ tự, không ép tài khoản trả phí trước Free). |
| **2.4** | Bấm nút **`Xóa`** trên `uat-codex-personal`. | - Hồ sơ biến mất khỏi danh sách và giữ nguyên sau F5 (nếu có tác vụ/worker đang chạy trên hồ sơ đó thì bị chặn xóa an toàn). |

---

### Bước 3 · Kiểm tra Phê duyệt Chuyển Khác Hãng trên Desktop UI (`POL-06`)

Tại PowerShell Tab 2, tạo 1 yêu cầu phê duyệt chuyển khác hãng (`codex -> antigravity`, phạm vi `PERSONAL`) gọi đúng route **`POST /api/approvals/cross-provider`**:

```powershell
Invoke-RestMethod -Method Post -Uri "$base/api/approvals/cross-provider" -Headers $hdr -Body (@{
  fromProvider = "codex"; toProvider = "antigravity";
  fromWorkspaceType = "PERSONAL"; toWorkspaceType = "PERSONAL";
  dataClassification = "STANDARD"; role = "ORCHESTRATOR";
  reason = "UAT Phase 2 kiem thu phe duyet chuyen khac hang";
  targetModel = "gemini-4-neon"; targetEffort = "high"
} | ConvertTo-Json) | ConvertTo-Json -Depth 4
```

| STT | Thao tác cần bấm trên trình duyệt | Tiêu chí nghiệm thu (PASS khi đạt đủ) |
|---|---|---|
| **3.1** | Mở panel **Accounts & Usage** (hoặc bấm **`Làm mới tất cả`**). | - Hiển thị mục **`Phê duyệt chuyển khác hãng (POL-06)`** đang chờ Owner duyệt: ghi rõ `codex → antigravity`, vai trò `ORCHESTRATOR`, phân loại dữ liệu `STANDARD`, model đích `gemini-4-neon (high)` và lý do. |
| **3.2** | Bấm **`Phê duyệt chuyển hãng`** (hoặc **`Từ chối`**). | - Phiếu biến mất khỏi danh sách chờ ngay không lỗi 500; nếu chọn **`Từ chối`**, mọi lượt dùng phiếu phê duyệt đó bị backend chặn cứng `403`. |

---

## Phần B — Kiểm thử Tự động API, Compliance Gate, Multi-Session Authority, Clean-Room & Scanner (PowerShell Tab 2 · 0 đốt quota)

### Bước B.1 · Kiểm chứng trực tiếp các chốt bảo mật & dữ liệu Phase 2 (`SQLite v27`, `ACC-03`, `POL-04/05/06/08`, `F-01..F-03`, `ADV-01`)

Chạy nguyên khối PowerShell sau ở Tab 2 (khi server cổng `4790` đang chạy):

```powershell
$base = "http://127.0.0.1:4790"
$pwd  = (Get-Content (Join-Path $env:LOCALAPPDATA "AH-Phase2-UAT\owner_local_secret.key") -Raw).Trim()
$tok  = (Invoke-RestMethod -Method Post -Uri "$base/api/auth/login" -ContentType "application/json" -Headers @{ Origin = $base } -Body (@{ username = "owner"; password = $pwd } | ConvertTo-Json)).token
$hdr  = @{ Authorization = "Bearer $tok"; "Content-Type" = "application/json" }

# 1) Kiểm SQLite Schema user_version = 27 (mở chỉ đọc harness_state.db để không tạo nhầm tệp mới nếu sai tên)
node -e "import('node:sqlite').then(({DatabaseSync})=>{const d=new DatabaseSync(process.env.LOCALAPPDATA+'\\\\AH-Phase2-UAT\\\\harness_state.db',{readOnly:true}); console.log('SQLite user_version =', d.prepare('PRAGMA user_version').get().user_version); d.close();})"

# 2) ACC-03: Chặn trùng (provider, canonicalUserId, workspaceId) -> 409
try {
  Invoke-RestMethod -Method Post -Uri "$base/api/account-profiles" -Headers $hdr -Body (@{
    profileId = "uat-codex-biz-dup"; provider = "codex"; workspaceType = "BUSINESS";
    canonicalUserId = "owner-uat-1"; workspaceId = "ws-biz-uat"; autoCreateAuthDir = $true
  } | ConvertTo-Json) | Out-Null
  Write-Output "FAIL: duplicate canonical identity allowed"
} catch { Write-Output "PASS ACC-03 duplicate -> $($_.Exception.Response.StatusCode.value__) $($_.ErrorDetails.Message)" }

# 3) POL-06: Chặn cứng BUSINESS -> PERSONAL -> 403 ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED
try {
  Invoke-RestMethod -Method Post -Uri "$base/api/approvals/cross-provider" -Headers $hdr -Body (@{
    fromProvider = "codex"; toProvider = "antigravity";
    fromWorkspaceType = "BUSINESS"; toWorkspaceType = "PERSONAL";
    targetModel = "gemini-4-neon";
    reason = "Thu vuot bien du lieu cong ty sang ca nhan"
  } | ConvertTo-Json) | Out-Null
  Write-Output "FAIL: BUSINESS->PERSONAL allowed"
} catch { Write-Output "PASS POL-06 BUSINESS->PERSONAL -> $($_.Exception.Response.StatusCode.value__) $($_.ErrorDetails.Message)" }

# 4) F-02 (CTO Escalation Cap): Tạo hồ sơ thử riêng uat-codex-f02, khóa PROHIBITED rồi thử vượt cổng 2 bước -> 403
Invoke-RestMethod -Method Post -Uri "$base/api/account-profiles" -Headers $hdr -Body (@{
  profileId = "uat-codex-f02"; provider = "codex"; workspaceType = "PERSONAL";
  displayLabel = "Codex F02 Blocked Probe"; priority = 1; autoCreateAuthDir = $true
} | ConvertTo-Json) | Out-Null
Invoke-RestMethod -Method Post -Uri "$base/api/account-profiles/update" -Headers $hdr -Body (@{
  profileId = "uat-codex-f02"; complianceStatus = "PROHIBITED"
} | ConvertTo-Json) | Out-Null
foreach ($target in @("UNKNOWN", "ALLOWED")) {
  try {
    Invoke-RestMethod -Method Post -Uri "$base/api/account-profiles/update" -Headers $hdr -Body (@{
      profileId = "uat-codex-f02"; complianceStatus = $target
    } | ConvertTo-Json) | Out-Null
    Write-Output "FAIL: PROHIBITED -> $target allowed"
  } catch { Write-Output "PASS F-02 PROHIBITED->$target -> $($_.Exception.Response.StatusCode.value__) $($_.ErrorDetails.Message)" }
}

# 5) ADV-01: Kiểm tra Remediation Ledger Hệ thống B (thiếu taskId -> 400 fail-closed; có taskId -> 200 OK)
try {
  Invoke-RestMethod -Method Get -Uri "$base/api/remediation/ledger" -Headers $hdr | Out-Null
  Write-Output "FAIL: missing taskId should return 400"
} catch { Write-Output "PASS ADV-01 missing taskId -> $($_.Exception.Response.StatusCode.value__) $($_.ErrorDetails.Message)" }
Invoke-RestMethod -Method Get -Uri "$base/api/remediation/ledger?taskId=uat-task-1" -Headers $hdr | ConvertTo-Json -Depth 3
```

- **Tiêu chí PASS Bước B.1:**
  1. `SQLite user_version = 27`.
  2. `ACC-03`: trả **`409`** (chặn trùng định danh chuẩn).
  3. `POL-06`: trả **`403`** chứa `ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED`.
  4. `F-02`: cả `PROHIBITED -> UNKNOWN` và `PROHIBITED -> ALLOWED` đều trả **`403`** chứa `ERROR_COMPLIANCE_PROHIBITED` *(dùng riêng `uat-codex-f02` nên không làm ảnh hưởng `Fast 1.5x` của `uat-codex-biz`)*.
  5. `GET /api/remediation/ledger`: thiếu `taskId` trả **`400`** (`ERROR_REMEDIATION_TASK_REQUIRED`), truyền `?taskId=uat-task-1` trả **`200`** (`ok: true`, danh sách bản ghi SQLite).

---

### Bước B.2 · Chạy lại Bộ Kiểm Thử Phase 2, Clean-Room Portable & Scanners (không cần server `4790`)

> Dừng server UAT ở Tab 1 bằng **`Ctrl + C`** trước khi chạy kiểm chứng cuối.

```powershell
# 1) Toàn bộ 5 bộ kiểm thử Phase 2 (gồm Playwright tương tác thật)
node --test `
  Tools/AgentHarness/test/test_phase2_usage_parser_and_watchdog.mjs `
  Tools/AgentHarness/test/test_phase2_compliance_and_providers.mjs `
  Tools/AgentHarness/test/test_phase2_multi_session_and_continuity.mjs `
  Tools/AgentHarness/test/test_phase2_global_pool_and_playwright_ui.mjs `
  Tools/AgentHarness/test/test_phase2_architecture_graph.mjs

# 2) Kiểm chứng Clean-Room Windows Portable (m32, 0 rò Playwright / node_modules)
node Tools/AgentHarness/scripts/clean_room_smoke_test.mjs

# 3) Quét chuẩn viết mã (BR-026) và quét bí mật
node Tools/AIControlPlane/scan_javascript_rules.mjs
node Tools/AIControlPlane/scan_secrets.mjs
```

- **Tiêu chí PASS Bước B.2:**
  - Bộ 5 suite Phase 2: **`13/13` PASS** (`0` fail / `0` skip / `0` cancelled).
  - `clean_room_smoke_test.mjs`: `ok: true`, `manifestVerified: true`, `cleanRoomE2ePassed: true`, `0` rò `node_modules`/Playwright.
  - `scan_javascript_rules.mjs`: **`84` tệp · `0` blocker · `12` advisory · `610` nợ cũ `BR-026`** (`0` nợ mới).
  - `scan_secrets.mjs`: **`0` CHẮC · `0` NGHI VẤN**.

---

## Phần C — Các mục `UAT_PENDING` & Kết quả Spike Thực Nghiệm (Đọc để nắm trung thực — KHÔNG bắt buộc đốt quota ngay)

1. **Báo cáo Spike Thực Nghiệm 0-Quota (`RSK-07` & `RSK-09`):** đọc tại [`docs/research/2026-12-02-phase2-provider-spikes.md`](../research/2026-12-02-phase2-provider-spikes.md):
   - **Codex `0.170.0` (`RSK-07`):** schema xuất có `accountSession/list` nhưng binary `codex.exe 0.170.0` trên Windows trả `Invalid request: unknown variant 'accountSession/list'` → Harness tự kích hoạt minh bạch **Phương án B (`OPTION_B_SEPARATE_MANAGED_SIGN_IN`)** và vẫn giữ sẵn bộ phân tách Phương án A khi CLI bật tính năng này.
   - **Antigravity `1.5.21` (`RSK-09`):** `--app_data_dir` trên Windows vẫn dùng chung đăng nhập Google của máy chủ → **cô lập WSL2 bắt buộc** (2 helper đã đưa vào repo `Tools/AgentHarness/scripts/wsl/` và chặn tuyệt đối fallback sang `agy.exe` Windows).
2. **Các mục giữ nhãn `UAT_PENDING` (chỉ chạy khi Owner muốn thử bằng tài khoản thật theo `POL-10`):**
   - Bấm **`+ Add Account`** với tài khoản Codex/Antigravity thật và hoàn tất OAuth/MFA trên trình duyệt (hoặc đóng panel giữa chừng để kiểm tra hủy sạch không gây `409 BUSY`).
   - Thử nghiệm mô hình tối ưu **1 distro WSL duy nhất nhiều user (`systemd`)** nếu Owner muốn giảm ~`7,78 GB` VHDX của 3 distro hiện tại.
3. **`BR-011` (`POLICY_BLOCKED`):** Tự xoay tài khoản consumer cùng nhà cung cấp vẫn bị chặn cứng fail-closed cho tới khi có xác nhận tuân thủ chính thức.

---

## Dọn dẹp sau khi nghiệm thu & Bước tiếp theo

Sau khi thử xong:
1. Nhấn **`Ctrl + C`** ở Tab 1 để tắt server cổng `4790` (và có thể xóa `%LOCALAPPDATA%\AH-Phase2-UAT` nếu muốn sạch đĩa).
2. Phản hồi lại kết quả UAT cho Orchestrator để:
   - Ghi nhận biên bản UAT vào sổ lời Owner,
   - Tạo **1 Git commit cục bộ riêng cho Phase 2** (chưa `git push`, tiếp tục loại trừ 4 tệp `X31–X33` và bảo toàn `X29-A`),
   - Chuyển sang **Phase 3 (`Hybrid UX, Delta SSE, dọn 100% 610 nợ cũ BR-026 & xử lý ADV-P2-01/02`)**.
