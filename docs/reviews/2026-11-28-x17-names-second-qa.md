# QA độc lập X17 · Đổi tên điểm vào công cụ và ba bộ kiểm thử

- Ticket `readability-x17-names-second`. QA S4, Codex 6.2 Sol High. `authorLineage` của preview chỉ có `x17-names-second-orchestrator-author`, độc lập với lượt QA.
- Revision `0673213a054be900ee97692dca30ca5511e66c60afbd0785dd2247eed0f73ef7`, nhánh dự kiến `agents/branches/refactor/lane4-x17-command-test-names/codex-x17-executor`.
- Đối chiếu `names-second-preview.json` với baseline `naming1` và ứng viên đầy đủ `naming2`. Tự tính revision theo hợp đồng Company từ SHA-256 các tệp trước/sau và manifest. Khớp 29/29 đường dẫn gồm 6 bổ sung, 17 cập nhật và 6 `DELETE` với hash gốc tương ứng. Cả sáu đường dẫn đã xóa đều vắng mặt trên ứng viên.

| Kiểm chứng | Kết quả |
| --- | --- |
| Kiểm kê toàn bộ hai cây | Diff đúng 29 mục đã khai. Điểm vào mới gồm `log_owner_dialogue.mjs`, `scan_javascript_rules.mjs`, `scan_secrets.mjs`, `test_browser_interface.mjs`, `test_javascript_rules_scanner.mjs` và `test_user_experience_endpoints.mjs`. Với mã JavaScript, áp phép thay basename tạo lại đúng từng byte ứng viên. Hai `package.json` giữ nguyên khóa npm và mọi đích chạy Node tồn tại. |
| Tài liệu đang dùng | So thủ công ba tài liệu có thay đổi ngoài basename. Luật JSCC ghi đúng tên controller và quy tắc thu hồi của X17. Hai mẫu skill dẫn tới mô-đun và export hiện hành. Các tài liệu còn lại khớp phép thay basename. |
| Công cụ cục bộ | `node --check` đạt 6/6. Hai tên CLI ghi Owner log tạo nội dung APPROVAL tương ứng ở cây fixture riêng. `npm run scan:secrets` đạt 0/0. `scan_javascript_rules.mjs` quét 31 tệp, 0 blocker, 3 advisory độ dài từ các mô-đun đã có. Bộ test scanner 15/15. |
| Giao diện và điểm vào kiểm thử | `npm run test:ux` 15/15. Kiểm CDP headless Windows loopback 8/8, gồm CLI Portable. Kiểm thêm Node `--test` auto-discovery với các ca offline đã chọn, 8/8 mục, gồm nạp đủ bảy tệp test và clean-room smoke. |

Tự chạy trên Windows Node 24.14.0 với APPDATA, LOCALAPPDATA và TEMP tách thành các thư mục cùng cấp, đường dẫn ngắn, PATH gồm Node, Git và công cụ Windows. Lượt setup sớm dùng cây temp sâu hơn và thiếu Git tạo HTTP 500 trên hai ca dispatch. Chạy lại với cấu hình nói trên đạt toàn bộ 8/8. Bằng chứng tại `x17-names-qa-previews.log`, `x17-names-second-qa-inventory.log`, `x17-naming2-qa-scanner.log`, `x17-naming2-qa-ux-full.log`, `x17-naming2-qa-headless-short.log` và `x17-naming2-qa-default-discovery.log`. Phần dùng worker và quota chạy bằng fixture. Frozen Finding Set Vòng 1 rỗng. Kết luận áp dụng cho bytes và thao tác xóa trong preview. Đối chiếu revision đăng ký thật trùng hoàn toàn trước khi ký Company.

VERDICT: QA_PASS
