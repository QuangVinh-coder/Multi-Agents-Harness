# Hướng dẫn Nghiệm thu Runtime Reliability & Dynamic Model Capability (`OL-2026-12-04-A14`)

> **Ngày cập nhật:** 04/12/2026 19:12 +07:00 · **Trạng thái:** `READY_FOR_OWNER_UAT` (chưa `git commit` / `git push`)
> **Phạm vi:** Khắc phục triệt để lỗi khóa toàn bộ model Gemini (`ENTITLEMENT_SNAPSHOT_EXPIRED`) & `Chưa có số liệu live` trên Antigravity, mở khóa ghi thực tế `Workspace Write` / `Auto-Orchestrate` / Multi-Agent Worker trên Windows, và củng cố kỷ luật kiểm chứng **Real User Journey Verification** sẵn sàng chuyển sang **Đồ án 4**.

---

## 0. Bước chuẩn bị — Lệnh Terminal khởi chạy & lấy mật khẩu đăng nhập (`owner_local_secret.key`)

> [!IMPORTANT]
> Nếu trên máy đang mở sẵn một tiến trình Harness cũ chạy vào `%LOCALAPPDATA%\AH-Reform-UAT`, hãy **tắt tiến trình cũ** (nhấn `Ctrl + C` ở cửa sổ terminal cũ) trước khi mở lại.
> Ngay khi khởi động lại bằng bản đã vá, `reconcileLeases()` sẽ **tự động thu hồi 2 khóa cách ly mồ côi (`QUARANTINED` rỗng của tiến trình đã thoát)** trong `AH-Reform-UAT\broker\broker_state.db` mà vẫn giữ fail-closed 100% với mọi tiến trình còn sống.

### Cách A — Khởi chạy từ mã nguồn (trực tiếp trên dữ liệu `AH-Reform-UAT` có sẵn các tài khoản đã liên kết)

Mở **Windows PowerShell #1** tại `D:\Multi-Agents-Harness` và chạy:

```powershell
Set-Location D:\Multi-Agents-Harness
$env:HARNESS_DATA_DIR = "$env:LOCALAPPDATA\AH-Reform-UAT"
$env:HARNESS_PORT = "4795"
$env:HARNESS_OPEN_BROWSER = "0"
node Tools/AgentHarness/src/server.mjs
```

Mở **Windows PowerShell #2** để lấy mật khẩu đăng nhập cục bộ của Owner:

```powershell
Get-Content "$env:LOCALAPPDATA\AH-Reform-UAT\owner_local_secret.key"
```

Sau đó mở trình duyệt (Microsoft Edge / Chrome) vào **`http://127.0.0.1:4795`** và dán mật khẩu vừa lấy để đăng nhập.

### Cách B — Đóng gói và chạy thử bản Windows Portable (`0 node_modules`, `0` bước build runtime)

Nếu muốn kiểm thêm bản **Windows Portable** độc lập (dùng chung dữ liệu hoặc dữ liệu riêng):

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

Lấy mật khẩu đăng nhập (nếu dùng chung `AH-Reform-UAT` thì dùng lại cùng mật khẩu):

```powershell
Get-Content "$env:LOCALAPPDATA\AH-Reform-UAT\owner_local_secret.key"
```

Mở trình duyệt vào **`http://127.0.0.1:4796`** để kiểm bản Portable. *(Khi muốn test dữ liệu trống hoàn toàn, đổi `$env:HARNESS_DATA_DIR` sang `"$env:LOCALAPPDATA\AH-Portable-Clean-UAT"` rồi đọc `owner_local_secret.key` tương ứng trong thư mục đó.)*

---

## 1. Kiểm tra trực tiếp trên giao diện (Step-by-Step)

### Bước 1 — Làm mới hạn mức & xác minh quyền model từ Sidebar
1. Đăng nhập vào Harness trên Microsoft Edge (`http://127.0.0.1:4795` cho bản nguồn hoặc `http://127.0.0.1:4796` cho bản Portable), mở bất kỳ dự án nào (ví dụ `Multi-Agents-Harness` hoặc `D:\Test`).
2. Ở góc dưới bên trái (**Tài khoản và hạn mức**), bấm nút **Làm mới**.
3. **Tiêu chí PASS đo được:**
   - Thanh hạn mức của cả **Codex** (`Ctuet`, `Không gian làm việc của MAI Kain`) và **Antigravity** (`Antigravity (Ô #3)` ULTRA, `Antigravity (Ô #1)` PRO) hiển thị số `% còn lại` thực cho cả `5h` và `7d` (không còn `Chưa có số liệu`).
   - Không có lỗi đỏ (`[role="alert"]`).
   - Mở danh sách **Model** trong Chat Composer: nhóm **Antigravity** mở khóa bình thường các model hợp lệ với chế độ `Plan Only` (`Gemini 4 Neon`, `Gemini 4 Carbon`, `Orchestrator (Carbon)`), trong khi model sai vai trò (ví dụ `Gemini 4 Hydrogen` — chỉ dùng cho `COMMENTER`) vẫn bị khóa rõ lý do `Chỉ dùng cho vai ...`.
   - **Đợi hơn 65 giây** rồi mở lại dropdown **Model**: các model Gemini **vẫn giữ trạng thái mở khóa** (TTL xác minh quyền `15 phút`, tách riêng khỏi TTL cache hạn mức `60 giây`).

### Bước 2 — Làm mới từ trang Tài khoản và hạn mức (toàn bể + từng thẻ)
1. Bấm menu **Tài khoản và hạn mức** ở sidebar.
2. Kiểm tra nhãn trên thẻ `dquangvinh2005@gmail.com` (**ULTRA**) và `bito148pro@gmail.com` (**PRO**).
3. Bấm nút **Làm mới hạn mức** ở đầu trang, chờ hoàn tất; sau đó bấm nút **Làm mới** riêng trên thẻ `dquangvinh2005@gmail.com`.
4. **Tiêu chí PASS đo được:**
   - Cả hai thẻ hiển thị `5h` và `7d` live thật, `Model live: Đã xác minh quyền`, liệt kê đúng danh sách model live, không có vòng xoay lỗi hay `ENTITLEMENT_SNAPSHOT_EXPIRED`.
   - Bấm **Thêm tài khoản** (Antigravity): ô `bitopronhatkaka@gmail.com` (`Test-C` không đủ điều kiện) vẫn ở trạng thái chưa liên kết / không mở khóa trái phép.

### Bước 3 — Chuyển đổi Codex ↔ Gemini, gửi tin nhắn thật, đa lượt & F5 / Restart
1. Quay lại mục **Chat**, bấm **`+ New Session`**, chọn chế độ **`Plan Only`**.
2. Chọn tài khoản **Codex** (`GPT-6.2-Sol`, `medium`) → gõ tin nhắn 1 (ví dụ: `Hãy ghi nhớ mã UAT-CODEX-01 và trả lời OK.`) → bấm **Gửi**.
3. Sau khi nhận phản hồi `OK`, gửi tin nhắn 2: `Mã tôi vừa nhắc là gì?` → xác nhận Agent trả lời đúng `UAT-CODEX-01`.
4. Ngay trong cùng phiên chat, đổi dropdown **Tài khoản** sang **Antigravity (Ô #3)** và **Model** sang **Gemini 4 Neon** (không bị vòng phụ thuộc khóa chéo) → gửi tiếp 2 lượt tương tự với mã `UAT-GEMINI-02`.
5. Bấm **F5** (đăng nhập lại bằng mật khẩu cục bộ), sau đó tắt hẳn server Harness rồi khởi động lại và mở lại phiên vừa chat.
6. **Tiêu chí PASS đo được:**
   - Cả Codex lẫn Gemini trả lời thực tế đầy đủ trên khung chat (không lỗi `500`/`403`/`PROFILE_LEASE_BUSY`).
   - Sau F5 và sau restart server hoàn toàn, toàn bộ lịch sử 4 lượt chat còn nguyên và model Gemini vẫn mở khóa bình thường.

### Bước 4 — Chuyển dự án & Global Account Pool
1. Bấm **`+ Mở dự án`** trên sidebar, mở một thư mục dự án khác (ví dụ `D:\Test` hoặc dự án Đồ án 4).
2. **Tiêu chí PASS đo được:** Toàn bộ bể tài khoản Codex và Antigravity vẫn hiện đủ, chuyển qua lại và gửi tin nhắn thực tế được ngay mà không phải liên kết lại.

### Bước 5 — Kiểm tra `Workspace Write` bằng nút **`+ Tạo làn ghi`** (1 bấm, không cần terminal)

> **Lưu ý:** Chế độ `Workspace Write` chỉ mở quyền ghi cho **Codex** (`GPT-6.2-Sol`, tự chọn mức `high` nếu đang ở `medium`) trên làn cách ly riêng để bảo vệ cây dự án gốc của bạn.

1. Bấm **`+ New Session`** (hoặc đứng ở bất kỳ phiên chat nào của dự án đang mở).
2. Ở thanh Composer bên dưới:
   - Chọn **Chế độ:** `Workspace Write`
   - Chọn **Tài khoản:** `Ctuet` hoặc `Không gian làm việc của MAI Kain` *(Codex)*
   - Chọn **Model:** `GPT-6.2-Sol`
3. Gõ yêu cầu vào ô chat (ví dụ: `Hãy tạo tệp uat_check.txt trong thư mục làm việc hiện tại với nội dung UAT_OK rồi trả lời DONE.`).
4. Bấm nút **`+ Tạo làn ghi`** ngay cạnh ô **Làn** → giao diện tự tạo phiên + duyệt Grant `EXECUTOR` + mở làn cách ly **`lane-write-...`**, tự chọn sẵn làn đó và **giữ nguyên câu prompt bạn vừa gõ**.
5. Bấm **Gửi**.
6. **Tiêu chí PASS đo được:**
   - Codex **thực sự tạo được tệp trên đĩa** (trả lời `DONE`, không báo "chỉ có quyền đọc").
   - Bấm nút **Quay lại đây** ngay dưới tin nhắn bạn vừa gửi: hộp thoại hiện tên tệp **`uat_check.txt`** đang được theo dõi thực tế.
   - Cây dự án gốc vẫn sạch nguyên (tệp mới chỉ nằm trong thư mục làn cách ly cho tới khi bạn duyệt tích hợp).

---

## 2. Những mục minh bạch giữ ở `UAT_PENDING · OWNER-ONLY`

- **Đăng nhập Google OAuth thật bằng tài khoản trình duyệt cá nhân của Owner** trên ô WSL2 mới hoặc đổi nick Google thật.
- **Tài khoản Antigravity gói Free thực tế trên host:** `Harness-Antigravity-Test-B` (Free) đã bị gỡ khỏi WSL trên máy trước đó; cách ly quyền gói Free (`gemini-4-hydrogen` mở, khóa `neon`/`carbon`) đã được chứng minh tự động ở `AC-REF-04` trong `test_dynamic_model_entitlement_and_dispatch.mjs`, còn trên máy thật đã xác minh trực tiếp `ULTRA` (`dquangvinh2005@gmail.com`), `PRO` (`bito148pro@gmail.com`) và tài khoản không đủ điều kiện `Test-C` (`bitopronhatkaka@gmail.com`).

---

## 3. Tóm tắt bằng chứng kỹ thuật đã chạy trước khi bàn giao UAT

- **Hành trình người dùng thật 14/14 mục (`REAL_RUNTIME`, 0 mock, Microsoft Edge thật, server thật, CLI thật, Source + Windows Portable):** Đạt 100% (tự chữa lành lease `QUARANTINED` mồ côi, làm mới Sidebar & Accounts, giữ quyền qua 65s, Codex ↔ Gemini đa lượt giữ ngữ cảnh, F5 + restart server, chuyển dự án + Global Account Pool, `Workspace Write` tạo `ruj_verified.txt` + Rewind Preview GUI, `Auto-Orchestrate` steering + Antigravity ULTRA Orchestrator + Codex Worker thật tạo `multi_agent_note.txt` + tích hợp 3 chiều qua `windows_m4_guard.exe`, và **Windows Portable** `0 node_modules` `packageSha256: a0642e15...`).
- **Tự động & Cổng tĩnh trên đúng revision cuối:** `166/166` test PASS (`151/151` 8 suite lõi/quản trị + `15/15` CDP/Playwright Desktop & Mobile Source+Portable), Clean-Room Portable `ok: true` (`packageSha256: c44b07da...`), `tsc --noEmit` `exit 0`, `vite build` `exit 0`, `build_architecture_graph.mjs --check` `0` drift (`78` nodes / `221` edges), `scan_javascript_rules.mjs` `0` blocker / `0` nợ mới `BR-026`, `scan_secrets.mjs` `0/0`.
