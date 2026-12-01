# CTO độc lập X17 · Binding của công cụ Node.js

Ticket `readability-x17-tool-bindings` · Codex GPT-6.2 Sol High · TIER_C cho biên cấp quyền và hợp nhất. Revision Company `a1eaefa9dbc7b8b461b4fe7770ed34e883926e68e6ca22f5cf6f790f4e2cf183`. Tác giả duy nhất `x17-tool-bindings-orchestrator-author`. QA `x17-tool-bindings-sol-qa` đã ký PASS vòng 1 với Frozen Finding Set rỗng.

| Cổng | Kết quả | Bằng chứng |
|---|---|---|
| G1 Quy trình | PASS | Đối chiếu Plan fix X17, phân vai X15, manifest, grant, hồ sơ nhánh và QA độc lập. Pre-CTO trả đúng revision, 8 tệp, 1 QA PASS, `readyForCto: true`, `missing: []`. |
| G2 Cú pháp | PASS | Tự chạy `node --expose-internals ./x17-qa-exact-tool-bindings.mjs` bằng Node 24.14.0. Acorn phân tích toàn bộ 8 chương trình trước và sau. `node --check` đạt 8/8. Các CLI của fixture tải trực tiếp từ hai cây. |
| G3 Hồi quy | PASS | Tự chạy hai cây với fixture đọc cục bộ. Đường dẫn hợp lệ được nhận, thư mục ngoài phạm vi và đường dẫn đi lên bị chặn. Cả hai cây trả `ERR_GRANT_MISSING` khi thiếu grant. Kết quả nghiệp vụ `watchdog_runner.mjs scan` khớp, scanner trên cùng fixture đạt 0/0. |
| G4 Bảo toàn hành vi | PASS | Đối chiếu trước/sau cho 291 token. Tái tạo byte ứng viên từ baseline bằng đúng các span đổi binding. Mỗi span thuộc khai báo import mặc định hoặc đối tượng của phép truy cập thành viên. Hai tham số `filePath` có sẵn trong watchdog giữ phạm vi riêng, mọi điểm tham chiếu module đã đổi nằm ngoài hai phạm vi đó. |
| G5 Truy vết AC | PASS | Giữ chuỗi chỉ định module Node, export, tên tệp/xử lý CLI, trường dữ liệu, mã lỗi và lời gọi API hệ thống tệp. Đối chiếu mã ở chốt model/effort và lane, grant, kiểm đường dẫn, đọc revision, xác thực bằng chứng, drift, ghi biên nhận, giới hạn đầu vào của research, lock sổ Owner và matcher của scanner. |
| G6 Phạm vi | PASS | Manifest khớp grant và registration với tám tệp sửa cùng danh sách xóa rỗng. Tính lại revision và xác nhận 8/8 SHA-256 ở nhánh Company và `cutover`. Tám hash nền khớp cây `baseline` và Main tại lượt rà. |
| G7 Bảo mật và chuẩn tên | PASS | Tự chạy scanner của ứng viên với đúng 8 tệp nguồn, đạt 0 CHẮC và 0 NGHI VẤN. Tên import mặc định mới là `fileSystem` và `filePath`. Đối chiếu byte xác nhận các chốt quyền, cách tạo đường dẫn, chế độ mở tệp, khóa, hash và matcher giữ thứ tự gọi. |
| G8 Control plane | PASS | `apply-reviewed-lane.mjs pre-cto tool-bindings` xác nhận ảnh QA PASS trên revision đang hoạt động. Bản QA bất biến khớp báo cáo SHA-256 `21b855fa877871ef630de0926700e2d519a07902912b2b66c159d390520d5cbe`. Dùng registry thực ở chế độ đọc. Checkout Harness thiếu `validate-control-plane.mjs`. |
| G9 Finding nặng | PASS | 0 Critical, 0 Required. Rà tính tương đương của các binding và tự chạy các chốt có thể đo offline trong phạm vi TIER_C. |
| G10 Runtime trong phạm vi | PASS | Node.js và filesystem Windows với fixture đọc thuần văn bản. Hành vi xác thực/phê duyệt được đánh giá bằng tương đương mã và bằng chứng Company đã ghi. Lượt này giữ phần ký, ghi Main, provider và GUI ngoài phép đo. |

## Phạm vi đọc và SHA-256

Đối chiếu toàn bộ nguồn trước/sau bằng token, AST và byte. Rà thủ công các điểm nối với `company_merge.mjs`, `manage_virtual_branch.mjs`, `assignment_grant.mjs`, các launcher Codex, watchdog, research, sổ Owner và scanner. Phần xác minh áp dụng cho lane binding đã đăng ký của X17.

| Tệp | SHA-256 ứng viên | Số token đổi tên |
|---|---|---:|
| `.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs` | `96f1eb1c361d691fad4ab392c4532bc1f710c581d0067c4a881c0b442b420bbc` | 28 |
| `.agents/skills/agent-orchestrate/scripts/codex_turn.mjs` | `21b56551342c8e38651e0b3f91ae2ef0056644ae5e661e1dadb7e76e1979f1f8` | 40 |
| `.agents/skills/agent-orchestrate/scripts/company_merge.mjs` | `da486a02e3b82765cdb59e009d122cc5ea1ecfc50233abbab2d4187725a7f8aa` | 80 |
| `.agents/skills/agent-orchestrate/scripts/manage_virtual_branch.mjs` | `028e3e9b692697887d186bf67b7a24f367bc1e0882091312974bccbd3140d972` | 69 |
| `.agents/skills/agent-orchestrate/scripts/watchdog_runner.mjs` | `3c3892edbd7d67f6519bf616cc95e94523a86990b0257193ae1f8c78ae640c71` | 15 |
| `.agents/skills/agent-research/scripts/run_research.mjs` | `c6d99712669ee21a7a5bc020d7e92de4d4d291f4afa0337b5619a5cdc9c2cd9d` | 37 |
| `Tools/AIControlPlane/log-owner.mjs` | `19d411a3e0019f71c3ebf3a77fed3e4c679d53688f358cee9055d6522b97bf83` | 16 |
| `Tools/AIControlPlane/scan-secrets.mjs` | `b3163fa4d50f844f7e12a2100ecbddbf3cbc6dd81d1aca7ae4faa6206ce512b8` | 6 |

VERDICT: CTO_APPROVE

Conformant within audited scope
