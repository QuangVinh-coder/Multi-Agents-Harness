# Hướng dẫn Nghiệm thu UX Liên kết Tài khoản Antigravity (`antigravity-account-ux`)

- **Ngày lập:** `2026-12-04 16:23 +07:00`
- **Yêu cầu gốc của Owner:** `OL-2026-12-04-A10` (7 quyết định thiết kế UX) & `OL-2026-12-04-A11`
- **Plan tham chiếu:** [`docs/plans/2026-12-04-plan-antigravity-account-ux.md`](../plans/2026-12-04-plan-antigravity-account-ux.md) (`planSha256: 62c14a7247ad734f9a475631125b5df25f838dcb9ca03f336e062f2f4da28049`)
- **Revision đã tích hợp (`company-integrate`):** `8090a96a22a10c5775dbe2c1e5a2e65b0b2b17c1d0e800e01d17a8e93b0e3dc3` (`15/15` tệp Allowed Files)
- **Trạng thái hiện tại:** `READY_FOR_OWNER_UAT` (`7/7` tiêu chí kỹ thuật `AC-AGY-UX-01..07` đạt QA S4 R2 & CTO S5 `G1–G10` 10/10; còn duy nhất **`AC-AGY-UX-08`** chờ Owner tự đăng nhập Google OAuth thật).

---

## 1. Tóm tắt những gì đã thay đổi & đã kiểm chứng kỹ thuật

| Hạng mục | Trước đây | Sau khi thiết kế lại | Bằng chứng kỹ thuật |
|---|---|---|---|
| **Ngôn ngữ hiển thị mặt chính** | Hiện `WSL 2`, `distro`, `Distro mẫu`, `Tên distro mới`, `User Linux`, `Harness-Antigravity-Test-A`. | Ẩn toàn bộ thuật ngữ kỹ thuật vào mục thu gọn **`Chi tiết kỹ thuật`** / **`Tùy chọn khác`**. | `AC-AGY-UX-01` PASS (Playwright Edge Desktop + Mobile) |
| **Tiêu đề thẻ & nhận diện gói** | Chỉ thấy tên distro vô nghĩa, không biết Gmail nào hay gói gì. | Tiêu đề luôn ưu tiên **Gmail** + huy hiệu màu **`ULTRA`** / **`PRO`** / **`FREE`**; ô trống hiện **`Ô trống #N — Chưa đăng nhập`**; tên gợi nhớ là phụ trợ tùy chọn. | `AC-AGY-UX-02` PASS |
| **Lưu kết quả kiểm tra cục bộ** | Mỗi lần mở lại phải bấm kiểm tra tay từng ô. | Tự động quét nền các ô chưa có thông tin, lưu tại tệp cache cục bộ chỉ Owner đọc được (`antigravity-wsl-ui-cache.json`, khóa NTFS ACL 3 SID tin cậy; **0 byte email thô** trong SQLite/backup/log/SSE). | `AC-AGY-UX-03`, `AC-AGY-UX-07` PASS |
| **Thêm tài khoản mới** | Bắt chọn distro mẫu, gõ tên distro mới khó hiểu. | 1 nút dẫn hướng **`+ Thêm tài khoản Antigravity mới`**: tự ưu tiên dùng lại ô trống có sẵn, chỉ nhân bản khi hết ô trống rồi mở luồng đăng nhập Google. | `AC-AGY-UX-04` PASS (`AC-AGY-UX-08` chờ Owner UAT live OAuth) |
| **Thao tác trên mỗi thẻ** | 5 nút xếp dày đặc trên từng thẻ. | **1 nút chính theo đúng trạng thái** (`Gỡ khỏi Harness` / `Dùng tài khoản này` / `Đăng nhập Google`), nút phụ gom trong **`Tùy chọn khác`** (`Đổi tài khoản Google`, `Đổi tên gợi nhớ`, `Làm mới thông tin`, `Chi tiết kỹ thuật`, `Xóa không gian`). | `AC-AGY-UX-05` PASS |
| **Đồng bộ ra màn hình chính & bảo vệ Linux cá nhân** | Thẻ ngoài bể tài khoản không rõ Gmail/gói; có nguy cơ hiển thị nhầm Linux cá nhân. | Đồng bộ **Gmail + huy hiệu gói + tên gợi nhớ** sang **Tài khoản và hạn mức**, chạy được cả ở **Standby Mode** (0 dự án mở); tách riêng Linux cá nhân không cài Antigravity xuống cuối và **khóa hoàn toàn nút Xóa** (cả UI lẫn API `400`). | `AC-AGY-UX-06` PASS |

- **Hồ sơ kiểm định độc lập:** QA S4 R1→R2 ([`qa-r1.md`](../reviews/2026-12-04-antigravity-account-ux-qa-r1.md) · [`qa-r2.md`](../reviews/2026-12-04-antigravity-account-ux-qa-r2.md), `6/6` lỗi đã đóng kèm test hồi quy), CTO S5 ([`cto-s5.md`](../reviews/2026-12-04-antigravity-account-ux-cto-s5.md), `CTO_APPROVE`), Clean-Room Portable (`packageSha256: 7d592775...`, `0 node_modules`, `0 .pyc`), `scan_secrets.mjs` `0/0`.

---

## 2. Bước 0 — Khởi động Harness cục bộ sạch để nghiệm thu (0 đốt quota LLM)

Mở **Windows PowerShell** tại `D:\Multi-Agents-Harness` và chạy cụm lệnh sau (dùng thư mục dữ liệu tách biệt `%LOCALAPPDATA%\AH-UX-UAT`, **không** đụng tới `%LOCALAPPDATA%\AH-Stage32-UAT` hay Đồ án 4):

```powershell
Set-Location D:\Multi-Agents-Harness
$env:HARNESS_DATA_DIR = "$env:LOCALAPPDATA\AH-UX-UAT"
$env:HARNESS_PORT = "4795"
$env:HARNESS_OPEN_BROWSER = "0"
node Tools/AgentHarness/src/server.mjs
```

Mở một cửa sổ PowerShell thứ 2 để lấy mật khẩu đăng nhập cục bộ của Owner:

```powershell
Get-Content "$env:LOCALAPPDATA\AH-UX-UAT\owner_local_secret.key"
```

Sau đó mở trình duyệt (Microsoft Edge / Chrome) vào **`http://127.0.0.1:4795`** và dán mật khẩu cục bộ vừa lấy để vào giao diện Harness.

*(Lưu ý: các bước `UAT-UX-01` → `UAT-UX-08` bên dưới chỉ kiểm tra giao diện quản lý tài khoản và đọc trạng thái CLI — **không** gửi prompt chat nên không tiêu quota LLM.)*

---

## 3. Kế hoạch nghiệm thu từng bước (`UAT-UX-01` → `UAT-UX-08`)

### `UAT-UX-01` — Mở hộp thoại ở Standby Mode & kiểm tra sạch thuật ngữ kỹ thuật
1. Ở trạng thái **chưa mở dự án nào** (Standby Mode), vào tab **Tài khoản và hạn mức** → mục **Antigravity** → bấm **Thêm / Quản lý tài khoản Antigravity**.
2. Chờ khoảng 5–15 giây để hệ thống tự quét nền lần đầu các không gian đang có trên máy.
3. **Kỳ vọng đạt:**
   - Mặt chính hộp thoại **không xuất hiện** các từ `WSL 2`, `distro`, `Distro mẫu`, `Tên distro mới`, `User Linux`, hay tên thô kiểu `Harness-Antigravity-Test-A`.
   - Các ô đã đăng nhập hiện **Gmail làm tiêu đề chính** kèm huy hiệu màu **`ULTRA`** / **`PRO`** / **`FREE`** (hoặc `Chưa rõ gói` nếu CLI không trả gói).
   - Các ô chưa đăng nhập hiện **`Ô trống #N — Chưa đăng nhập`**.
   - Mỗi thẻ chỉ có **1 nút chính** rõ nghĩa và menu thu gọn **`Tùy chọn khác`**.

### `UAT-UX-02` — Liên kết 1 chạm & đồng bộ ra màn hình "Tài khoản và hạn mức"
1. Chọn 1 tài khoản đã đăng nhập (ví dụ tài khoản `FREE` hoặc `PRO`), bấm nút chính **`Dùng tài khoản này`**.
2. Đóng hộp thoại và nhìn thẻ tài khoản Antigravity ở màn hình **Tài khoản và hạn mức**.
3. **Kỳ vọng đạt:**
   - Liên kết thành công ngay cả khi chưa mở dự án nào.
   - Thẻ ngoài **Tài khoản và hạn mức** hiện đồng bộ **Gmail**, **huy hiệu gói (`ULTRA`/`PRO`/`FREE`)**, hạn mức `5h` / `7d` và danh mục model khả dụng.
   - Khi mở lại hộp thoại, nút chính trên thẻ đó đã tự đổi thành **`Gỡ khỏi Harness`**.

### `UAT-UX-03` — Đặt, sửa, xóa Tên gợi nhớ (Nickname) & chặn nhập sai
1. Trên một thẻ tài khoản (đang liên kết hoặc chưa liên kết), mở **`Tùy chọn khác`** → **`Đổi tên gợi nhớ`**.
2. Nhập thử một tên gợi nhớ (ví dụ `Nick chính Đồ án 4`) rồi lưu.
3. Thử nhập một chuỗi có ký tự `@` (ví dụ `abc@gmail.com`) rồi lưu.
4. Thử xóa trống ô tên gợi nhớ rồi lưu.
5. **Kỳ vọng đạt:**
   - Khi đặt tên gợi nhớ: **Gmail vẫn là tiêu đề chính**, tên gợi nhớ chỉ hiển thị bổ sung gọn gàng (đồng bộ cả trong hộp thoại lẫn thẻ ngoài **Tài khoản và hạn mức**).
   - Khi nhập chuỗi có `@`: hệ thống chặn và báo lỗi tiếng Việt rõ ràng (tránh nhầm với Gmail thật).
   - Khi xóa trống: tên gợi nhớ biến mất sạch, thẻ quay về hiển thị gọn theo Gmail.

### `UAT-UX-04` — Khởi động lại server & kiểm tra cache cục bộ
1. Quay lại PowerShell đang chạy Harness, bấm **`Ctrl+C`** để tắt server.
2. Chạy lại đúng lệnh `node Tools/AgentHarness/src/server.mjs` (giữ nguyên `HARNESS_DATA_DIR` và `HARNESS_PORT`).
3. Bấm **F5** trên trình duyệt, đăng nhập lại và mở lại **Tài khoản và hạn mức** → hộp thoại quản lý Antigravity.
4. **Kỳ vọng đạt:**
   - Ngay khi mở lại, Gmail, huy hiệu gói và tên gợi nhớ hiện ra **tức thì** từ cache cục bộ mà không bị trắng thông tin hay phải đợi quét lại từ đầu.
   - Thẻ ngoài **Tài khoản và hạn mức** vẫn giữ đúng tài khoản đã liên kết.

### `UAT-UX-05` — Chi tiết kỹ thuật thu gọn & bảo vệ Linux cá nhân
1. Mở **`Tùy chọn khác`** trên 1 thẻ bất kỳ → mở **`Chi tiết kỹ thuật`**.
2. Kiểm tra phần cuối danh sách (nếu máy có cài Linux cá nhân không chứa Antigravity như Ubuntu/Debian dùng riêng).
3. **Kỳ vọng đạt:**
   - Thông tin kỹ thuật (tên không gian nền, tài khoản hệ thống) chỉ hiện khi Owner chủ động mở **`Chi tiết kỹ thuật`**.
   - Nếu có Linux cá nhân không cài Antigravity: bị tách xuống mục riêng ở cuối danh sách và **tuyệt đối không có nút Xóa**.

### `UAT-UX-06` (`AC-AGY-UX-08` — Hạng mục Owner-only) — Thêm tài khoản mới / Đổi tài khoản Google thật
1. Bấm nút **`+ Thêm tài khoản Antigravity mới`** ở đầu hộp thoại (hoặc mở **`Tùy chọn khác`** → **`Đổi tài khoản Google`** trên 1 ô thử).
2. Thực hiện đăng nhập Google OAuth trên trình duyệt theo hướng dẫn hiển thị trên màn hình.
3. **Kỳ vọng đạt:**
   - Không cần chọn distro mẫu hay gõ tên distro thủ công: hệ thống tự chọn ô trống sẵn có (hoặc tự tạo không gian mới nếu hết ô trống).
   - Hoàn tất đăng nhập Google xong, giao diện tự nhận diện Gmail + huy hiệu gói và tự đưa vào danh sách tài khoản của Harness.

### `UAT-UX-07` — Gỡ khỏi Harness, Giao diện Sáng/Tối & Mobile `390×844`
1. Trên tài khoản đã liên kết ở `UAT-UX-02`, bấm **`Gỡ khỏi Harness`** → xác nhận tài khoản biến mất khỏi bể chính nhưng vẫn giữ nguyên đăng nhập trong hộp thoại để bấm **`Dùng tài khoản này`** lại bằng 1 chạm.
2. Chuyển qua lại giữa **Giao diện Sáng (Light)** và **Giao diện Tối (Dark)**.
3. Thu hẹp cửa sổ trình duyệt về kích thước điện thoại (hoặc mở DevTools `Ctrl+Shift+M` chọn `390×844`).
4. **Kỳ vọng đạt:**
   - Huy hiệu `ULTRA` / `PRO` / `FREE`, nút chính và menu `Tùy chọn khác` rõ nét, không vỡ chữ, không tràn ngang ở cả Light/Dark và Mobile.

### `UAT-UX-08` *(Tùy chọn)* — Xác nhận an toàn khi Xóa không gian thử
1. Chỉ thử trên **1 ô thử không dùng nữa** (không thử trên tài khoản đang dùng cho Đồ án 4): mở **`Tùy chọn khác`** → **`Xóa không gian`**.
2. Gõ thử một chuỗi sai (ví dụ `xoa` hoặc `ABC`) → xác nhận nút Xóa vẫn bị khóa.
3. Nếu không muốn xóa thật, bấm **Hủy**. Chỉ gõ đúng **`XOA`** và xác nhận nếu bạn thật sự muốn xóa hẳn không gian thử đó khỏi máy.

---

## 4. Nghiệm thu kết hợp Đợt Cải tổ Wave 0–3 (nếu bạn kiểm luôn cùng phiên)

Sau khi xong UX Antigravity ở trên, nếu bạn muốn chốt luôn 3 mục nghiệm thu của đợt cải tổ **Wave 0 → Wave 3** (Model động 3 tầng + gửi 1 lượt chat thật + che xám quyền Free vs Pro/Ultra), xem nhanh 3 bước `UAT-OWNER-01..03` trong:
- [`docs/owner_review/2026-12-03-huong-dan-nghiem-thu-cai-to-agent-va-model-dong.md`](2026-12-03-huong-dan-nghiem-thu-cai-to-agent-va-model-dong.md)

---

## 5. Bảng ghi nhận kết quả nghiệm thu của Owner

Khi thử xong, bạn chỉ cần nhắn lại theo mẫu ngắn:

```text
Kết quả nghiệm thu antigravity-account-ux:
- UAT-UX-01 (Sạch thuật ngữ & tự quét nền): PASS / FAIL
- UAT-UX-02 (Liên kết 1 chạm & đồng bộ bể): PASS / FAIL
- UAT-UX-03 (Tên gợi nhớ & chặn @): PASS / FAIL
- UAT-UX-04 (Restart server giữ cache): PASS / FAIL
- UAT-UX-05 (Chi tiết kỹ thuật & bảo vệ Linux cá nhân): PASS / FAIL
- UAT-UX-06 / AC-AGY-UX-08 (Thêm mới / OAuth Google thật): PASS / FAIL / CHƯA THỬ
- UAT-UX-07 (Gỡ khỏi Harness, Light/Dark, Mobile): PASS / FAIL
- UAT-UX-08 (Xác nhận xóa XOA — tùy chọn): PASS / BỎ QUA
Góp ý / điểm cần chỉnh (nếu có): ...
Quyết định tiếp theo: [Đẩy lên GitHub / Giữ cục bộ / Mở Đồ án 4]
```
