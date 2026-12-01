# Hướng Dẫn Sử Dụng — Agent Harness v3 (Windows Portable)

Tài liệu hướng dẫn thực hành đầy đủ cho **Agent Harness v3** (đã hoàn tất Chặng M3: M3.1 + M3.2 + M3.3, `0` thư viện ngoài `node_modules`, chạy trực tiếp trên **Node.js 24**).

---

## 1. Yêu cầu hệ thống

- **Hệ điều hành:** Windows 10/11 (cũng hỗ trợ macOS / Linux khi chạy trực tiếp bằng Node).
- **Node.js:** phiên bản **24.x** (đã tích hợp sẵn `node:sqlite` và `WebSocket`).
- **CLI AI tùy theo gói bạn sử dụng:**
  - OpenAI Codex CLI (`codex.exe`)
  - Google Antigravity CLI (`agy.exe`)
  - Anthropic Claude Code CLI (`claude.exe`) *(tùy chọn)*
- **VCS (tùy chọn):** Plastic SCM (`cm.exe`), Git (`git.exe`), hoặc thư mục dự án thường không có VCS.

---

## 2. Cách khởi chạy ứng dụng

### Cách A — Dùng bản Windows Portable (Khuyên dùng hằng ngày)
Bạn có thể copy thư mục bản Portable (`AgentHarness-win-x64-M3-FINAL`) ra bất kỳ ổ đĩa nào ngoài `%TEMP%` và ngoài OneDrive (ví dụ `D:\Apps\AgentHarness` hoặc `C:\Apps\AgentHarness`), sau đó:

1. **Bấm đúp `Launch-AgentHarness-GUI.vbs`** để chạy gọn không hiện cửa sổ dòng lệnh đen (tự động mở trình duyệt tới `http://127.0.0.1:4790`).
2. Hoặc chạy **`Start-AgentHarness.cmd`** nếu muốn xem log trực tiếp trên cửa sổ console.

> **Lưu ý an toàn khi bấm đúp nhiều lần:** Harness có khóa đơn thể (**Single-Instance Lock**) và dải cổng động **`4790..4799`**. Nếu ứng dụng đang chạy sẵn, bấm đúp lần 2 sẽ không gây crash mà tự mở lại đúng URL đang hoạt động.

### Cách B — Chạy trực tiếp từ mã nguồn repo
Mở PowerShell tại thư mục gốc dự án và chạy:

```powershell
$env:HARNESS_OPEN_BROWSER = "1"
node Tools/AgentHarness/src/server.mjs
```

### Nơi lưu dữ liệu cục bộ (`HARNESS_DATA_DIR`)
Harness **không tạo rác vào cây mã nguồn dự án** và tự định vị kho dữ liệu theo 4 tầng:
1. Biến môi trường `HARNESS_DATA_DIR` (nếu bạn tự đặt, ví dụ `D:\AH`).
2. Thư mục `<AppDir>\data` khi đặt file cờ `.portable` cạnh launcher.
3. **Mặc định trên Windows:** `%LOCALAPPDATA%\AH` (`C:\Users\<TenBan>\AppData\Local\AH`) — ghi được không cần quyền Admin, không bị OneDrive đồng bộ và không bị Windows Storage Sense xóa như `%TEMP%`.

> **Khuyến nghị tốc độ (OWNER-ONLY):** Để giảm tải quét thời gian thực của Windows Defender khi chạy nhiều lane, bạn có thể tự thêm thư mục `%LOCALAPPDATA%\AH` (hoặc `HARNESS_DATA_DIR` bạn chọn) vào danh sách **Windows Security → Exclusions**.

---

## 3. Đăng nhập lần đầu

1. Khi mở lần đầu, ứng dụng tự sinh khóa bảo mật cục bộ tại:
   ```text
   %LOCALAPPDATA%\AH\owner_local_secret.key
   ```
   *(Hoặc trong `<HARNESS_DATA_DIR>\owner_local_secret.key` nếu bạn tự đặt biến môi trường.)*
2. Mở file `owner_local_secret.key`, sao chép toàn bộ chuỗi khóa.
3. Dán vào ô mật khẩu trên màn hình **Đăng nhập Agent Harness** và bấm **Đăng nhập**.
4. Nếu muốn tự đặt mật khẩu riêng cho phiên chạy, đặt biến môi trường `HARNESS_OWNER_PASSCODE` trước khi khởi chạy `server.mjs`.

> **Bảo mật:** Khóa phiên chỉ truyền qua header `Authorization` trên địa chỉ cục bộ `127.0.0.1`, tuyệt đối không đưa vào URL và không lưu khóa cứng trong mã nguồn.

---

## 4. Làm quen giao diện Chat-First

Giao diện gồm **2 cột tinh gọn**:

### 4.1 Thanh bên trái (Sidebar)
| Khu vực | Chức năng |
|---|---|
| **`+ New Session`** | Mở phiên trò chuyện mới sạch với Orchestrator trong dự án đang chọn. |
| **`Lịch sử đoạn chat`** | Tách riêng nổi bật ngay dưới `+ New Session`: có ô tìm kiếm lọc nhanh, danh sách các đoạn chat của dự án đang chọn kèm trạng thái & giờ tạo, bấm 1 chạm mở lại đầy đủ các lượt hội thoại (kể cả sau khi tải lại trang), và nút **Xóa** (tự động chặn xóa nếu phiên đã tích hợp hoặc còn worker đang chạy). |
| **`Workspace / Projects`** | Danh sách các dự án đang quản lý kèm 2 nhãn tự nhận diện: **VCS** (`Plastic` / `Git` / `Plain`) và **Stack** (`Unity` / `Node` / `Python` / `Native`). Bấm **`+ Open Project`** rồi bấm **`Chọn thư mục trên Windows...`** để mở hộp thoại chọn thư mục Windows (hoặc dán đường dẫn thủ công). |
| **`Accounts & Usage`** | Trang tổng quan tài khoản gom rõ theo từng Agent (**OpenAI Codex CLI**, **Google Antigravity (Gemini 4)**, **Anthropic Claude Code**): xem mọi tài khoản phát hiện được + profile tự thêm, thanh `5h`/`7d`, giờ reset, huy hiệu `⚡ Fast 1.5x`, nút **Làm mới tất cả** và nút **`+ Add account`** luôn khả dụng kể cả khi đổi dự án. |
| **`Rules & Skills`** | Xem 2 nhóm tách bạch **`Harness Global Core`** và **`Project-Local`** được **merge không ghi đè** trong bộ nhớ (nếu trùng tên giữ nguyên cả 2 bản kèm nhãn **`Trùng tên · Đã gộp cả 2`**, không sửa file nào trong dự án), kèm công tắc bật/tắt kế thừa Global Core cho từng dự án. |
| **`Automation & Remote`** | Công tắc **Bật / Tắt Remote Access (Tailscale / LAN)** (mặc định TẮT khóa cứng `127.0.0.1`; khi bật hiện sẵn URL + **mã QR** + nút Copy URL + hướng dẫn 3 bước dùng PWA trên điện thoại không cần build APK), nút bật/tắt **`SmartKeepAwake`**, nút bật/tắt **`agy remote-control`**, và nút **`🎙 Nói tiếng Việt`** cho Voice-to-Ticket. |
| **`Role Routing Matrix`** | Bảng phân vai cho từng vị trí (`Orchestrator`, `Researcher`, `Lead`, `Executor`, `Tester`, `CTO`, `Commenter`) kèm **Preset 1 bấm**. |
| **`Account & Quota`** *(góc dưới)* | Nút **`+ Add account`** (luôn sáng ở mọi dự án, để trống `authDir` sẽ tự tạo trong `<dataDir>/profiles/`), nút **`Developer / Audit`** (kèm bảng chẩn đoán **`Startup Doctor`**) và nút **Đăng xuất**. |

### 4.2 Khung chính (Chat-First Canvas)
- **Header:** hiển thị tên dự án, đường dẫn, nhãn VCS/Stack, số Rules/Skills đã nạp và trạng thái kết nối thời gian thực **`Live`** / **`Standby`** (SSE `/api/events/stream`).
- **Dải `Lanes Realtime`:** mặc định **ẩn hoàn toàn** để màn hình gọn sạch. Chỉ tự hiện khi có worker nền đang chạy (`RESERVED` / `RUNNING`) và tự thu gọn thành thẻ tóm tắt 1 dòng khi worker hoàn tất.
- **Thanh cảnh báo `SCOPE_CONFLICT`:** nếu bạn nhắn tin đổi hướng mâu thuẫn với phạm vi worker đang sửa, thanh cảnh báo 1 dòng tự hiện với **2 nút rõ ràng**:
  - **`Dừng worker & áp hướng mới`** (`STOP_AND_APPLY`)
  - **`Để chạy xong rồi vá`** (`FINISH_THEN_PATCH`)
- **Luồng trò chuyện (`Chat Stream`):** hiển thị toàn bộ trao đổi với Orchestrator kèm cấu hình (`Mode · Model · Effort · Fast`) đã áp dụng cho từng lượt.

---

## 5. Sử dụng thanh Composer (Chọn Mode, Model, Effort & ⚡ Fast)

Ở đáy khung chat, ô nhập liệu tự động giãn theo nội dung khi gõ (`resize: none`, không còn dấu kéo lơ lửng trong khung) và có **thanh kéo sát mép viền trên khung `.composer`** để bạn kéo cao/thấp tùy ý. Bạn có toàn quyền tùy chỉnh độc lập từng thông số ở **mọi lượt chat** (bấm **`Ctrl + Enter`** hoặc nút **Gửi**):

1. **`Mode` (góc dưới trái):**
   - **`Auto-Orchestrate`:** cho phép Orchestrator tự chạy Pha 1 chỉ đọc (khảo sát/lập phương án) rồi trình kết quả.
   - **`Plan Only`:** chỉ phân tích và lập kế hoạch, không ghi file.
   - **`Workspace Write`:** cho phép triển khai/sửa mã trong vùng được ủy quyền.
2. **`Orchestrator Model` (góc dưới phải):** chọn model điều phối theo danh sách chính sách hiện hành (`Gemini 4 Neon`, `Gemini 4 Carbon`, `GPT-6.2 Sol`, `GPT-6.2 Astra`, `Claude Opus 5.5`...). Model `Gemini 4 Carbon` không còn bị khóa `OWNER-LOCKED`; khả năng chọn theo từng tài khoản thật sẽ đồng bộ tự động ở Phase 2 (`ACC-05`).
3. **`Effort` tách riêng:** chọn **`Low` · `Medium` · `High` · `XHigh`** độc lập với model (ví dụ chọn `Low` khi chỉ muốn hỏi nhanh).
4. **Nút gạt nhanh `⚡ Fast`:**
   - **Chỉ hiện khi model đang chọn thuộc Codex (`GPT-6.2 Sol` / `GPT-6.2 Astra`)**, tự động ẩn khi bạn chuyển sang Gemini hoặc Claude.
   - Khi gửi tin, toàn bộ `Mode`, `Model`, `Effort`, `Fast` được đính kèm trực tiếp vào yêu cầu gửi Orchestrator và lưu vết đầy đủ.

---

## 6. Thêm tài khoản (`+ Add account`), Theo dõi Quota `5h / 7d` & `⚡ Fast 1.5x`

Harness không gán cứng bất kỳ tài khoản hay email nào. Để thêm tài khoản:

1. Ở góc dưới thanh bên trái (**Account & Quota**), bấm **`+ Add account`**.
2. Điền thông tin profile:
   - **Profile ID:** tên định danh gọn do bạn đặt (ví dụ `codex-work`, `codex-personal`, `agy-main`).
   - **Provider:** chọn `Codex`, `Antigravity` hoặc `Claude Code`.
   - **Thư mục xác thực (`authDir`):** đường dẫn thư mục chứa phiên đăng nhập riêng của profile đó (khi chạy bản Portable mặc định, tạo thư mục con bên trong `%LOCALAPPDATA%\AH\profiles\<ten-profile>`, ví dụ `C:\Users\<TenBan>\AppData\Local\AH\profiles\codex-work`).
   - **Workspace:** chọn `BUSINESS` hoặc `PERSONAL`.
   - **Chế độ `⚡ Fast 1.5x` (cho Codex):**
     - **`Auto (Free Promo)`** *(mặc định)*: tự bật Fast 1.5x trên workspace `BUSINESS` tới hết `31/12/2026 23:59:59 (+07:00)`, tự tắt sau mốc khuyến mãi.
     - **`Always ON`:** luôn bật Fast 1.5x (kể cả trên `PERSONAL` hoặc sau thời hạn khuyến mãi).
     - **`OFF`:** luôn tắt Fast 1.5x.
3. Bấm **Thêm tài khoản**, sau đó bấm **Làm mới** trong khung `Account & Quota` để đọc sống mức tiêu thụ **`5h`** và **`7d`**.
   - **Antigravity:** đọc sống qua `agy --print "/usage" --output-format json` (`0` token, có cache giãn cách `>= 60s`).
   - **Codex:** đọc sống qua `codex.exe app-server`.
   - Khi chưa có dữ liệu sống hoặc CLI ngoại tuyến, giao diện hiển thị trung thực **`Chưa có số liệu live`** (không bịa số).

---

## 7. Cấu hình `Role Routing Matrix` & Preset 1 bấm

1. Bấm **`Role Routing Matrix`** ở thanh bên trái.
2. Chọn nhanh 1 trong các **Preset** nạp từ `.agents/config/model-policy.json` (hoặc bản policy mặc định đi kèm gói Portable):
   - **`Harness Default (Gemini + Codex)`** — Gemini điều phối và khảo sát. Codex thực thi và kiểm định.
   - **`Claude Code + Codex Hybrid`** — Claude Code điều phối/review, Codex thực thi.
   - **`All-Codex Team`** — toàn bộ dùng gói Codex.
   - **`All-Claude Code Team`** — toàn bộ dùng gói Claude Code.
3. Nếu bạn tự đổi Provider / Model / Effort của bất kỳ vai trò nào trong bảng, Preset tự động chuyển sang **`Custom`**.

---

## 8. Mở đa dự án (Unity, Python, Node, Native) & Cô lập Lane an toàn

1. Bấm **`+ Open Project`** trong mục `Workspace / Projects`, nhập thư mục gốc của dự án, chẳng hạn `D:\Projects\MyProject`, rồi bấm mở.
2. Harness tự nhận diện **VCS** (`Plastic` / `Git` / `Plain`) và **Stack** (`Unity` > `Node` > `Python` > `Native`):
   - **Dự án Unity:** tự động tạo `Library` vật lý riêng cho từng lane (không symlink/junction), bỏ qua thư mục sinh tự động ở gốc (`Library`, `Temp`, `Logs`, `Obj`, `Build`, `Builds`, `UserSettings`, `.vs`, `*.csproj`, `*.sln`), **bảo toàn 100% file `.meta` và mã GUID**, đồng thời giữ nguyên thư mục nguồn lồng như `Assets/Build/**`. Nếu phát hiện lane làm đổi GUID hoặc xóa mất `.meta` của asset đang sống, Harness chặn tích hợp trước khi ghi 1 byte nào ra cây chính.
   - **Dự án Python:** tự loại trừ `.venv`, `venv`, `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache` và dựng khung `.venv` vật lý cô lập theo lane.
   - **Dự án Native (CMake / Cargo / Makefile):** tự loại trừ đầu ra build và cô lập tại `.ah-native-build`.
   - **Chặn bí mật khi snapshot (`Secret Deny-List`):** tự động bỏ qua `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `.npmrc`, `.pypirc`, `id_rsa*`, `id_ed25519*`, `*secret*`, `*credentials*`, `PhotonAppSettings.asset` để không chép lọt bí mật sang lane.
3. **Hoàn tác an toàn (`Rollback Journal`):** trước khi tích hợp thay đổi về cây chính, Harness lưu bản sao preimage & WAL. Nếu có sự cố hoặc mất điện giữa chừng, chỉ hoàn tác đúng những file còn khớp postimage do Harness ghi — **không bao giờ ghi đè mất phần code bạn vừa tự sửa trong IDE**.

---

## 9. Ngăn `Developer / Audit` (dành khi cần kiểm toán)

- Mặc định **đóng hoàn toàn** để màn hình chính gọn sạch.
- Khi cần xem nhật ký kiểm toán (`Audit Log`), bấm **`Developer / Audit`** ở chân thanh bên trái; bấm đóng lại để giải phóng khỏi màn hình.

---

## 10. Tự đóng gói lại bản Windows Portable & Chạy kiểm thử

Khi bạn cập nhật mã nguồn trong `Tools/AgentHarness/**` và muốn đóng gói lại bản Portable sạch:

```powershell
# 1. Đóng gói bản Windows Portable ra thư mục mong muốn
node Tools/AgentHarness/scripts/package_windows.mjs --out-dir "D:\Apps\AgentHarness" --stage FINAL_RELEASE

# 2. Chạy kiểm thử Clean-Room (tự đóng gói ra thư mục sạch ngoài repo và kiểm toàn bộ luồng)
node Tools/AgentHarness/scripts/clean_room_smoke_test.mjs

# 3. Chạy bộ kiểm thử tự động (chạy tuần tự, không chạy song song)
node --test Tools/AgentHarness/test/test_project_stacks.mjs
node --test Tools/AgentHarness/test/test_browser_interface.mjs
node --test Tools/AgentHarness/test/test_orchestration.mjs
node --test Tools/AgentHarness/test/test_harness_end_to_end.mjs
```

---

## 11. Xử lý nhanh các sự cố thường gặp

| Tình huống | Cách xử lý |
|---|---|
| **Không đăng nhập được (`HTTP 401`)** | Kiểm tra lại file `%LOCALAPPDATA%\AH\owner_local_secret.key` (chú ý không dư dấu xuống dòng) hoặc kiểm tra xem bạn có đang đặt biến môi trường `HARNESS_OWNER_PASSCODE` khác không. |
| **Báo `ERR_DATA_DIR_FORBIDDEN`** | Bạn đang trỏ `HARNESS_DATA_DIR` vào `%TEMP%`, thư mục đồng bộ đám mây (`OneDrive`/`Dropbox`/`Google Drive`) hoặc bên trong một repo dự án. Hãy đổi sang thư mục thường như `D:\AH` hoặc để mặc định `%LOCALAPPDATA%\AH`. |
| **Cổng `4790` đang bận** | Không cần xử lý thủ công — Harness tự dò cổng trống kế tiếp trong dải `4790..4799` và in URL thật ra console/mở trình duyệt. |
| **Nút `+ Add account` báo lỗi `authDir`** | Đảm bảo đường dẫn `authDir` là thư mục có thật nằm trong vùng được phép (với bản Portable mặc định là thư mục con trong `%LOCALAPPDATA%\AH\profiles\`). |
| **Trạng thái hiển thị `Standby` thay vì `Live`** | Bình thường khi dự án đang chọn chưa bật phiên orchestration M3.2 hoặc chưa khớp `projectId` của phiên hiện tại; bấm chọn lại dự án gốc của phiên để kết nối lại luồng SSE. |
