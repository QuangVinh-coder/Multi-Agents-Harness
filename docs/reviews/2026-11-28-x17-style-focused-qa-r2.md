# QA độc lập X17 · Tên nội bộ và đồ thị mô-đun trình duyệt · Vòng 2

QA S4 `x17-style-focused-sol-qa`, Codex 6.2 Sol High. Ticket `readability-x17-style-focused`. Revision `8f6cdd534c34505e525342edc7ff679898d694ee9bfadef70d07713d988dc6ef`, nhánh `agents/branches/refactor/lane5-x17-readable-internals/codex-x17-executor`. Baseline `naming2`, ứng viên `style-final`. `style-focused-revision.json` và `BRANCH_MANIFEST.json` xác nhận lineage độc lập, đúng 11 tệp được phép, hash khớp cây ứng viên và nhánh ảo. Tính lại revision từ manifest và baseline. So với revision FAIL Vòng 1 `88e4cc045a5ef4daaf6d0b3761fbcbd0b00e7d4325940b86940269fbd5e43eaf`, 10/10 SHA-256 tệp cũ giữ nguyên.

| Frozen finding và hồi quy | Kết quả tự chạy |
| --- | --- |
| F-01 · CLOSED | Tệp bổ sung duy nhất `Tools/AgentHarness/src/controllers/browser/chat_controller.js` có SHA-256 `d369395fbdf7294be7c7c13d8008f4db1ca242468a249f6a0588b8745de1db5e`. Acorn xác nhận một import và sáu vị trí callee. Thay đúng bảy token `h` → `createHtmlElement` từ baseline tạo lại nguyên byte của tệp ứng viên. |
| Liên kết ESM | `node --input-type=module -e "await import('./Tools/AgentHarness/src/views/harness_application.js')"` nạp được trên ứng viên. Phép kiểm bổ sung xác nhận `buildWorkspaceViewModel` và `buildUiActionPayload` vẫn là hàm từ entrypoint. Lượt trước chặn ngay vì thiếu export `h`. |
| CDP headless và Portable Windows | 8/8 trên ứng viên, 0 skip. Gồm dựng form và đăng nhập, đổi dự án với SSE, chat, xử lý xung đột, mở CLI Portable, panel và chẩn đoán. Baseline `naming2` 8/8, Vòng 1 của làn 0/8. Chạy với thư mục ngắn APPDATA, LOCALAPPDATA, TEMP cùng cấp và PATH gồm Node, Git, công cụ Windows. |
| Cú pháp và máy quét | `node --check` tệp bổ sung PASS. JSCC 31 tệp, 0 blocker và 3 advisory độ dài như Vòng 1. Scanner bí mật riêng tệp bổ sung 0/0. |

Bằng chứng trực tiếp `x17-style-focused-qa-r2-exact.log` và `x17-style-focused-qa-r2-cdp.log`. Báo cáo `x17-style-focused-qa.md` lưu Vòng 1 cùng kết quả QR, SHA, SSE, VCS và sai lệch đếm bản ghi SQLite cùng PID trên cả hai cây. Biên kiểm Vòng 2 là F-01 và hồi quy từ tệp bổ sung. Không có finding bắt buộc còn mở hoặc hồi quy mới. Không chạy provider thật, đọc tệp chứa thông tin ký, ký Company hoặc thay đổi cây nguồn trong lượt này.

VERDICT: QA_PASS
