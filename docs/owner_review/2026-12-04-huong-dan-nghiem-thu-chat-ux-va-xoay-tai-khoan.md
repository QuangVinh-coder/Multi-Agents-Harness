# Hướng dẫn Nghiệm thu Chat UX (Markdown, `/viewer`, Thu gọn hai đầu, Tiến trình sống), Tối ưu hạn mức Antigravity & Xoay tài khoản cùng hãng (`OL-2026-12-04-A18..A21`, `OL-2026-12-05-A01..A03`)

> **Ngày cập nhật:** 05/12/2026 03:45 +07:00 · **Revision ứng viên cuối:** `860b9f6cbb778822f11127b5fbdbf41cd0d4a670a0376e82c5ae605f3d2abc18` (`frontend/dist/`: `f7ee022c...`, Same-Hash Windows Portable: `1ec3d76a...`) · **Chưa `git commit` / `git push`**
> **Trạng thái nghiệm thu kỹ thuật:**
> - **Antigravity CTO S5 (`683c8195…` + Final Addendum `cb0d1f77…`):** **`CTO_APPROVE`** (`G1–G10`: 10/10 PASS trên toàn miền Backend, gói vá `A02/A03`, `Ca 20b.6/21b` và bản vá `F-04`/`F-05`).
> - **Codex CTO S5 R2 (`01a242c5…`):** Xác nhận **`G2/G6/G7/G9 PASS`** (`0` lỗi sản phẩm, đóng `F-04`/`F-05`, `REAL_RUNTIME` Same-Hash Portable `0` lỗi collector, `acceptance_evidence_gate --verify-artifacts` `verified: true`); giữ `RETURN_TO_FIX` cho 3 điểm môi trường/quy trình cần Owner quyết định (chưa tắt server UAT `PID 11908` cổng `4795` nên `test_foundation.mjs` `Ca 23.6–23.7` vướng cổng, không đốt quota thật xuống `<=10%` theo `Q6`, và chữ ký Gate 7 `d9bfba5b…` trước 2 chỉnh nhỏ sang `ec172950…`).
> - **`AC-UXR-09`:** Giữ trung thực **`UAT_PENDING · OWNER-ONLY`** chờ Owner trực tiếp kiểm tra trên **Đồ án 3 / Đồ án 4**.

---

## 0. Bước chuẩn bị — Khởi động lại Server Harness trên bản build cuối & lấy mật khẩu

> [!IMPORTANT]
> Trên máy hiện đang có tiến trình Harness cũ (**`PID 11908`**) lắng nghe tại `http://127.0.0.1:4795` với dữ liệu `%LOCALAPPDATA%\AH-Reform-UAT`.
> Agent **không tự ý tắt tiến trình của Owner**. Hãy bấm **`Ctrl + C`** ở cửa sổ terminal đang chạy `PID 11908` (hoặc chạy `Stop-Process -Id 11908` nếu muốn) rồi khởi chạy lại bằng bản build cuối bên dưới để nạp đầy đủ giao diện `dist/` (`f7ee022c…`) và các bản vá mới nhất.

### Cách A — Khởi chạy từ mã nguồn (trực tiếp trên dữ liệu `AH-Reform-UAT` sẵn 4 tài khoản)

Mở **Windows PowerShell #1** tại `D:\Multi-Agents-Harness`:

```powershell
Set-Location D:\Multi-Agents-Harness
$env:HARNESS_DATA_DIR = "$env:LOCALAPPDATA\AH-Reform-UAT"
$env:HARNESS_PORT = "4795"
$env:HARNESS_OPEN_BROWSER = "0"
node Tools/AgentHarness/src/server.mjs
```

Mở **Windows PowerShell #2** lấy mật khẩu đăng nhập cục bộ:

```powershell
Get-Content "$env:LOCALAPPDATA\AH-Reform-UAT\owner_local_secret.key"
```

Mở Microsoft Edge / Chrome vào **`http://127.0.0.1:4795`** và dán mật khẩu vừa lấy để đăng nhập.

### Cách B — Đóng gói & chạy thử bản Windows Portable (`0 node_modules`, `0` bước build runtime)

```powershell
Set-Location D:\Multi-Agents-Harness
$portableDir = "$env:LOCALAPPDATA\AH-Portable-UAT"
if (Test-Path $portableDir) { Remove-Item -Recurse -Force $portableDir }
node Tools/AgentHarness/scripts/package_windows.mjs --out-dir $portableDir

Set-Location $portableDir
$env:HARNESS_DATA_DIR = "$env:LOCALAPPDATA\AH-Reform-UAT"
$env:HARNESS_PORT = "4796"
$env:HARNESS_OPEN_BROWSER = "0"
node src/server.mjs
```

Mở trình duyệt vào **`http://127.0.0.1:4796`** (dùng cùng mật khẩu của `AH-Reform-UAT`).

---

## Phần A — Nghiệm thu trực tiếp trên giao diện (Step-by-Step)

### Bước 1 — Công tắc tự xoay tài khoản cùng hãng không bị khóa khi đang làm mới (`AC-UXR-02`, `OL-2026-12-05-A02`)
1. Ở thanh điều hướng bên trái, bấm **`Tài khoản và hạn mức`**.
2. Kiểm tra đầu trang chỉ có đúng **1 công tắc Opt-in duy nhất**: **`Tự xoay tài khoản trả phí cùng hãng theo thứ tự ưu tiên`** (mặc định **`Đang tắt`**), không còn công tắc rời ở từng thẻ tài khoản.
3. Bấm **`Làm mới hạn mức`** ở đầu trang, rồi **ngay trong lúc tiến trình đang quét**, bấm tích bật công tắc **`Tự xoay tài khoản trả phí cùng hãng theo thứ tự ưu tiên`**.
4. **Tiêu chí PASS:**
   - Công tắc bấm được ngay (không bị mờ/khóa bởi nút làm mới), hiện nhãn **`Đang lưu…`** ngắn rồi chuyển sang **`Đang bật`**.
   - Bấm **`F5`** tải lại trang → đăng nhập lại → công tắc vẫn giữ **`Đang bật`**. (Gạt tắt lại nếu bạn muốn giữ mặc định TẮT.)

### Bước 2 — Thứ tự ưu tiên tách riêng theo từng hãng (`AC-UXR-01`)
1. Tại trang **`Tài khoản và hạn mức`**, quan sát 2 nhóm tài khoản:
   - Nhóm **Codex** (`bito148pro@gmail.com` & `dquangvinh2005@gmail.com`): đánh số riêng **`Ưu tiên #1`**, **`Ưu tiên #2`**.
   - Nhóm **Antigravity** (`cattuong500t@gmail.com` PRO & `bito145pro@gmail.com` PRO): đánh số riêng **`Ưu tiên #1`**, **`Ưu tiên #2`**.
2. Bấm mũi tên **`↑` / `↓`** để đảo vị trí 2 tài khoản trong nhóm **Codex**.
3. **Tiêu chí PASS:**
   - Nhóm Codex đổi hạng tức thì (`#1 ↔ #2`) trong khi thứ tự nhóm Antigravity **không thay đổi**.
   - Sau **`F5`** (và sau khi khởi động lại server), thứ tự ưu tiên mới của cả hai hãng được giữ nguyên.

### Bước 3 — Tải hạn mức Antigravity & Luồng `+ Thêm tài khoản Antigravity mới` (`AC-UXR-07`, `OL-2026-12-05-A02`)
1. Bấm **`Làm mới hạn mức`** và quan sát:
   - Hiện tiến độ từng bước **`Đang làm mới (1/N)…`**.
   - Khi quét lần 2 liên tiếp (warm refresh trong 15 phút), thẻ Antigravity cập nhật nhanh và **không bị xóa trắng** thành `Chưa có số liệu live`; nếu một lần đo bận/timeout, thẻ giữ thanh `%` gần nhất kèm nhãn vàng **`Số liệu cũ lúc HH:mm`**.
2. Bấm **`Thêm tài khoản`** → chọn **`Antigravity`** → bấm **`+ Thêm tài khoản Antigravity mới`** (nếu muốn kiểm luồng hiện link Google OAuth `agy 1.5.24`):
   - **Tiêu chí PASS:** Trạng thái chuyển sang **`Bước 2/3`** và hiển thị đường link đăng nhập Google trong vài giây (không kẹt mãi ở `Bước 1/3`); nếu bấm **`Hủy`**, hộp thoại đóng gọn và công tắc tự xoay tài khoản ở ngoài vẫn bấm bình thường.

### Bước 4 — Chat thật với 2 nick Codex Business (`bito148pro` 17–19% & `dquangvinh2005`) và Antigravity PRO (`cattuong500t` / `bito145pro`) (`AC-UXR-06`, `OL-2026-12-05-A03`)
1. Mở một dự án (ví dụ `D:\Multi-Agents-Harness` hoặc **Đồ án 3 / Đồ án 4**) và bấm **`+ Phiên mới`**.
2. Chọn hồ sơ **`bito148pro@gmail.com`** (đang ở mức ~17–19% — kiểm trực tiếp việc đã gỡ vùng chết `11%..23%` cho chat tương tác), chế độ **`Plan Only`**, và gửi một câu hỏi ngắn yêu cầu trả lời có Markdown + dẫn link 1 tệp trong dự án (ví dụ: *"Tóm tắt cấu trúc thư mục dự án bằng Markdown gồm bảng 3 dòng, 1 khối code ngắn và chèn link [README.md](README.md#L1-L5)."*).
3. **Tiêu chí PASS:**
   - Yêu cầu gửi thành công (**không** bị chặn `409 WAIT_RESOURCE` ở mức 17–19%).
   - Ngay khi đang chạy, hộp tiến trình **`ExecutionTimeline`** hiển thị **chấm pulse chuyển động**, **đồng hồ đếm giây thực (`00:01`, `00:02`…)** và **tên các bước đang làm thực tế** từ `codex --json` (`Đang suy luận…`, `Đang đọc tệp…`, `Đang soạn phản hồi…`).
   - Sau khi hoàn tất, bấm **`F5`** và đăng nhập lại: giữ nguyên đúng **1** phản hồi duy nhất.
4. Lặp lại thao tác tương tự với **`dquangvinh2005@gmail.com`** và tài khoản **Antigravity PRO** (`cattuong500t@gmail.com` hoặc `bito145pro@gmail.com`) để xác nhận luồng `agy --output-format stream-json` cũng hiển thị pulse, timer, các bước hoạt động và câu trả lời đầy đủ.

### Bước 5 — Phản hồi Markdown kiểu CLI & Tab `/viewer` xem tệp (`AC-UXR-03`, `AC-UXR-04`)
1. Trên phản hồi Orchestrator vừa nhận, kiểm tra:
   - Tiêu đề, bảng GFM, danh sách, inline code có màu nhấn nổi bật; code block có nút **`Sao chép`** hoạt động.
   - Link tệp (như `README.md#L1-L5` hoặc `Program.cs#L2`) hiển thị thành thẻ link xanh kiểu Antigravity.
2. Bấm trực tiếp vào thẻ link tệp đó.
3. **Tiêu chí PASS:**
   - Mở **tab trình duyệt mới** tại `/viewer?projectId=...&path=...` (**tuyệt đối không có `token`, `bearer`, `secret` trên thanh địa chỉ URL**).
   - Tệp `.md` hiển thị Markdown đẹp; tệp code (`.cs`, `.ts`, `.mjs`…) hiển thị số dòng cố định và **tô sáng đúng dòng `#L...`**.
   - Quay lại tab khung chat: vị trí cuộn của khung chat vẫn được giữ nguyên.

### Bước 6 — Thu gọn / Mở rộng hai đầu cho tin dài (`AC-UXR-05`)
1. Gửi một prompt dài tối thiểu **7–8 dòng** (dùng `Shift + Enter` để xuống dòng) để nhận một phản hồi dài `>= 6` dòng.
2. **Tiêu chí PASS:**
   - Cả khung **Prompt của Owner** lẫn **Phản hồi của Orchestrator** đều hiện nút **`Thu gọn`** ở **cả phía trên và phía dưới** khung tin.
   - Bấm **`Thu gọn`** ở đáy khung: nội dung rút gọn còn **2–3 dòng xem trước** (có dấu cắt gọn) và màn hình tự cuộn về đầu tin nhắn.
   - Bấm **`Mở rộng`**: hiện lại trọn vẹn nội dung.
   - Tin nhắn ngắn `< 6` dòng **không** hiện nút thu gọn thừa.

### Bước 7 — Giao diện Sáng/Tối & Bố cục Mobile (`390×844`) (`AC-UXR-03`, `AC-UXR-05`)
1. Bấm chuyển đổi **Light / Dark Mode** trên thanh công cụ: xác nhận bảng Markdown, code block, thẻ link tệp và trang `/viewer` đổi tông màu rõ ràng, không chói/mất chữ.
2. Nhấn `F12` → bật Device Toolbar kích thước **`390×844`**: xác nhận bảng Markdown cuộn ngang gọn trong khung, nút thu gọn hai đầu và thanh điều hướng đáy hoạt động mượt không tràn màn hình.

### Bước 8 — Hạng mục Owner-Only (`AC-UXR-09` · `UAT_PENDING · OWNER-ONLY`)
- Thử mở trực tiếp **Đồ án 3 / Đồ án 4** trên giao diện thật, đánh giá trải nghiệm đọc Markdown, mở link tệp `/viewer`, tốc độ làm mới Antigravity và gạt công tắc xoay tài khoản theo quy trình làm việc hằng ngày của bạn.

---

## Phần B — Bộ lệnh kiểm chứng API, Bảo mật & Kiểm thử tự động (đã kiểm chạy sống 100%)

### B.1 — Kiểm sống API Công tắc xoay, Header bảo mật `/viewer` & Biên đọc tệp `/api/project/file-content`

Chạy trong **Windows PowerShell** khi server Harness đang chạy tại `http://127.0.0.1:4795` (sửa `$baseUrl` và `$dataDir` nếu bạn mở cổng/thư mục khác):

```powershell
$baseUrl = "http://127.0.0.1:4795"
$dataDir = "$env:LOCALAPPDATA\AH-Reform-UAT"
$secret  = (Get-Content (Join-Path $dataDir "owner_local_secret.key") -Raw).Trim()

$login = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/auth/login" `
  -ContentType "application/json" `
  -Body (@{ username = "owner"; password = $secret; workspaceType = "BUSINESS" } | ConvertTo-Json)
$headers = @{ Authorization = "Bearer $($login.token)" }

# 1) Kiểm tra công tắc xoay cùng hãng (GET -> POST true -> POST false)
$rot0 = Invoke-RestMethod -Method Get -Uri "$baseUrl/api/account-profiles/rotation-policy" -Headers $headers
Write-Host ("1) Rotation initial=" + $rot0.policy.sameProviderPaidAutoRotationEnabled)

$rotOn = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/account-profiles/rotation-policy" -Headers $headers `
  -ContentType "application/json" -Body (@{ sameProviderPaidAutoRotationEnabled = $true } | ConvertTo-Json)
Write-Host ("2) Rotation set true=" + $rotOn.policy.sameProviderPaidAutoRotationEnabled)

$rotOff = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/account-profiles/rotation-policy" -Headers $headers `
  -ContentType "application/json" -Body (@{ sameProviderPaidAutoRotationEnabled = $false } | ConvertTo-Json)
Write-Host ("3) Rotation restored false=" + $rotOff.policy.sameProviderPaidAutoRotationEnabled)

# 2) Kiểm tra header bảo mật trang /viewer (CSP, frame-ancestors 'none', Referrer-Policy: no-referrer)
$viewerResp = Invoke-WebRequest -Method Get -Uri "$baseUrl/viewer" -UseBasicParsing
Write-Host ("4) /viewer status=" + $viewerResp.StatusCode + " | CSP=" + ($viewerResp.Headers["Content-Security-Policy"] -match "frame-ancestors 'none'") + " | Referrer=" + $viewerResp.Headers["Referrer-Policy"])

# 3) Kiểm tra /api/project/file-content (200 hợp lệ, 403 chặn .env, 404 tệp không tồn tại)
$proj = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/projects/open" -Headers $headers `
  -ContentType "application/json" -Body (@{ projectPath = "D:\Multi-Agents-Harness" } | ConvertTo-Json)
$projectId = $proj.orchestrationProjectId

$okFile = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/project/file-content" -Headers $headers `
  -ContentType "application/json" -Body (@{ projectId = $projectId; path = "AGENTS.md" } | ConvertTo-Json)
Write-Host ("5) /api/project/file-content AGENTS.md ok=" + $okFile.ok + " | isMarkdown=" + $okFile.isMarkdown + " | language=" + $okFile.language)

foreach ($probe in @(".env", "khong-ton-tai-uat-probe.txt")) {
  try {
    Invoke-RestMethod -Method Post -Uri "$baseUrl/api/project/file-content" -Headers $headers `
      -ContentType "application/json" -Body (@{ projectId = $projectId; path = $probe } | ConvertTo-Json) | Out-Null
    Write-Host ("UNEXPECTED_200: " + $probe)
  } catch {
    $statusCode = [int]$_.Exception.Response.StatusCode
    $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
    $errBody = $reader.ReadToEnd()
    Write-Host ("6) Probe " + $probe + " -> HTTP " + $statusCode + " | " + $errBody)
  }
}
```

**Kết quả PASS mong đợi cho B.1:**
- `1)` trả `False` (hoặc trạng thái hiện tại); `2)` trả `True`; `3)` trả `False`.
- `4)` trả `/viewer status=200 | CSP=True | Referrer=no-referrer`.
- `5)` trả `AGENTS.md ok=True | isMarkdown=True | language=markdown` (hoặc tương đương theo schema `file`).
- `6)` `.env` → **HTTP `403`** (`ERR_FILE_VIEW_FORBIDDEN`); `khong-ton-tai-uat-probe.txt` → **HTTP `404`** (`ERR_FILE_NOT_FOUND`).

### B.2 — Bộ kiểm thử tự động & kiểm tĩnh nhanh

Chạy tại `D:\Multi-Agents-Harness`:

```powershell
Set-Location D:\Multi-Agents-Harness
npm run typecheck:frontend
node Tools/AIControlPlane/build_architecture_graph.mjs --check
node Tools/AIControlPlane/scan_javascript_rules.mjs
node Tools/AIControlPlane/scan_secrets.mjs
node --test Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs Tools/AgentHarness/test/test_phase3_stage32_multi_account_watchdog_and_hardening.mjs Tools/AgentHarness/test/test_phase2_usage_parser_and_watchdog.mjs Tools/AgentHarness/test/test_live_chat_and_file_difference_endpoints.mjs
```

*(Tùy chọn — sau khi bạn tắt server UAT cũ đang chiếm cổng `4795`, có thể chạy thêm lệnh dưới đây để chốt nốt `Ca 23.6–23.7` cho đủ `326/326` hồi quy 26 REQ:)*

```powershell
node --test Tools/AgentHarness/test/test_foundation.mjs
```
