# QA độc lập X17 · Tên nội bộ, DOM, QR, SHA và SSE · Vòng 1

QA S4 `x17-style-focused-sol-qa`, Codex 6.2 Sol High. Ticket `readability-x17-style-focused`. Revision đăng ký `88e4cc045a5ef4daaf6d0b3761fbcbd0b00e7d4325940b86940269fbd5e43eaf`, nhánh `agents/branches/refactor/lane5-x17-readable-internals/codex-x17-executor`. Đối chiếu baseline `naming2`, ứng viên đầy đủ `style-final`, bytes nhánh ảo và SHA-256 trong manifest Công ty. Cả 10 tệp khớp, không phát sinh tệp ngoài phạm vi. Tính lại revision từ SHA-256 baseline và manifest. `authorLineage` gồm một Orchestrator và hai Executor, độc lập với QA.

## F-01 · Required · Giao diện không nạp được vì chat vẫn nhập tên cũ

- Vị trí `Tools/AgentHarness/src/controllers/browser/chat_controller.js:6` và export cuối `Tools/AgentHarness/src/views/workspace_view.js`. Luật JSCC-02, JSCC-03 và tiêu chí giữ hành vi X17.
- Ứng viên xuất `createHtmlElement`; `chat_controller.js` vẫn nhập `h` và gọi tên đó tại sáu vị trí. Từ `style-final`, `node --input-type=module -e "await import('./Tools/AgentHarness/src/views/harness_application.js')"` trả `SyntaxError: The requested module '../../views/workspace_view.js' does not provide an export named 'h'`. Cùng lệnh ở `naming2` nạp được.
- CDP headless với các thư mục tạm ngắn và PATH giới hạn đạt 0/8 trên ứng viên ở revision này. Ca đầu hết thời gian chờ `#login-form`; ca Portable cũng không có form đăng nhập. Baseline `naming2` đã đạt 8/8 khi kiểm điểm vào đổi tên. Trang Harness không chạy JavaScript đến bước dựng giao diện vì lỗi liên kết ESM.
- Sửa tối thiểu ở revision mới bằng cách bổ sung `chat_controller.js` vào phạm vi duyệt, cập nhật một import và sáu chỗ gọi. Chạy lại phép import từ entrypoint và CDP headless Windows loopback. `node --check` vẫn cần chạy nhưng không tự liên kết export giữa mô-đun.

## Kiểm chứng khác trên đúng ứng viên

| Hạng mục | Kết quả |
| --- | --- |
| Cú pháp và scanner | `node --check` 10/10. JSCC 31 tệp, 0 blocker, 3 advisory độ dài từ mã trước. Scanner bí mật src 0/0. |
| Nguồn thực thi | AST tương đương ở 9 tệp sau khi hoàn nguyên các tên nội bộ, inline lại literal lỗi VCS và chuẩn hóa cặp ngoặc trong body đơn đã đổi. Bản đối chiếu giữ xác nhận thứ tự trong hàm dựng DOM, tạo hash, đăng nhập và serialize SSE. |
| QR và SHA | QR trả chính xác cùng ma trận, `pathData`, `size` trên 83 đầu vào, gồm đủ độ dài ASCII từ 0–78 và mẫu Unicode. 4 đầu vào sai có cùng lỗi. SHA-256 baseline và ứng viên cùng khớp Node crypto trên 301 mẫu, gồm các ngưỡng padding. UX QR/Remote/allowlist 4/4. |
| SSE, policy, usage | Sáu ca `Ca 19`, `Ca 22` qua đủ policy, payload, cursor, giới hạn byte, replay và đóng SSE. Ba ca `Ca 17` về usage dùng tiến trình fixture và đều PASS. |
| Khóa tiến trình và VCS | Bốn ca `Ca 20a`, `Ca 23.5` và claim/release của `Ca 23.6` PASS. Ca hai CLI đếm bản ghi mở SQLite thất bại với hai bản ghi cùng PID thắng ở cả baseline và ứng viên. Tôi tự chạy lại đúng ca trên hai cây trong cùng môi trường và xác nhận lỗi trùng khớp. AST `instance_lock.mjs` không đổi. Đây là sai lệch baseline được ghi nhận riêng. |

Advisory VCS-02. Hai vòng lặp đã đổi biến trong `createHtmlElement` ở dòng 237 và 244 chưa có chú thích ngay trên. JSDoc đã mô tả dữ liệu đầu vào. Nếu bổ sung trong vòng sửa F-01, ghi ngắn vì sao thuộc tính được duyệt để gắn sự kiện/thuộc tính và vì sao con được duyệt để ghép DOM hoặc văn bản.

Bằng chứng tự chạy tại `x17-style-focused-qa-exact.log`, `x17-style-focused-qa-cdp.log`, `x17-style-focused-qa-foundation.log`, `x17-style-focused-qa-lock-naming2.log`, `x17-style-focused-qa-lock-style-final.log`, `x17-style-focused-qa-sse.log`, `x17-style-focused-qa-qr.log` và `x17-style-focused-qa-probes.log`. Không gọi provider hoặc sửa cây ứng viên. Trong bước đầu tôi trích trường metadata từ tệp đăng ký trước khi thấy trình bao JSON cũng chứa thông tin ký. Không in, dùng giá trị ký hoặc thực hiện ký. Kiểm tra revision cuối chạy lại chỉ với manifest revision, grant và `BRANCH_MANIFEST.json`.

Frozen Finding Set Vòng 1 gồm F-01.

VERDICT: QA_FAIL
