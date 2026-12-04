# Nghiệm thu Desktop · Chặng 3.1 R8 (đã đạt `QA_PASS` + `CTO_APPROVE` `G1–G10` 10/10)

Phạm vi `OL-2026-12-02-A19..A24` (Revision R8 `9729BB9E...`) gồm: đối chiếu giao diện Desktop 1:1 theo prototype, kiểm 6 lỗi chức năng thực tế, kiểm **Antigravity Live Usage (`agy.exe 1.5.22`)** đồng bộ tức thì (`5h/7d`, `ACC-09 QUOTA:OK`, sidebar trái), và 2 mục Owner-only `UAT_PENDING` (`F-05` hộp thoại chọn thư mục Windows native & hoàn tất OAuth trên trang bên thứ ba thật). [Prototype đã duyệt](2026-12-02-phase3-hybrid-ux-prototype.html)

## 1. Khởi chạy bản nguồn R8 trên dữ liệu thử

Chạy trong **PowerShell cửa sổ 1** từ gốc repository `D:\Multi-Agents-Harness`. Mỗi lần mở dùng thư mục dữ liệu riêng (nhớ tắt server thử cũ bằng `Ctrl+C` nếu cổng `4791` đang chạy bản trước):

```powershell
Set-Location D:\Multi-Agents-Harness
$env:HARNESS_DATA_DIR = Join-Path $env:LOCALAPPDATA ("AH-Stage31-R8-UAT-" + [guid]::NewGuid())
$env:HARNESS_PORT = "4791"
Write-Output $env:HARNESS_DATA_DIR
npm run build:frontend
node Tools/AgentHarness/src/server.mjs
```

Mở **PowerShell cửa sổ 2** để in và tự động sao chép khóa đăng nhập (`owner_local_secret.key`) vào clipboard:

```powershell
$latestUatDir = Get-ChildItem "$env:LOCALAPPDATA\AH-Stage31-R8-UAT-*" -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1
$secretKey = (Get-Content (Join-Path $latestUatDir.FullName "owner_local_secret.key") -Raw).Trim()
Write-Output "Thư mục dữ liệu: $($latestUatDir.FullName)"
Write-Output "Secret key: $secretKey"
Set-Clipboard -Value $secretKey
```

*(Hoặc nếu đã biết chính xác đường dẫn vừa in ở cửa sổ 1: `Get-Content "<đường-dẫn-vừa-in>\owner_local_secret.key"`.)*

Mở URL loopback **`http://127.0.0.1:4791`**, dán khóa đăng nhập vừa sao chép. Dừng server thử bằng `Ctrl+C` sau khi xong. Các bước dưới đây có thể thực hiện mà không gửi prompt tới model.

## 2. Đối chiếu Desktop

1. Ở cửa sổ 1440 × 960, đối chiếu Dark và Light với prototype. Trang đăng nhập phải nằm giữa màn hình. Desktop phải có logo khối lập phương, hai cột điều khiển gọn và khung chat ở giữa. Trong Dark Mode, cuộn lịch sử hoặc nội dung dài và xác nhận thanh cuộn mảnh, tối. Kéo cột phải đến độ rộng nhỏ nhất và kiểm đủ ba tab trên cùng một hàng.
2. Khi bể rỗng, kiểm cảnh báo cùng nút **Thêm tài khoản** nằm ngay trên thẻ soạn tin. Ô soạn nằm trên thanh chọn chế độ/model. Nút đính kèm mở trình chọn ảnh từ chuột và từ bàn phím, rồi hiển thị ảnh nháp sau khi chọn PNG. Xóa ảnh nháp và kéo tay nắm ở đỉnh để kiểm chiều cao ô soạn.
3. Với phiên có sẵn, kiểm avatar, hai badge model, số liệu ngữ cảnh và nút **Thu gọn phản hồi**. PASS khi chỉ phản hồi được chọn thu gọn và mở lại đủ nguyên văn. Mở hộp thoại thêm tài khoản và kiểm khoảng cách tới hai mép màn hình theo mỗi chiều cân nhau.
4. Với `R4-02`, mở một phiên đã có phản hồi ở viewport 1440 × 900, bật Dark Mode và đối chiếu cùng viewport với prototype. PASS khi cột trái theo thứ tự **Dự án → + New Session → Lịch sử đoạn chat → Điều hướng**, nút tạo phiên nằm ngay trước lịch sử và ô tìm phiên nằm phía trên menu điều hướng.

## 3. Kiểm sáu hành vi

| Hành vi | Thao tác và điều kiện PASS |
|---|---|
| Codex qua npm | Trên Windows có shim Codex và npm vendor, mở **Tài khoản và hạn mức → Codex → Thêm tài khoản → Đăng nhập tài khoản**. PASS khi Harness mở luồng OAuth qua tệp `codex.exe` native. Có thể bấm **Hủy** sau khi thấy luồng bắt đầu. Với máy thử thiếu native executable, yêu cầu phải trả `503 ERROR_ACCOUNT_SIGN_IN_UNAVAILABLE` cùng thông báo kiểm tra cài đặt CLI. |
| Git for Windows | Bấm biểu tượng **Startup Doctor**. Với Git báo `git version 2.53.0.windows.2`, hàng Git phải ghi `OK` và hiện đủ `2.53.0.windows.2`. Kiểm các đầu ra Git sai định dạng qua ca contract `R4-04` ở phần 4. |
| Tài khoản CLI phát hiện | Mở **Tài khoản và hạn mức**, bấm **Làm mới hạn mức**. Khối tài khoản cục bộ phải có nhà cung cấp, tên workspace, loại gói, trạng thái và phần trăm cửa sổ đã đo căn phải. Bể thử rỗng vẫn giữ cảnh báo khi quay lại Chat. |
| Antigravity Windows, WSL2 & Live Usage (R8) | Mở **Tài khoản và hạn mức → Antigravity → Thêm tài khoản → Liên kết tài khoản Antigravity trên Windows (agy.exe)**. PASS khi xuất hiện đúng 1 hồ sơ **Antigravity Windows (agy.exe)**, hiển thị **ngay `%` thật ở cả 2 thanh `5h` và `7d`** kèm mốc reset (không còn chữ *"Chưa có số liệu live"*), bấm **Xem chi tiết (`ACC-09`)** thấy ngay `AUTHENTICATED`, `CAPABLE`, `QUOTA:OK`, `POLICY:ALLOWED`, và khối **Tài khoản và hạn mức** ở cuối thanh bên trái cập nhật ngay `% còn lại` của Antigravity mà không cần bấm **Làm mới**. Trên máy có WSL2, hộp thoại cho chọn binding; trên máy chưa đăng nhập `agy`, trả `409 ERROR_ANTIGRAVITY_NATIVE_SIGN_IN_REQUIRED`. |
| Mở dự án Windows native (`F-05` · Owner-only) | Ở cột trái bấm **+ Mở dự án**, chọn thư mục trên hộp thoại Windows thật rồi kiểm dự án xuất hiện trong danh sách và giữ nguyên trạng thái. |
| Phân vai qua F5 | Mở dự án A, vào **Phân vai và model** rồi chỉnh một dòng. Mở dự án B và chọn preset khác. Nhấn F5, đăng nhập lại, mở từng dự án và kiểm đúng preset, model, mức suy luận của từng dự án. |
| Favicon và Remote Bridge | Tải lại trang, kiểm biểu tượng khối lập phương và mở trực tiếp `/favicon.ico` trong tab thử. Trong Network, URL này trả `204`. Với Remote Bridge ở `NOT_REGISTERED`, mở **Truy cập từ xa**. PASS khi phần Bridge hiện hướng dẫn mở Harness trên điện thoại qua Tailscale/LAN. |

## 4. Hồi quy dành cho Orchestrator

Chạy Desktop contracts và Frontend distribution sau build. Hai bộ kiểm bao phủ Codex npm vendor, parser phiên bản, capability và giới hạn Antigravity native, lưu phân vai và `/favicon.ico`. Chạy Playwright Edge, scanner và Windows Portable Clean-Room ngoài sandbox Executor.

Trong [Desktop contracts](../../Tools/AgentHarness/test/test_phase3_desktop_contracts.mjs), `R4-01` kiểm lần lượt tệp đăng nhập thiếu hoặc rỗng, phiên hết hạn, phiên hợp lệ, liên kết lặp lại và giới hạn một tài khoản native. `R4-04` kiểm rằng `git version 2.53.0.windows..` và `warning 2.53.0.garbage` trả `null`. Các ca này và kiểm tra Desktop thật chờ chạy ngoài sandbox Executor.

