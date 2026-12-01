# CTO độc lập X17 · Thu hồi đường dẫn nguồn sản phẩm

Ticket `readability-x17-product` · Codex GPT-6.2 Sol High · TIER_C cho bảo vệ dữ liệu, đường dẫn ghi/xóa, phân quyền và gói phát hành. Revision Company `7fd23b2408440ae887cfb12d4156c751363736f41f7b1f94c5d1b9e63358175b`. Dòng tác giả gồm `x17-product-orchestrator-author` và `x14-lane4-luna-executor`. QA độc lập vòng 2 đã ký PASS trên cùng revision.

| Cổng | Kết quả | Bằng chứng |
|---|---|---|
| G1 Quy trình | PASS | Đối chiếu Plan fix X17, grant, kiểm định vòng 1 và vòng 2. `company-pre-cto-check` trả 52 mục, 1 QA PASS đúng revision, `readyForCto: true` và `missing: []`. Bản QA bất biến khớp SHA-256 `7de76d9c26ca2e1c4d6de0a5a4e19eb66ba550b32e834ab3befbc0e70856fa89`. |
| G2 Cú pháp và đóng gói | PASS | `node --check` đạt trên đủ 35 tệp JavaScript ghi trong manifest. Phân tích AST toàn cây Harness xác nhận 121 đích import tương đối trong 40 tệp. Dựng gói Portable mới với revision Company, 39 mục. Tự chạy Clean-Room, kết quả `manifestVerified` và `cleanRoomE2ePassed` đều true. Hash gói khớp QA `62ac4e05e2a20b546798a3b796a211dbe42f1f00860932667fac3cd87ae829e6`. |
| G3 Hồi quy | PASS | CTO tự chạy scanner 15/15, nhóm UX API `AC-MVC-03/04` 2/2 và nhóm migration/Merkle 4/4. QA ghi scanner/UX 30/30, E2E offline 10/10 và orchestration/Stacks 50/50. Log Foundation đầy đủ sau QA đạt 72/73 trên mỗi cây, 0 skip. Cùng phép kiểm ở bản nền và ứng viên báo PID thắng xuất hiện hai lần trong dữ liệu WAL. Host kiểm chọn lọc 3/3. |
| G4 Test có thật | PASS | F-01 vòng 1 tái hiện scanner mới trả lỗi với cây có controller tên cũ. CTO chạy scanner chốt vòng 2 với `--root` trên cả `baseline` và `cutover`; hai cây thoát mã 0, 0 blocker. Fixture hồi quy controller cũ có trong nhóm scanner 15/15. |
| G5 Truy vết AC | PASS | Đủ 16 đường dẫn cũ vắng khỏi cây ứng viên và gói mới. Hash mọi tệp nguồn ghi có trong manifest Portable khớp revision. API loopback giữ các alias URL công khai và quyền đọc controller riêng trên Local/Remote. SQLite v23 lên v24, kiểm lại lần hai và từ chối schema mới hơn đều đạt. WAL v1 tạo từ nguồn trước X14 được rollback qua đường dẫn canonical trên `cutover` và khôi phục đúng byte gốc. Gói mới import được đồng bộ và rollback trực tiếp từ tên chuẩn. |
| G6 Phạm vi | PASS | Tính lại digest revision từ ticket, grant, SHA-256 nền và manifest. Khớp 36 hash ghi trong nhánh ảo và cây đầy đủ, trong đó có 5 đích mới theo baseline đăng ký. Khớp đủ 16 mục DELETE, gồm `baselineSha256` và sự vắng mặt vật lý ở cả hai cây. 52 trạng thái nền khớp Main khi rà; các giá trị kế thừa của 3 tệp đồng bộ/hoàn tác khớp biên nhận X14 `b7d5dcc117224d49ae3318cfd9737a426c820a62c5645923ccf36b2eca1478a6`. |
| G7 Bảo mật và chuẩn tên | PASS | Scanner bí mật trên 36 tệp ghi đạt 0 CHẮC và 0 NGHI VẤN. JSCC quét 31 tệp trên `cutover`, 0 blocker, 3 advisory chiều dài. Rà controller giữ danh sách tài nguyên cố định, scheduler dùng tên canonical và đọc WAL kiểm định dạng cùng preimage trước thao tác khôi phục. |
| G8 Control plane | PASS | Đọc registry bằng cổng X17, kiểm snapshot QA và revision bất biến. Rà công cụ cutover tạm ghi intent, kiểm drift trước ghi, áp tệp đích trước thao tác xóa, đối chiếu backup theo baseline, xác nhận hash/vắng mặt sau áp và lập biên nhận gồm mục DELETE. Dùng bằng chứng fixture tích hợp đã ghi trong handoff cho lần ký thử, drift và khôi phục. Checkout Harness thiếu `validate-control-plane.mjs`. |
| G9 Finding nặng | PASS | F-01 đóng bằng retest scanner, F-02 đóng sau khi đối chiếu hai chú thích đã sửa. 0 Critical và 0 Required mới trong phạm vi TIER_C. Kết quả Foundation 72/73 ở cả hai cây giữ là lỗi nền đã có bằng chứng, chưa có bằng chứng regression từ lane. |
| G10 Runtime trong phạm vi | PASS | Tự chạy Node.js 24.14.0, API loopback Local/Remote, Clean-Room và filesystem Windows với WAL fixture. Ghi nhận 8/8 CDP headless từ Host theo QA. Bằng chứng của CTO giới hạn ở runtime fixture, HTTP, dữ liệu và tạo gói Portable. |

## Phạm vi rà

Dùng [manifest Company](product-revision.json) để đối chiếu toàn bộ 36 tệp ghi, 16 mục xóa và các byte baseline. Bên gọi, import chuỗi, import động và đường dẫn gói được rà qua AST, scanner, đường vào HTTP và các ca chạy trực tiếp. Đọc các điểm đổi tên có hành vi nhạy cảm trong scanner, controller HTTP, startup, mô hình SQLite, workspace, thao tác tệp và journal. Đối chiếu trình tự xóa/khôi phục trong công cụ tích hợp ngoài cây với bằng chứng fixture và biên nhận X14. [QA vòng 2](x17-product-qa-r2.md) · [Biên nhận X14](x14-lane4-receipt.json)

Bằng chứng Foundation đầy đủ trên mỗi cây được đọc từ log Host/S4 có sẵn. Lượt CTO dùng các nhóm tự chạy ghi trong bảng. Việc ký và áp Main thuộc Orchestrator.

VERDICT: CTO_APPROVE

Conformant within audited scope
