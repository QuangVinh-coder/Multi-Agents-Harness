# CTO độc lập X17 · Đổi tên lệnh và ba bộ kiểm thử

Ticket `readability-x17-names-second` · Codex GPT-6.2 Sol High · Revision `0673213a054be900ee97692dca30ca5511e66c60afbd0785dd2247eed0f73ef7`. Tác giả `x17-names-second-orchestrator-author`. QA độc lập đã ký PASS trên revision đang hoạt động, Frozen Finding Set rỗng.

| Cổng | Kết quả | Bằng chứng |
|---|---|---|
| G1 Quy trình | PASS | Plan fix X17, grant, registry và ảnh QA trùng revision. Pre-CTO trả 29 mục, 1 QA PASS, `readyForCto: true`, `missing: []`. |
| G2 Cú pháp | PASS | Node 24.14.0, `node --check` đạt 6/6 tệp JavaScript. Hai package manifest đọc được, tên lệnh npm và đích chạy Node khớp hợp đồng. |
| G3 Hồi quy | PASS | Tự chạy bộ scanner qua tên mới đạt 15/15 và hai ca UX HTTP đạt 2/2. QA đã chạy toàn nhóm UX 15/15, CDP headless 8/8 và auto-discovery chọn lọc 8/8. Kiểm hai CLI ghi sổ Owner trước/sau trên fixture riêng, cả hai ghi đúng mục APPROVAL. |
| G4 Bảo toàn hành vi | PASS | Tái tạo byte trước/sau của cả sáu tệp JS và các dẫn chiếu tương ứng bằng phép thay basename. QA chạy các điểm vào mới thật, gồm kiểm thử browser, scanner và HTTP. |
| G5 Truy vết AC | PASS | `AGENTS.md` gọi `log_owner_dialogue.mjs`, `scan_javascript_rules.mjs`, `scan_secrets.mjs`. Lệnh npm vẫn giữ khóa, gồm `scan:secrets`. Kiểm sáu đích mới và sáu đường dẫn cũ vắng trên đĩa. So ba tệp tài liệu thay đổi ngoài basename. Luật coding-convention ghi đúng controller và cách thu hồi X17. Hai mẫu skill trỏ tới nguồn hiện hành và xác nhận hai export trong mẫu nhập được. |
| G6 Phạm vi | PASS | Tính lại revision từ grant và baseline. Khớp 23 hash ghi, 6 mục DELETE cùng hash nền giữa Company, nhánh ảo, Main, `naming1` và `naming2`. Băm hai cây tạm cho đúng 29 khác biệt. Rà tên cũ trong `.agents`, `Tools` và tài liệu gốc đang gọi lệnh cho 0 tham chiếu. |
| G7 Bảo mật và chuẩn tên | PASS | Scanner bí mật trên 23 tệp ghi và `npm run scan:secrets` trên 192 tệp đều 0 CHẮC, 0 NGHI VẤN. Scanner JS theo tên mới quét 31 tệp, 0 blocker, 3 advisory độ dài đã có. |
| G8 Control plane | PASS | Bản QA bất biến khớp SHA-256 `70f19e333916c146de70aa4443c60c421a9e80c6d4abb4ded9cf19c25efc31eb`. Sáu mục DELETE ràng buộc hash gốc vào revision. Checkout thiếu `validate-control-plane.mjs`. |
| G9 Finding nặng | PASS | 0 Critical, 0 Required. Chênh lệch thực thi giới hạn ở đường dẫn tệp và điểm gọi. Ba chỉnh sửa tài liệu ngoài basename khớp cây sản phẩm đang dùng. |
| G10 Runtime trong phạm vi | PASS | Tự chạy Node, filesystem và HTTP loopback với fixture. Bằng chứng headless 8/8 và Portable CLI lấy từ QA đã ký. Lượt CTO dùng các nhóm offline trong bảng. |

Đối chiếu toàn bộ byte và đường dẫn của các tệp ghi, gồm ba công cụ, ba tệp test, hai package manifest, AGENTS, rules, skill và mẫu. Kiểm kê đầy đủ trước/sau cùng manifest để xác nhận thu hồi vật lý. [Revision Company](names-second-revision.json) · [QA độc lập](x17-names-second-qa.md)

VERDICT: CTO_APPROVE

Conformant within audited scope
