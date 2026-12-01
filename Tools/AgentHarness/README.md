# Agent Harness Windows Portable

Agent Harness quản lý luồng task nội bộ trên Windows, từ tiếp nhận yêu cầu và duyệt bảng phân công đến QA, CTO và receipt tích hợp. Ứng dụng phục vụ giao diện và API trên loopback, lưu phiên làm việc cùng dữ liệu nghiệp vụ bằng SQLite WAL.

## Chạy ứng dụng

Cần Node.js 24 trên `PATH` và trình duyệt hỗ trợ JavaScript modules. Giao diện và backend sử dụng các API có sẵn trong trình duyệt và Node.js. Giao diện tổ chức theo các component kiểu React Native với lớp ánh xạ sang DOM nằm trong `src/views/harness_application.js`.

Từ gốc nhánh, chạy `node Tools/AgentHarness/src/server.mjs`, rồi mở URL localhost mà máy chủ in ra. Đăng nhập bằng tài khoản `owner` và khóa trong `owner_local_secret.key` của thư mục dữ liệu, hoặc passcode cục bộ đã cấu hình bằng `HARNESS_OWNER_PASSCODE`.

- `HARNESS_PORT` hoặc `PORT` đặt cổng khi chạy trực tiếp. `HARNESS_PORT` được ưu tiên.
- `HARNESS_DATA_DIR` đặt thư mục dữ liệu. Mặc định là `AgentHarness_RuntimeData` trong thư mục tạm của hệ điều hành.
- Dữ liệu và token còn hiệu lực qua lần khởi động lại khi dùng cùng thư mục dữ liệu. Đăng xuất thu hồi token ngay.

## Năm không gian chức năng

| Tab | Công việc |
| --- | --- |
| Command | Tạo task `UI_ONLY` hoặc `CROSS_DOMAIN_UI_API`, kiểm tra đội đề xuất và duyệt Assignment Grant bằng mã Owner. |
| Lanes | Dispatch slot đã duyệt, cập nhật diff, ghi `QA_PASS` và `CTO_APPROVE` theo miền, tích hợp revision đủ chữ ký. |
| Mailbox | Gửi và trả lời tin nhắn theo task, kiểm tra payload của Finding, đối soát báo cáo nghiên cứu và lane trên đĩa. |
| Usage | Xem Antigravity và Codex theo tài khoản, chuyển workspace, giả lập quota `429` và reset cooldown. |
| Audit | Xem ba tầng ngữ cảnh, theo dõi sự kiện kiểm toán và thử khóa Grant. |

Mỗi lần sửa diff tạo revision từ nội dung mới. QA và CTO ký trên revision đó. Signatures của revision cũ bị thu hồi theo lane, và các tài khoản đã tham gia viết lane thuộc `authorLineage`. Codex hiển thị quota theo từng slot, kèm số lane đang dùng chung. Danh mục Antigravity hiển thị thời hạn Argon và khóa Owner của Carbon. Trường quota có giá trị `null` khi chưa có số liệu.

## Windows Portable

Từ gốc nhánh, đóng gói vào một thư mục ngoài nhánh. Ví dụ trong PowerShell:

```powershell
node Tools/AgentHarness/scripts/package_windows.mjs --out-dir "$env:TEMP\AgentHarness-Portable" --stage CANDIDATE_PRE_CTO --revision HEAD
```

Khi bỏ `--out-dir`, lệnh tạo một thư mục `AgentHarness-Release-*` trong thư mục tạm. Gói chứa `Start-AgentHarness.cmd`, `Launch-AgentHarness-GUI.vbs`, mã ứng dụng và `RELEASE_MANIFEST.json`. Manifest liệt kê SHA-256 của từng file và SHA-256 của gói theo thứ tự đường dẫn. `CANDIDATE_PRE_CTO` là giai đoạn ứng viên trước phê duyệt.

Mở một trong hai launcher bằng Windows Explorer. Launcher dùng Node.js trên `PATH` và mở trình duyệt mặc định tại `http://127.0.0.1:4790` sau khi server sẵn sàng. Bản portable dùng SQLite và dữ liệu trên đĩa cho các thao tác đối soát khi chạy ngoài repo. Trong repo có scripts điều phối, cầu nối sử dụng CLI cục bộ.

## Kiểm thử

Chạy hai lệnh từ gốc nhánh:

```powershell
node --test Tools/AgentHarness/test/test_harness_end_to_end.mjs
node Tools/AgentHarness/scripts/clean_room_smoke_test.mjs
```

Bộ E2E có tám ca. Clean-room smoke đóng gói ứng dụng trong thư mục tạm độc lập, tính lại hash từ đĩa, import server từ gói, chạy luồng HTTP đến khi có receipt, rồi khởi động lại để kiểm tra phiên và dữ liệu. Các ca kiểm thử đặt SQLite và gói portable trong `os.tmpdir()`, đóng server và xóa thư mục trong `finally`.
