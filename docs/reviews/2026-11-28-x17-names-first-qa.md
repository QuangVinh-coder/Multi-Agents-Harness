# QA độc lập X17 · Đổi tên bốn bộ kiểm thử

- Ticket `readability-x17-names-first`. QA S4, Codex 6.2 Sol High. `authorLineage` của preview chỉ có `x17-names-first-orchestrator-author`, độc lập với lượt QA.
- Revision `9c100bc96fab8438fa1b8895097038f2015bfee27e4a000d893d46e36f036c5e`, nhánh dự kiến `agents/branches/refactor/lane3-x17-test-names/codex-x17-executor`.
- Đối chiếu `names-first-preview.json` với baseline `cutover` và ứng viên đầy đủ `naming1`. Tự tính revision theo hợp đồng Company từ SHA-256 các tệp trước/sau và manifest. Khớp 13/13 đường dẫn gồm 4 bổ sung, 5 cập nhật và 4 `DELETE` với hash gốc tương ứng. Cả bốn đường dẫn đã xóa đều vắng mặt trên ứng viên.

| Kiểm chứng | Kết quả |
| --- | --- |
| Kiểm kê toàn bộ hai cây | Diff đúng 13 mục đã khai. Bốn tên đích là `test_foundation.mjs`, `test_orchestration.mjs`, `test_project_stacks.mjs`, `test_harness_end_to_end.mjs`. Áp phép thay basename vào các tệp trước đổi tên tạo lại tệp sau đổi tên đúng từng byte, kể cả các file dùng tên mới. |
| Điểm gọi | Hai `package.json` giữ nguyên các khóa lệnh npm và mỗi đích chạy Node tồn tại. So đầu ra Voice-to-Ticket qua hai bản, giữ nguyên mọi trường nghiệp vụ trừ đường dẫn test đổi tên trong câu hướng dẫn chạy. Trường thời điểm được xác nhận riêng. |
| Runtime cục bộ | `node --check` đạt 5/5. E2E `Ca 1` và `Ca 16` đạt 2/2 qua tên mới. Foundation `Ca 20a.1` 1/1, Orchestration `G4 Doctor` và `G4 Merkle` 2/2, Stack marker 1/1. |

Bằng chứng tại `x17-names-qa-previews.log`, `x17-names-first-qa-inventory.log`, `x17-naming1-qa-e2e.log`, `x17-naming1-qa-core.log` và `x17-naming1-qa-stacks.log`. Máy Windows, Node 24.14.0, fixture cục bộ. Các ca phụ thuộc profile và quota thật nằm ngoài lượt QA này. Frozen Finding Set Vòng 1 rỗng. Kết luận áp dụng cho bytes và thao tác xóa trong preview. Đối chiếu revision đăng ký thật trùng hoàn toàn trước khi ký Company.

VERDICT: QA_PASS
