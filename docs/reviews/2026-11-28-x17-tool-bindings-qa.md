# QA độc lập X17 · Tên binding công cụ Node.js

QA S4 `x17-tool-bindings-sol-qa` theo X15 và X17, Threat Tier C cho các công cụ kiểm quyền và hợp nhất, Tier A cho cách trình bày tên. Revision Company `a1eaefa9dbc7b8b461b4fe7770ed34e883926e68e6ca22f5cf6f790f4e2cf183`. `authorLineage` chỉ chứa `x17-tool-bindings-orchestrator-author`.

| Hạng mục | Kiểm chứng tự chạy |
| --- | --- |
| Revision và tệp | Tính lại SHA-256 revision từ grant, danh sách tệp, SHA-256 baseline và manifest. Hash khớp toàn bộ 8 tệp trong bản `baseline` và cả hai bản `cutover`/nhánh ảo Company. Register và manifest thống nhất, grant không khai tệp xóa. |
| Đúng phạm vi đổi tên | Dùng Acorn 8.15.0 đi kèm Node 24.14.0. So 291 token đổi tên ở tám chương trình. Mọi thay đổi là `fs` → `fileSystem` hoặc `path` → `filePath`, tại import mặc định từ module Node tương ứng hoặc vị trí đối tượng của member access. Áp chỉ các span đó lên bản nền tạo lại đúng từng byte ứng viên. Chuỗi, bình luận, đường dẫn import, tên export, mã lỗi, tùy chọn và định dạng lưu được giữ nguyên. |
| Phạm vi từ vựng | Hai tham số `filePath` có sẵn trong `watchdog_runner.mjs` thuộc phạm vi riêng của `getFileSizeSafe` và `readTailSafe`. So AST xác nhận mọi token mới tham chiếu module nằm ngoài hai phạm vi đó, nên binding không bị che tại điểm gọi. |
| Cú pháp và đường chạy cục bộ | `node --check` đạt 8/8. `watchdog_runner.mjs scan` đối chiếu trường nghiệp vụ trên cả hai bản, PASS. `scan-secrets.mjs --summary` trên cùng fixture thuần văn bản đạt 0/0 ở cả hai bản. |

Bằng chứng so nguồn và hash ở `x17-tool-bindings-ast.log`. `x17-qa-exact-tool-bindings.mjs` là script QA ngoài repo. Không mở GUI, gọi nhà cung cấp, ký Company hoặc thay đổi cây nguồn. Các đường chạy được gọi là CLI cục bộ trên fixture.

Frozen Finding Set Vòng 1 rỗng.

VERDICT: QA_PASS
