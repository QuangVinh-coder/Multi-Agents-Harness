# Kết quả chuẩn hóa cách viết mã Harness

## Thu hồi đường dẫn cũ theo X17

Trên cây chính đã thu hồi 26 đường dẫn cũ. Các mô-đun gọi thẳng `safe_file_system_operation.mjs`, `harness_database.mjs` và `three_way_synchronization.mjs`. Ba lệnh AIControlPlane và bảy tệp test dùng tên đầy đủ. Các địa chỉ trình duyệt hiện có lấy tài nguyên từ `views/` và `controllers/browser/`.

Bốn làn đổi tên và chuẩn hóa binding đã qua QA, CTO và đối chiếu SHA-256 trên Main. Gói Portable tạo trong thư mục mới có 39 tệp, cả 16 tên cũ trong cây nguồn đều vắng mặt. [QA sản phẩm](../reviews/2026-11-28-x17-product-qa-r2.md) · [CTO sản phẩm](../reviews/2026-11-28-x17-product-cto.md) · [Đổi tên công cụ và test](../reviews/2026-11-28-x17-names-second-cto.md)

Lượt chỉnh tên nội bộ và chú thích đầu tiên đã sửa 11 tệp, gồm helper dựng thẻ, các bước tính SHA-256, sinh QR, luồng gửi sự kiện và cách nhận biết tiến trình còn tồn tại. Phép nạp mô-đun trình duyệt và CDP headless đạt sau khi cập nhật đủ nơi gọi helper. [QA vòng 2](../reviews/2026-11-28-x17-style-focused-qa-r2.md)

Đã đối chiếu đủ 193 câu lệnh `for`, `while` và `do` có chú thích liền trước trong `src/`. Rà token và cây cú pháp xác nhận 18 tệp ở làn này chỉ đổi chú thích. Engine đổi tên nội bộ và giữ các khóa kết quả. Phép kiểm này chưa xác nhận từng tên cục bộ và từng JSDoc trên toàn repository. [QA vòng lặp](../reviews/2026-11-28-x17-style-loops-qa.md) · [CTO vòng lặp](../reviews/2026-11-28-x17-style-loops-cto.md)

Ứng viên cuối đạt điều phối và stack 50/50, scanner và API 30/30, CDP headless 8/8, E2E ngoại tuyến 11/11 và Clean-Room Portable. Bản nền và ứng viên đổi tên cùng đạt Foundation 72/73, cùng ca đếm PID của hai lần khởi động CLI báo trùng. Các ca dựa vào CLI hoặc quota thật nằm ngoài lượt kiểm ngoại tuyến.

## Áp dụng chuẩn vào mã hiện có

Theo `OL-2026-11-28-X14` và đính chính `OL-2026-11-28-X15`, đợt này dùng 6 Luna Max Fast 1.5x để sửa code. Các vai rà thiết kế, QA và CTO dùng 6.2 Sol High. [Kế hoạch refactor](../plans/2026-11-28-codex-readable-harness.md#plan-fix-x14--áp-dụng-chuẩn-x13-vào-mã-đang-có)

Lát adapter quản lý mã nguồn đã tích hợp lần đầu theo X14. Lượt X17 chuyển các bên gọi sang `version_control_adapter.mjs`. Kiểm lại trên cây làm việc đạt Foundation 4/4 và fixture vòng đời 5/5. [Phần triển khai](../../Tools/AgentHarness/src/core/version_control_adapter.mjs) · [Báo cáo QA](../reviews/2026-11-28-x14-lane1-qa.md) · [Báo cáo CTO](../reviews/2026-11-28-x14-lane1-cto.md)

Hai lát thao tác tệp và dữ liệu/workspace/stack đã tích hợp tại X14. Ở mốc đó, lát hệ thống tệp giữ 36 export và đạt Foundation 57/57 trong lượt QA. Lát workspace giữ từng byte manifest v1 trong kiểm gói Portable. [CTO hệ thống tệp](../reviews/2026-11-28-x14-lane2-cto.md) · [CTO workspace](../reviews/2026-11-28-x14-lane3-cto.md)

M4.1/M4.2 dùng 6.2 Sol High để thực thi và viết chú thích, 6.2 Astra Medium cho các vai cấp trên. [Phân công M4.1/M4.2](2026-11-27-plan-harness-m4-dot2-dot3.md)

## Chuẩn mới theo góp ý của Owner

Theo `OL-2026-11-28-X13`, agent tạo hoặc refactor tệp và hàm JavaScript sẽ gặp hai bộ luật và skill ngay trong `AGENTS.md`. [Hướng dẫn vào dự án](../../AGENTS.md)

Theo `OL-2026-11-28-X05` đến `OL-2026-11-28-X07`, tên và giá trị do Harness đặt phải viết đầy đủ. Ví dụ dùng `fileSystem` và `ERROR_INVALID_ARGUMENT_VALUE`. Mã do Node.js trả về như `EBUSY` giữ nguyên và được giải nghĩa ngay tại nơi dùng. [Luật viết mã](../../.agents/rules/coding-convention.md)

Đổi tên trong thư mục hiện tại, như `core/fs_safe.mjs` → `core/safe_file_system_operation.mjs`. Chỉ dùng tiền tố chung khi nhóm đã có tên, như `models/harness_engine.mjs` và `models/harness_database.mjs`. `core/three_way_synchronization.mjs` và `core/rollback_journal.mjs` đặt tên theo việc riêng. [Quyết định về cách nhóm tệp](../owner-log/2026-11.md)

Chú thích phải có ở đầu từng hàm, ngay trước từng vòng lặp và trên khai báo có mục đích khó hiểu. Chú thích giải thích điều kiện nghiệp vụ, ý nghĩa của giá trị và cách đọc kết quả. [Luật comment](../../.agents/rules/vietnamese-comment-standard.md) · [Ví dụ thử lại thao tác tệp](../../.agents/skills/vietnamese-code-comments/references/comment-examples.md)

Theo `OL-2026-11-28-X08`, soạn chú thích bằng tiếng Anh, dùng `humanizer`, dịch sang tiếng Việt rồi dùng `humanizer` lần nữa. Viết cho thực tập sinh, dùng tên chức năng chung khi mô tả mục đích, gắn ví dụ cạnh khái niệm khó và giải thích các bước ngay trong thân hàm. [Ví dụ công cụ quản lý mã nguồn](../../.agents/skills/vietnamese-code-comments/references/comment-examples.md#7-khi-người-mới-chưa-biết-gốc-kho-mã-là-gì)

Khai báo biến trước chỗ đọc. Đặt các hàm nhận sự kiện trước hàm chốt kết quả để người mới lần theo luồng từ sự kiện đến kết quả. Khi hai hàm cần nhau, giải thích hàm nào gọi và hàm nào gỡ đăng ký. Mỗi câu ví dụ đứng riêng và cụm `10 giây (thời hạn mặc định)` nằm trên cùng dòng. [Thứ tự khai báo](../../.agents/rules/coding-convention.md#jscc-12--thứ-tự-khai-báo-và-thứ-tự-đọc)

Đợt này bàn giao tài liệu quy chuẩn và [mẫu tệp đầy đủ](../../.agents/skills/vietnamese-code-comments/references/version-control-adapter-example.md). Các tên mới trong mẫu là tên đề xuất để áp dụng trong phạm vi refactor phù hợp.

## Kết quả tích hợp X04 trước khi sửa chuẩn

Ngày 28/11/2026. Orchestrator trực tiếp sửa bốn file luật và hai skill. Ba Executor Codex rà 59 tệp đang có, sửa 51 tệp và thêm một module giao diện. Tám tệp đã có trách nhiệm rõ hoặc là công cụ bên thứ ba được giữ nguyên. [Danh mục từng tệp](../reviews/2026-11-28-readable-inventory.md)

## Đọc thử một hàm

Trong [safe_file_system_operation.mjs](../../Tools/AgentHarness/src/core/safe_file_system_operation.mjs), tìm `readTreeFile`. Hàm nhận một thư mục gốc và đường dẫn tương đối. Ví dụ với `src/app.js`, nó tìm tệp trên đĩa, kiểm tra đó là tệp thường, gọi bộ lọc nếu người gọi có truyền vào, rồi mới đọc nội dung. Comment mô tả riêng từng tham số, cách nhận biết tệp thiếu qua `ref.kind`, khi nào lấy được `bytes` và lỗi nào người gọi phải xử lý.

Phần giao diện có thêm [format_display.js](../../Tools/AgentHarness/src/views/format_display.js) cho nhãn hiển thị, thời gian, phần trăm quota và định dạng tin nhắn. Màn hình workspace vẫn cung cấp các hàm mà những nơi khác đang gọi. Phần chuyển các module engine và workspace sang vị trí mới giữ lịch R5–R9 sau M4.1.

## Quy ước áp dụng trong đợt X04

- Viết theo thứ tự xử lý. Khi người đọc phải giải nhiều điều kiện cùng lúc, đặt tên cho từng điều kiện hoặc tách thành từng bước. Chỉ tách tệp khi mô tả được trách nhiệm riêng. [Luật viết mã](../../.agents/rules/coding-convention.md)
- Với hàm có nhiều kết quả hoặc lỗi dễ nhầm, ghi ý nghĩa đầu vào, đầu ra và lỗi bằng tiếng Việt. Ví dụ trong skill cho biết khi nào người gọi được đọc nội dung tệp. [Luật comment](../../.agents/rules/vietnamese-comment-standard.md) · [Skill viết comment](../../.agents/skills/vietnamese-code-comments/SKILL.md)
- Giới hạn quyền của tài khoản và môi trường của tiến trình agent để bảo vệ secret. Git ignore chỉ ảnh hưởng việc Git nhận diện tệp chưa track. Trước khi công bố cần kiểm tệp đang được theo dõi, phần đã stage và kết quả scan. Kho này đang theo dõi một phần `.agents/`. [Luật bảo mật](../../.agents/rules/control-plane-security.md) · [Skill tự kiểm](../../.agents/skills/secure-coding-self-check/SKILL.md)
- Tiêu đề commit mô tả thay đổi cụ thể, chẳng hạn `refactor(fs): separate file checks before reading bytes`. AIMS dùng tiêu đề có phạm vi như `fix(device): preserve session expiry precedence and probe cleanup`. DCP dùng `fix: reconcile paid guest PayOS donations`. Đây là ví dụ quan sát được từ lịch sử công khai. [Quy tắc commit](../../.agents/rules/team-workflow.md) · [AIMS](https://github.com/ngcaodinh/AIMS-AI-ready-IoT-Management-System-on-Web-and-Mobile-Platforms/commit/f5eb36e) · [DCP](https://github.com/ngcaodinh/DCP/commit/532cb32)

## Kiểm chứng

Bộ kiểm đọc và ghi tệp, vòng cấp quyền và tích hợp nhánh, cùng các đường dẫn HTTP đã chạy trên cả bản nền và ứng viên. Ứng viên phục vụ đúng chín URL công khai và từ chối hai URL dành cho mã phía máy chủ. QA độc lập kiểm chữ ký hàm xuất ra của 31 module và chạy fixture cho các nhánh đọc tệp. [Báo cáo QA](../reviews/2026-11-28-readable-qa-r1.md) · [Handoff và trạng thái tích hợp](../handoff/2026-11-28-codex-readable-harness.md)

**Đã tích hợp trên cây chính lúc 07:35 ngày 28/11.** 52 tệp khớp bản được QA và CTO ký. Foundation đạt 72/73 trên mỗi cây, E2E offline đạt 11/12 trên mỗi cây. Cả hai cùng vướng phép đếm WAL và phép so quota với CLI thật. Bốn ca E2E phụ thuộc môi trường thật và phần DOM qua CDP còn chưa xác minh. Scanner JS ghi một cảnh báo độ dài engine, scanner secret trả 0/0. [Bảng chấm CTO](../reviews/2026-11-28-readable-cto.md)
